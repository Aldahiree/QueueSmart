import test from 'node:test'
import assert from 'node:assert/strict'

import { createDatabaseQueueService } from '../src/queueService.js'
import { createMySqlQueueEntryRepository } from '../src/mysqlQueueEntryRepository.js'
import { PRIORITY_VALUES, toPriorityLevel, toPriorityValue } from '../src/priority.js'


// Person 3 (Final) - the MySQL-backed queue service and QueueEntry repository.
// Part 1 runs the queue service against a small stand-in for the repository.
// Part 2 checks the SQL the real repository sends, using a fake pool.
// Neither part needs a running database.


//a stand-in for the QueueEntry repository. Service 1 has open queue 10,
//service 2 has open queue 20 and service 3 is closed.
function fakeRepository() {
    const openQueues = new Map([['1', 10], ['2', 20]])
    const entries = []
    let nextId = 1

    const connection = {
        async execute(sql, values) {
            if (sql.includes('service_id = ?')) {
                const queueId = openQueues.get(String(values[0]))
                return [queueId ? [{ id: queueId }] : []]
            }
            return [[{ id: values[0] }]]
        }
    }

    function serviceOf(queueId) {
        for (const [serviceId, id] of openQueues) {
            if (id === queueId) return serviceId
        }
        return null
    }

    return {
        entries,
        failNextServe: false,

        async getOpenQueue(serviceId) {
            const queueId = openQueues.get(String(serviceId))
            return queueId ? { id: queueId } : null
        },

        async getWaitingEntries(queueId) {
            return entries
                .filter((entry) => entry.queueId === queueId && entry.status === 'waiting')
                .sort((a, b) => b.priority - a.priority || a.id - b.id)
                .map((entry, index) => ({
                    id: entry.id,
                    userId: entry.userId,
                    name: entry.userId,
                    serviceId: serviceOf(queueId),
                    priority: entry.priority,
                    priorityLevel: toPriorityLevel(entry.priority),
                    position: index + 1
                }))
        },

        async getActiveEntry(userId) {
            const entry = entries.find((item) => item.userId === String(userId) && item.status === 'waiting')
            return entry
                ? { id: entry.id, queueId: entry.queueId, serviceId: serviceOf(entry.queueId) }
                : null
        },

        async getLatestEntry(queueId, userId) {
            const mine = entries.filter((item) => item.queueId === queueId && item.userId === String(userId))
            return mine.at(-1) ?? null
        },

        async insertEntry(queueId, userId, priority) {
            entries.push({ id: nextId++, queueId, userId: String(userId), priority, status: 'waiting' })
        },

        async leaveQueue(queueId, userId) {
            const entry = entries.find(
                (item) => item.queueId === queueId && item.userId === String(userId) && item.status === 'waiting'
            )
            if (entry) entry.status = 'left'
            return Boolean(entry)
        },

        async updatePriority(entryId, priority) {
            const entry = entries.find((item) => item.id === entryId && item.status === 'waiting')
            if (entry) entry.priority = priority
            return Boolean(entry)
        },

        async markServed(entryId) {
            if (this.failNextServe) return false
            const entry = entries.find((item) => item.id === entryId && item.status === 'waiting')
            if (entry) entry.status = 'served'
            return Boolean(entry)
        },

        async withTransaction(callback) {
            return callback(connection)
        }
    }
}


function setup() {
    const repository = fakeRepository()
    return { repository, queue: createDatabaseQueueService(repository) }
}

const { Low, Medium, High } = PRIORITY_VALUES


//check the priority helpers
test('priority levels convert to numbers and back', () => {
    assert.equal(toPriorityValue('Low'), 1)
    assert.equal(toPriorityValue('High'), 3)
    assert.equal(toPriorityValue('Urgent'), null)
    assert.equal(toPriorityValue('toString'), null)
    assert.equal(toPriorityValue(2), null)
    assert.equal(toPriorityLevel(3), 'High')
    assert.equal(toPriorityLevel(2), 'Medium')
    assert.equal(toPriorityLevel(1), 'Low')
    assert.equal(toPriorityLevel(0), 'Low')
})


//check that joining saves an entry with a position
test('database queue: a user joins and gets a position', async () => {
    const { queue, repository } = setup()

    const first = await queue.joinQueue(1, 'user1', true)
    const second = await queue.joinQueue(1, 'user2', true)

    assert.equal(first.position, 1)
    assert.equal(second.position, 2)
    assert.equal(second.queueLength, 2)
    assert.equal(repository.entries[0].priority, Medium)
})


//check that a priority that is not a number falls back to Medium
test('database queue: a bad priority falls back to the default', async () => {
    const { queue, repository } = setup()

    await queue.joinQueue(1, 'user1', true, 'soon')

    assert.equal(repository.entries[0].priority, Medium)
})


//check the cases where joining is refused
test('database queue: joining is refused when closed or already waiting', async () => {
    const { queue } = setup()

    await queue.joinQueue(1, 'user1', true)

    assert.equal((await queue.joinQueue(1, 'user2', false)).status, 409)
    assert.equal((await queue.joinQueue(3, 'user2', true)).status, 409)
    assert.match((await queue.joinQueue(1, 'user1', true)).error, /already in this queue/)
    assert.match((await queue.joinQueue(2, 'user1', true)).error, /another queue/)
})


//check that the unique key in MySQL is reported as already waiting
test('database queue: a duplicate entry from MySQL becomes a 409', async () => {
    const { queue, repository } = setup()

    repository.insertEntry = async () => {
        const error = new Error('Duplicate entry')
        error.code = 'ER_DUP_ENTRY'
        throw error
    }
    assert.equal((await queue.joinQueue(1, 'user1', true)).status, 409)

    repository.insertEntry = async () => { throw new Error('connection lost') }
    await assert.rejects(queue.joinQueue(1, 'user1', true), /connection lost/)
})


//check that priority decides the order, then arrival time
test('database queue: higher priority entries are ahead of earlier ones', async () => {
    const { queue } = setup()

    await queue.joinQueue(1, 'user1', true, Medium)
    await queue.joinQueue(1, 'user2', true, Low)
    const high = await queue.joinQueue(1, 'user3', true, High)
    await queue.joinQueue(1, 'user4', true, Medium)

    const waiting = await queue.getQueue(1)

    assert.equal(high.position, 1)
    assert.deepEqual(waiting.map((entry) => entry.userId), ['user3', 'user1', 'user4', 'user2'])
    assert.deepEqual(await queue.getQueue(3), [])
})


//check that serve next follows priority
test('database queue: serve next takes the highest priority user', async () => {
    const { queue } = setup()

    await queue.joinQueue(1, 'user1', true, Medium)
    await queue.joinQueue(1, 'user2', true, High)

    const result = await queue.serveNext(1)

    assert.equal(result.user.userId, 'user2')
    assert.deepEqual(result.queue.map((entry) => entry.userId), ['user1'])
})


//check the cases where nobody can be served
test('database queue: serve next handles empty and closed queues', async () => {
    const { queue, repository } = setup()

    assert.equal((await queue.serveNext(1)).status, 409)
    assert.equal((await queue.serveNext(3)).status, 409)

    await queue.joinQueue(1, 'user1', true)
    repository.failNextServe = true

    assert.equal((await queue.serveNext(1)).status, 409)
})


//check the three statuses a user can have
test('database queue: status is waiting, served or not in queue', async () => {
    const { queue } = setup()

    await queue.joinQueue(1, 'user1', true)
    await queue.joinQueue(1, 'user2', true)

    const waiting = await queue.getUserStatus(1, 'user2')
    assert.equal(waiting.status, 'waiting')
    assert.equal(waiting.position, 2)
    assert.equal(waiting.queueLength, 2)

    await queue.serveNext(1)

    const served = await queue.getUserStatus(1, 'user1')
    assert.equal(served.status, 'served')
    assert.equal(served.position, 0)

    assert.equal((await queue.getUserStatus(1, 'user9')).status, 'not_in_queue')
    assert.equal((await queue.getUserStatus(3, 'user1')).status, 'not_in_queue')
})


//check that the active queue can be restored after a refresh
test('database queue: finds the queue a user is waiting in', async () => {
    const { queue, repository } = setup()

    await queue.joinQueue(2, 'user1', true)
    await queue.joinQueue(2, 'user2', true)

    assert.deepEqual(await queue.getMyActiveQueue('user2'), {
        activeQueue: { serviceId: 2, position: 2, queueLength: 2 }
    })
    assert.deepEqual(await queue.getMyActiveQueue('user9'), { activeQueue: null })

    repository.getWaitingEntries = async () => []
    assert.deepEqual(await queue.getMyActiveQueue('user2'), { activeQueue: null })
})


//check leaving a queue
test('database queue: a user can leave their own queue only', async () => {
    const { queue, repository } = setup()

    await queue.joinQueue(1, 'user1', true)
    await queue.joinQueue(1, 'user2', true)

    assert.equal((await queue.leaveQueue(2, 'user1')).status, 404)
    assert.equal((await queue.leaveQueue(1, 'user9')).status, 404)

    const result = await queue.leaveQueue(1, 'user1')

    assert.deepEqual(result.queue.map((entry) => entry.userId), ['user2'])
    assert.equal(repository.entries[0].status, 'left')

    repository.leaveQueue = async () => false
    assert.equal((await queue.leaveQueue(1, 'user2')).status, 404)
})


//check that an admin can move someone up or down
test('database queue: changing a priority reorders the queue', async () => {
    const { queue } = setup()

    await queue.joinQueue(1, 'user1', true)
    await queue.joinQueue(1, 'user2', true)
    await queue.joinQueue(1, 'user3', true)

    const raised = await queue.setPriority(1, 'user3', High)

    assert.equal(raised.user.position, 1)
    assert.equal(raised.user.priorityLevel, 'High')
    assert.deepEqual(raised.queue.map((entry) => entry.userId), ['user3', 'user1', 'user2'])

    const lowered = await queue.setPriority(1, 'user1', Low)

    assert.deepEqual(lowered.queue.map((entry) => entry.userId), ['user3', 'user2', 'user1'])
    assert.equal((await queue.serveNext(1)).user.userId, 'user3')
})


//check the errors for changing a priority
test('database queue: priority can only change for someone waiting', async () => {
    const { queue } = setup()

    await queue.joinQueue(1, 'user1', true)

    assert.equal((await queue.setPriority(1, 'user9', High)).status, 404)
    assert.equal((await queue.setPriority(2, 'user1', High)).status, 404)
    assert.equal((await queue.setPriority(3, 'user1', High)).status, 404)
})


//check that an admin can remove someone
test('database queue: an admin can remove a waiting user', async () => {
    const { queue, repository } = setup()

    await queue.joinQueue(1, 'user1', true)
    await queue.joinQueue(1, 'user2', true)

    const result = await queue.removeUser(1, 'user1')

    assert.equal(result.user.userId, 'user1')
    assert.deepEqual(result.queue.map((entry) => entry.userId), ['user2'])
    assert.equal(repository.entries[0].status, 'left')
    assert.equal((await queue.removeUser(1, 'user1')).status, 404)
    assert.equal((await queue.removeUser(3, 'user2')).status, 404)

    //a removed user is free to join again
    assert.equal((await queue.joinQueue(2, 'user1', true)).position, 1)
})


// ---------------------------------------------------------------------------
// Part 2: the SQL the real repository sends
// ---------------------------------------------------------------------------

//a fake MySQL pool that records the SQL and returns canned results
function fakePool(responses = []) {
    const calls = []
    const connection = {
        committed: false,
        rolledBack: false,
        released: false,
        async beginTransaction() {},
        async commit() { this.committed = true },
        async rollback() { this.rolledBack = true },
        release() { this.released = true },
        async execute(sql, values) {
            calls.push({ sql, values })
            return [responses.shift() ?? []]
        }
    }
    return {
        calls,
        connection,
        execute: connection.execute.bind(connection),
        async getConnection() { return connection }
    }
}


//check that waiting rows come back in the shape the queue service uses
test('mysql queue entries: waiting rows are ordered and labelled', async () => {
    const joinedAt = new Date('2026-12-01T15:00:00.000Z')
    const pool = fakePool([[
        { id: 5, userId: 'abc', name: 'Ana', serviceId: 1, priority: 3, joinedAt },
        { id: 4, userId: 'def', name: null, serviceId: 1, priority: 2, joinedAt: '2026-12-01 14:00:00' }
    ]])
    const repository = createMySqlQueueEntryRepository(pool)

    const waiting = await repository.getWaitingEntries(7)

    assert.match(pool.calls[0].sql, /ORDER BY\s+e\.priority DESC,\s+e\.joined_at ASC/)
    assert.deepEqual(pool.calls[0].values, [7])
    assert.deepEqual(waiting[0], {
        id: 5, userId: 'abc', name: 'Ana', serviceId: '1', priority: 3,
        priorityLevel: 'High', joinedAt: '2026-12-01T15:00:00.000Z', position: 1
    })
    assert.equal(waiting[1].name, '')
    assert.equal(waiting[1].priorityLevel, 'Medium')
    assert.equal(waiting[1].position, 2)
    assert.equal(waiting[1].joinedAt, '2026-12-01 14:00:00')
})

test('mysql queue entries: participation history includes named join and outcome events', async () => {
    const joinedAt = new Date('2026-12-01T15:00:00.000Z')
    const servedAt = new Date('2026-12-01T15:04:30.000Z')
    const pool = fakePool([[
        {
            id: '12-served',
            customerName: 'Ana Example',
            serviceId: 1,
            serviceName: 'Advising',
            serviceDescription: 'Meet with an advisor',
            serviceDuration: 15,
            outcome: 'Served',
            createdAt: servedAt,
            waitMinutes: '4.5',
        },
        {
            id: '12-joined',
            customerName: 'Ana Example',
            serviceId: 1,
            serviceName: 'Advising',
            serviceDescription: 'Meet with an advisor',
            serviceDuration: 15,
            outcome: 'Joined',
            createdAt: joinedAt,
            waitMinutes: null,
        },
    ]])
    const repository = createMySqlQueueEntryRepository(pool)

    const entries = await repository.listParticipationHistory({
        serviceId: '1',
        fromDate: '2026-12-01',
        toDate: '2026-12-01',
    })

    assert.match(pool.calls[0].sql, /UNION ALL/)
    assert.match(pool.calls[0].sql, /LEFT JOIN UserProfile/)
    assert.deepEqual(pool.calls[0].values, [
        '1',
        '2026-12-01 00:00:00.000',
        '2026-12-01',
    ])
    assert.equal(entries[0].customerName, 'Ana Example')
    assert.equal(entries[0].outcome, 'Served')
    assert.equal(entries[0].waitMinutes, 4.5)
    assert.equal(entries[1].outcome, 'Joined')
    assert.equal(entries[1].waitMinutes, null)
})


//check the lookups
test('mysql queue entries: lookups return the first row or null', async () => {
    const pool = fakePool([[{ id: 7 }], [], [{ id: 3, queueId: 7, serviceId: 1 }], [], [{ id: 3, status: 'served' }], []])
    const repository = createMySqlQueueEntryRepository(pool)

    assert.deepEqual(await repository.getOpenQueue(1), { id: 7 })
    assert.equal(await repository.getOpenQueue(2), null)
    assert.deepEqual(await repository.getActiveEntry('abc'), { id: 3, queueId: 7, serviceId: 1 })
    assert.equal(await repository.getActiveEntry('def'), null)
    assert.deepEqual(await repository.getLatestEntry(7, 'abc'), { id: 3, status: 'served' })
    assert.equal(await repository.getLatestEntry(7, 'def'), null)

    assert.match(pool.calls[0].sql, /status = 'open'/)
    assert.match(pool.calls[2].sql, /e\.status = 'waiting'/)
    assert.deepEqual(pool.calls[4].values, [7, 'abc'])
})


//check that a new entry is saved with its priority
test('mysql queue entries: inserting saves the priority', async () => {
    const pool = fakePool([{ insertId: 12 }, { insertId: 13 }])
    const repository = createMySqlQueueEntryRepository(pool)

    assert.equal(await repository.insertEntry(7, 'abc', 3), 12)
    assert.equal(await repository.insertEntry(7, 'def'), 13)

    assert.match(pool.calls[0].sql, /INSERT INTO QueueEntry/)
    assert.deepEqual(pool.calls[0].values, [7, 'abc', 3])
    assert.deepEqual(pool.calls[1].values, [7, 'def', 2])
})


//check the updates only touch people who are still waiting
test('mysql queue entries: updates only change waiting entries', async () => {
    const pool = fakePool([{ affectedRows: 1 }, { affectedRows: 0 }, { affectedRows: 1 }, { affectedRows: 1 }])
    const repository = createMySqlQueueEntryRepository(pool)

    assert.equal(await repository.updatePriority(12, 3), true)
    assert.equal(await repository.updatePriority(99, 3), false)
    assert.equal(await repository.leaveQueue(7, 'abc'), true)
    assert.equal(await repository.markServed(12), true)

    assert.match(pool.calls[0].sql, /SET priority = \?\s+WHERE id = \?\s+AND status = 'waiting'/)
    assert.deepEqual(pool.calls[0].values, [3, 12])
    assert.match(pool.calls[2].sql, /SET status = 'left'/)
    assert.match(pool.calls[3].sql, /SET status = 'served'/)
})


//check that a transaction commits, or rolls back when something fails
test('mysql queue entries: transactions commit or roll back', async () => {
    const pool = fakePool()
    const repository = createMySqlQueueEntryRepository(pool)

    assert.equal(await repository.withTransaction(async () => 'done'), 'done')
    assert.equal(pool.connection.committed, true)
    assert.equal(pool.connection.released, true)

    await assert.rejects(
        repository.withTransaction(async () => { throw new Error('failed') }),
        /failed/
    )
    assert.equal(pool.connection.rolledBack, true)
})
