import test from 'node:test'
import assert from 'node:assert/strict'

import {
    serviceTimeSamples,
    median,
    predictWaitTime,
    createInMemoryWaitHistoryRepository,
    createWaitTimeService,
    withWaitHistory,
    PRIOR_STRENGTH
} from '../src/waitTimePredictor.js'
import { createMySqlWaitHistoryRepository } from '../src/mysqlWaitHistoryRepository.js'
import { createServiceService, createInMemoryServiceRepository } from '../src/serviceService.js'
import { createQueueService } from '../src/queueService.js'


// Person 2 tests for the smart wait-time feature

const START = Date.parse('2026-12-01T10:00:00.000Z')
const at = minutes => new Date(START + minutes * 60000).toISOString()

// everyone joins at 10:00 and is called every `gap` minutes
function servedEvery(gap, count, queueId = 1) {
    return Array.from({ length: count }, (_, i) => ({
        queueId,
        joinedAt: at(0),
        servedAt: at((i + 1) * gap)
    }))
}


// ---- samples and median ----

test('samples are the gaps between consecutive serves', () => {
    const samples = serviceTimeSamples(servedEvery(6, 4), 10)
    assert.deepEqual(samples, [6, 6, 6])
})

test('idle time before a late joiner is not counted', () => {
    const entries = [
        { queueId: 1, joinedAt: at(0), servedAt: at(5) },
        // joined 30 minutes after the last call, served 4 minutes later
        { queueId: 1, joinedAt: at(35), servedAt: at(39) }
    ]
    assert.deepEqual(serviceTimeSamples(entries, 10), [4])
})

test('serves from different queue sessions are not compared', () => {
    const entries = [
        { queueId: 1, joinedAt: at(0), servedAt: at(5) },
        { queueId: 2, joinedAt: at(0), servedAt: at(8) }
    ]
    assert.deepEqual(serviceTimeSamples(entries, 10), [])
})

test('long breaks are treated as outliers and dropped', () => {
    const entries = [
        { queueId: 1, joinedAt: at(0), servedAt: at(5) },
        { queueId: 1, joinedAt: at(0), servedAt: at(5 + 60) } // 60 min > 4 x 10
    ]
    assert.deepEqual(serviceTimeSamples(entries, 10), [])
})

test('entries are sorted by serve time and bad dates are skipped', () => {
    const entries = [
        { queueId: 1, joinedAt: at(0), servedAt: at(12) },
        { queueId: 1, joinedAt: 'not a date', servedAt: at(3) },
        { queueId: 1, joinedAt: new Date(START), servedAt: new Date(START + 4 * 60000) }
    ]
    assert.deepEqual(serviceTimeSamples(entries, 10), [8])
})

test('samples of a non-array are empty', () => {
    assert.deepEqual(serviceTimeSamples(null, 10), [])
})

test('median handles odd, even and empty lists', () => {
    assert.equal(median([3, 1, 2]), 2)
    assert.equal(median([4, 1, 3, 2]), 2.5)
    assert.equal(median([]), null)
})


// ---- prediction ----

test('with no history the estimate matches the A3 formula', () => {
    const result = predictWaitTime({ configuredMinutes: 15, history: [], peopleAhead: 3 })

    assert.equal(result.minutesPerPerson, 15)
    assert.equal(result.estimatedWaitMinutes, 45)
    assert.equal(result.basedOn, 'service setting')
    assert.equal(result.confidence, 'low')
    assert.equal(result.observedMinutesPerPerson, null)
})

test('history pulls the estimate toward the real service time', () => {
    // 10 samples of 5 minutes, configured 15
    const result = predictWaitTime({ configuredMinutes: 15, history: servedEvery(5, 11), peopleAhead: 2 })
    const weight = 10 / (10 + PRIOR_STRENGTH)
    const expected = weight * 5 + (1 - weight) * 15

    assert.equal(result.sampleSize, 10)
    assert.equal(result.observedMinutesPerPerson, 5)
    assert.equal(result.minutesPerPerson, Math.round(expected * 10) / 10)
    assert.equal(result.estimatedWaitMinutes, Math.round(2 * expected))
    assert.equal(result.basedOn, 'history')
    assert.equal(result.confidence, 'high')
})

test('a few samples give medium confidence', () => {
    const result = predictWaitTime({ configuredMinutes: 10, history: servedEvery(12, 4), peopleAhead: 1 })
    assert.equal(result.confidence, 'medium')
    assert.ok(result.minutesPerPerson > 10)
})

test('nobody ahead means no wait', () => {
    const result = predictWaitTime({ configuredMinutes: 10, history: servedEvery(5, 6), peopleAhead: 0 })
    assert.equal(result.estimatedWaitMinutes, 0)
})

test('rejects bad inputs', () => {
    assert.equal(predictWaitTime({ configuredMinutes: 0, peopleAhead: 1 }).status, 400)
    assert.equal(predictWaitTime({ configuredMinutes: 10, peopleAhead: -1 }).status, 400)
    assert.equal(predictWaitTime({ configuredMinutes: 10, peopleAhead: 1.5 }).status, 400)
})


// ---- in-memory history ----

test('in-memory history filters by service and keeps the newest entries', async () => {
    const history = createInMemoryWaitHistoryRepository()
    await history.record({ serviceId: 1, joinedAt: at(0), servedAt: at(1) })
    await history.record({ serviceId: 2, joinedAt: at(0), servedAt: at(2) })
    await history.record({ serviceId: 1, queueId: 7, joinedAt: at(0), servedAt: at(3) })
    await history.record({ serviceId: 1, joinedAt: at(0) })

    const all = await history.getServedEntries(1)
    const latest = await history.getServedEntries(1, 1)

    assert.equal(all.length, 3)
    assert.equal(all[1].queueId, '7')
    assert.ok(all[2].servedAt)
    assert.equal(latest.length, 1)
})

test('withWaitHistory records each successful serve', async () => {
    const history = createInMemoryWaitHistoryRepository()
    const queue = withWaitHistory(createQueueService(), history)

    assert.equal((await queue.serveNext(1)).status, 409) // empty queue, nothing recorded
    queue.joinQueue(1, 'a', true)
    await queue.serveNext(1)

    const entries = await history.getServedEntries(1)
    assert.equal(entries.length, 1)
    assert.ok(entries[0].joinedAt)
})


// ---- MySQL repository with a fake pool ----

function fakePool(rows) {
    const calls = []
    return {
        calls,
        async execute(sql, values) {
            calls.push({ sql, values })
            return [rows]
        }
    }
}

test('MySQL history reads served entries for the service, oldest first', async () => {
    const pool = fakePool([
        { queueId: 4, joinedAt: new Date(START), servedAt: new Date(START + 120000) },
        { queueId: 4, joinedAt: new Date(START), servedAt: new Date(START + 60000) }
    ])
    const rows = await createMySqlWaitHistoryRepository(pool).getServedEntries(2, 10)

    assert.match(pool.calls[0].sql, /e\.status = 'served'/)
    assert.match(pool.calls[0].sql, /LIMIT 10/)
    assert.deepEqual(pool.calls[0].values, [2])
    assert.equal(rows[0].queueId, '4')
    assert.ok(rows[0].servedAt < rows[1].servedAt)
})

test('MySQL history falls back to the default limit for bad values', async () => {
    const pool = fakePool([])
    await createMySqlWaitHistoryRepository(pool).getServedEntries(1, 'DROP TABLE')
    assert.match(pool.calls[0].sql, /LIMIT 30/)
})


// ---- wait-time service ----

function setup() {
    const serviceService = createServiceService({ serviceRepository: createInMemoryServiceRepository() })
    const queueService = createQueueService()
    const historyRepository = createInMemoryWaitHistoryRepository()
    const waitTimeService = createWaitTimeService({ serviceService, queueService, historyRepository })
    return { serviceService, queueService, historyRepository, waitTimeService }
}

test('before joining, everyone in line counts as ahead', async () => {
    const { serviceService, queueService, waitTimeService } = setup()
    const { service } = await serviceService.createService({
        name: 'Advising', description: 'Advisor', duration: 10, priority: 'Low'
    })
    queueService.joinQueue(service.id, 'a', true)
    queueService.joinQueue(service.id, 'b', true)

    const { estimate } = await waitTimeService.estimateService(service.id, 'me')

    assert.equal(estimate.inQueue, false)
    assert.equal(estimate.peopleAhead, 2)
    assert.equal(estimate.estimatedWaitMinutes, 20)
    assert.equal(estimate.position, null)
})

test('after joining, only people ahead count', async () => {
    const { serviceService, queueService, waitTimeService } = setup()
    const { service } = await serviceService.createService({
        name: 'Advising', description: 'Advisor', duration: 10, priority: 'Low'
    })
    queueService.joinQueue(service.id, 'a', true)
    queueService.joinQueue(service.id, 'me', true)

    const { estimate } = await waitTimeService.estimateService(service.id, 'me')

    assert.equal(estimate.inQueue, true)
    assert.equal(estimate.position, 2)
    assert.equal(estimate.peopleAhead, 1)
})

test('unknown service returns 404', async () => {
    const { waitTimeService } = setup()
    const result = await waitTimeService.estimateService(99, 'me')
    assert.equal(result.status, 404)
})

test('open-service estimates pick the shortest predicted wait', async () => {
    const { serviceService, queueService, historyRepository, waitTimeService } = setup()
    const { service: slow } = await serviceService.createService({
        name: 'Slow', description: 'Slow desk', duration: 10, priority: 'Low'
    })
    const { service: fast } = await serviceService.createService({
        name: 'Fast', description: 'Fast desk', duration: 10, priority: 'Low'
    })
    await serviceService.createService({
        name: 'Closed', description: 'Closed desk', duration: 1, priority: 'Low', isOpen: false
    })

    // same line length, but history shows Fast really takes 2 minutes per person
    for (const id of [slow.id, fast.id]) {
        queueService.joinQueue(id, `${id}-a`, true)
        queueService.joinQueue(id, `${id}-b`, true)
    }
    for (const entry of servedEvery(2, 11, fast.queueId)) {
        await historyRepository.record({ serviceId: fast.id, ...entry })
    }

    const result = await waitTimeService.estimateOpenServices('me')

    assert.equal(result.estimates.length, 2)
    assert.equal(result.shortestWaitServiceId, fast.id)
})

test('no open services means no recommendation', async () => {
    const { waitTimeService } = setup()
    const result = await waitTimeService.estimateOpenServices('me')
    assert.deepEqual(result, { estimates: [], shortestWaitServiceId: null })
})
