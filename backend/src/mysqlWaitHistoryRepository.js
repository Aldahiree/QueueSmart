// Person 2 (Final Project): reads past served QueueEntry rows for wait-time prediction.
// No new table is needed. finished_at on a served row is when that user was called.

import { HISTORY_LIMIT } from './waitTimePredictor.js'

export function createMySqlWaitHistoryRepository(pool) {

    async function getServedEntries(serviceId, limit = HISTORY_LIMIT) {
        const safeLimit = Number.isInteger(limit) && limit > 0 && limit <= 500
            ? limit
            : HISTORY_LIMIT

        // LIMIT is inlined because mysql2 prepared statements reject a ? there.
        // safeLimit is always a checked integer, so this is not user input.
        const [rows] = await pool.execute(
            `SELECT
                e.queue_id AS queueId,
                e.joined_at AS joinedAt,
                e.finished_at AS servedAt
             FROM QueueEntry e
             JOIN Queue q ON e.queue_id = q.id
             WHERE q.service_id = ?
               AND e.status = 'served'
               AND e.finished_at IS NOT NULL
               AND e.finished_at >= NOW() - INTERVAL 30 DAY
             ORDER BY e.finished_at DESC
             LIMIT ${safeLimit}`,
            [serviceId]
        )

        // oldest first, which is the order the predictor walks through
        return rows.reverse().map(row => ({
            queueId: String(row.queueId),
            joinedAt: row.joinedAt,
            servedAt: row.servedAt
        }))
    }

    return { getServedEntries }
}
