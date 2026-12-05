import { DEFAULT_PRIORITY, toPriorityLevel } from './priority.js'


export function createMySqlQueueEntryRepository(pool) {

    // Find the currently open queue for a service
    async function getOpenQueue(serviceId, connection = pool) {
        const [rows] = await connection.execute(
            `SELECT id
             FROM Queue
             WHERE service_id = ? AND status = 'open'
             LIMIT 1`,
            [serviceId]
        )

        return rows[0] ?? null
    }


    // Get everyone waiting in a queue
    async function getWaitingEntries(queueId, connection = pool) {
        const [rows] = await connection.execute(
            `SELECT
                e.id,
                e.user_id AS userId,
                p.name,
                q.service_id AS serviceId,
                e.priority,
                e.joined_at AS joinedAt
             FROM QueueEntry e
             JOIN Queue q ON e.queue_id = q.id
             LEFT JOIN UserProfile p ON e.user_id = p.user_id
             WHERE e.queue_id = ?
               AND e.status = 'waiting'
             ORDER BY
                e.priority DESC,
                e.joined_at ASC,
                e.id ASC`,
            [queueId]
        )

        return rows.map((entry, index) => ({
            ...entry,
            userId: String(entry.userId),
            serviceId: String(entry.serviceId),
            name: entry.name ?? '',
            priorityLevel: toPriorityLevel(entry.priority),
            joinedAt: entry.joinedAt instanceof Date
                ? entry.joinedAt.toISOString()
                : entry.joinedAt,
            position: index + 1
        }))
    }


    // Check if the user is already waiting in any queue
    async function getActiveEntry(userId, connection = pool) {
        const [rows] = await connection.execute(
            `SELECT
                e.id,
                e.queue_id AS queueId,
                q.service_id AS serviceId
             FROM QueueEntry e
             JOIN Queue q ON e.queue_id = q.id
             WHERE e.user_id = ?
               AND e.status = 'waiting'
             LIMIT 1`,
            [userId]
        )

        return rows[0] ?? null
    }


    // Find the user's most recent entry in a queue
    async function getLatestEntry(queueId, userId, connection = pool) {
        const [rows] = await connection.execute(
            `SELECT id, status
             FROM QueueEntry
             WHERE queue_id = ?
               AND user_id = ?
             ORDER BY id DESC
             LIMIT 1`,
            [queueId, userId]
        )

        return rows[0] ?? null
    }


    // Save a new queue entry
    async function insertEntry(queueId, userId, priority = DEFAULT_PRIORITY, connection = pool) {
        const [result] = await connection.execute(
            `INSERT INTO QueueEntry (
                queue_id,
                user_id,
                priority,
                status
             )
             VALUES (?, ?, ?, 'waiting')`,
            [queueId, userId, priority]
        )

        return result.insertId
    }


    // Remove a waiting user from the queue
    async function leaveQueue(queueId, userId, connection = pool) {
        const [result] = await connection.execute(
            `UPDATE QueueEntry
             SET status = 'left',
                 finished_at = CURRENT_TIMESTAMP(3)
             WHERE queue_id = ?
               AND user_id = ?
               AND status = 'waiting'`,
            [queueId, userId]
        )

        return result.affectedRows > 0
    }


    // Change the priority of someone who is still waiting
    async function updatePriority(entryId, priority, connection = pool) {
        const [result] = await connection.execute(
            `UPDATE QueueEntry
             SET priority = ?
             WHERE id = ?
               AND status = 'waiting'`,
            [priority, entryId]
        )

        return result.affectedRows > 0
    }


    // Mark a queue entry as served
    async function markServed(entryId, connection = pool) {
        const [result] = await connection.execute(
            `UPDATE QueueEntry
             SET status = 'served',
                 finished_at = CURRENT_TIMESTAMP(3)
             WHERE id = ?
               AND status = 'waiting'`,
            [entryId]
        )

        return result.affectedRows > 0
    }

    // Build a durable activity history from each queue entry's join and finish events.
    async function listParticipationHistory({ fromDate, toDate, serviceId } = {}) {
        const conditions = []
        const values = []

        if (serviceId) {
            conditions.push('activity.serviceId = ?')
            values.push(serviceId)
        }
        if (fromDate) {
            conditions.push('activity.createdAt >= ?')
            values.push(`${fromDate} 00:00:00.000`)
        }
        if (toDate) {
            conditions.push('activity.createdAt < DATE_ADD(?, INTERVAL 1 DAY)')
            values.push(toDate)
        }

        const where = conditions.length > 0
            ? conditions.join(' AND ')
            : '1 = 1'
        const [rows] = await pool.execute(
            `SELECT
                activity.id,
                activity.customerName,
                activity.serviceId,
                activity.serviceName,
                activity.serviceDescription,
                activity.serviceDuration,
                activity.outcome,
                activity.createdAt,
                activity.waitMinutes
             FROM (
                SELECT
                    CONCAT(e.id, '-joined') AS id,
                    COALESCE(p.name, 'Unknown customer') AS customerName,
                    q.service_id AS serviceId,
                    s.name AS serviceName,
                    s.description AS serviceDescription,
                    s.duration_minutes AS serviceDuration,
                    'Joined' AS outcome,
                    e.joined_at AS createdAt,
                    NULL AS waitMinutes
                FROM QueueEntry e
                JOIN Queue q ON q.id = e.queue_id
                JOIN Service s ON s.id = q.service_id
                LEFT JOIN UserProfile p ON p.user_id = e.user_id

                UNION ALL

                SELECT
                    CONCAT(e.id, '-', e.status) AS id,
                    COALESCE(p.name, 'Unknown customer') AS customerName,
                    q.service_id AS serviceId,
                    s.name AS serviceName,
                    s.description AS serviceDescription,
                    s.duration_minutes AS serviceDuration,
                    CASE e.status
                        WHEN 'served' THEN 'Served'
                        ELSE 'Left queue'
                    END AS outcome,
                    e.finished_at AS createdAt,
                    CASE
                        WHEN e.status = 'served'
                        THEN TIMESTAMPDIFF(MICROSECOND, e.joined_at, e.finished_at) / 60000000
                        ELSE NULL
                    END AS waitMinutes
                FROM QueueEntry e
                JOIN Queue q ON q.id = e.queue_id
                JOIN Service s ON s.id = q.service_id
                LEFT JOIN UserProfile p ON p.user_id = e.user_id
                WHERE e.status IN ('served', 'left')
                  AND e.finished_at IS NOT NULL
             ) activity
             WHERE ${where}
             ORDER BY activity.createdAt DESC, activity.id DESC`,
            values
        )

        return rows.map((row) => {
            const createdAt = row.createdAt instanceof Date
                ? row.createdAt.toISOString()
                : new Date(row.createdAt).toISOString()
            return {
                id: String(row.id),
                customerName: row.customerName,
                date: createdAt.slice(0, 10),
                createdAt,
                serviceId: String(row.serviceId),
                serviceName: row.serviceName,
                serviceDescription: row.serviceDescription,
                serviceDuration: Number(row.serviceDuration),
                outcome: row.outcome,
                waitMinutes: row.waitMinutes === null ? null : Number(row.waitMinutes),
            }
        })
    }


    // Run related database operations in one transaction
    async function withTransaction(callback) {
        const connection = await pool.getConnection()

        try {
            await connection.beginTransaction()

            const result = await callback(connection)

            await connection.commit()

            return result
        } catch (error) {
            await connection.rollback()
            throw error
        } finally {
            connection.release()
        }
    }


    return {
        getOpenQueue,
        getWaitingEntries,
        getActiveEntry,
        getLatestEntry,
        insertEntry,
        leaveQueue,
        updatePriority,
        markServed,
        listParticipationHistory,
        withTransaction
    }
}