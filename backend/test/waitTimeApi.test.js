import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'

import { createApp } from '../src/app.js'
import { createAuthService } from '../src/authService.js'
import { createInMemoryWaitHistoryRepository } from '../src/waitTimePredictor.js'


// Person 2 API tests for the smart wait-time endpoints

const authService = createAuthService()
const app = createApp({ authService })
let server
let baseUrl
let adminToken
const userTokens = []


async function request(path, { token, body, ...options } = {}) {
    const headers = new Headers()
    if (body) headers.set('Content-Type', 'application/json')
    if (token) headers.set('Authorization', `Bearer ${token}`)

    return fetch(`${baseUrl}${path}`, {
        ...options,
        headers,
        body: body ? JSON.stringify(body) : undefined
    })
}


before(async () => {
    await authService.seedAdministrator({ email: 'admin@example.com', password: 'test-admin-password' })

    server = app.listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    baseUrl = `http://127.0.0.1:${server.address().port}`

    const admin = await request('/api/auth/login', {
        method: 'POST',
        body: { email: 'admin@example.com', password: 'test-admin-password' }
    })
    adminToken = (await admin.json()).token

    for (const n of [1, 2, 3]) {
        const user = await request('/api/auth/register', {
            method: 'POST',
            body: { name: `Wait User ${n}`, email: `wait${n}@example.com`, password: 'User1234!' }
        })
        userTokens.push((await user.json()).token)
    }
})


after(async () => {
    await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve())
    })
})


test('wait estimates require login', async () => {
    const response = await request('/api/services/wait-estimates')
    assert.equal(response.status, 401)
})


test('estimates list only open services and recommend one', async () => {
    const response = await request('/api/services/wait-estimates', { token: userTokens[0] })
    const data = await response.json()

    assert.equal(response.status, 200)
    // seeded data: Academic Advising and Financial Aid are open, IT Help Desk is closed
    assert.equal(data.estimates.length, 2)
    assert.ok(data.estimates.every(estimate => estimate.isOpen))
    assert.ok(data.shortestWaitServiceId)
})


test('estimate before and after joining a queue', async () => {
    // two other users are already waiting for Academic Advising (15 min)
    await request('/api/queues/1/join', { method: 'POST', token: userTokens[1] })
    await request('/api/queues/1/join', { method: 'POST', token: userTokens[2] })

    const beforeJoin = await (await request('/api/services/1/wait-estimate', { token: userTokens[0] })).json()
    assert.equal(beforeJoin.estimate.inQueue, false)
    assert.equal(beforeJoin.estimate.peopleAhead, 2)
    assert.equal(beforeJoin.estimate.estimatedWaitMinutes, 30)
    assert.equal(beforeJoin.estimate.basedOn, 'service setting')

    await request('/api/queues/1/join', { method: 'POST', token: userTokens[0] })

    const afterJoin = await (await request('/api/services/1/wait-estimate', { token: userTokens[0] })).json()
    assert.equal(afterJoin.estimate.inQueue, true)
    assert.equal(afterJoin.estimate.position, 3)
    assert.equal(afterJoin.estimate.peopleAhead, 2)
})


test('serving users builds history that the estimate learns from', async () => {
    // serves happen seconds apart, so observed time per person is far below 15 minutes
        await request('/api/queues/1/next', { method: 'POST', token: adminToken })
    // short pause so the two serves never land on the same millisecond
    await new Promise((resolve) => setTimeout(resolve, 25))
    await request('/api/queues/1/next', { method: 'POST', token: adminToken })
    const data = await (await request('/api/services/1/wait-estimate', { token: userTokens[0] })).json()

    assert.equal(data.estimate.sampleSize, 1)
    assert.ok(data.estimate.minutesPerPerson < 15)
    assert.equal(data.estimate.peopleAhead, 0)
})


test('unknown service returns 404', async () => {
    const response = await request('/api/services/999/wait-estimate', { token: userTokens[0] })
    assert.equal(response.status, 404)
})


test('a provided history repository is used instead of the in-memory tracker', async () => {
    const history = createInMemoryWaitHistoryRepository()
    const customApp = createApp({ authService, waitHistoryRepository: history })
    const customServer = customApp.listen(0, '127.0.0.1')
    await new Promise((resolve) => customServer.once('listening', resolve))
    const url = `http://127.0.0.1:${customServer.address().port}`

    try {
        for (let i = 1; i <= 11; i++) {
            await history.record({
                serviceId: 2,
                joinedAt: '2026-12-01T10:00:00.000Z',
                servedAt: new Date(Date.parse('2026-12-01T10:00:00.000Z') + i * 4 * 60000).toISOString()
            })
        }
        const response = await fetch(`${url}/api/services/2/wait-estimate`, {
            headers: { Authorization: `Bearer ${userTokens[0]}` }
        })
        const data = await response.json()

        assert.equal(data.estimate.basedOn, 'history')
        assert.equal(data.estimate.observedMinutesPerPerson, 4)
        assert.equal(data.estimate.confidence, 'high')
    } finally {
        await new Promise((resolve) => customServer.close(resolve))
    }
})
