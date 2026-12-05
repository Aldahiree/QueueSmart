import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'

import { createApp } from '../src/app.js'
import { createAuthService } from '../src/authService.js'


// Person 3 (Final) - priority ordering and admin queue management through the API.
// Service 1 is Academic Advising (Medium) and service 2 is Financial Aid (High).

const authService = createAuthService()
const app = createApp({ authService })
let server
let baseUrl
let adminToken
const users = {}


//helper to call the API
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


async function register(name) {
    const response = await request('/api/auth/register', {
        method: 'POST',
        body: { name, email: `${name.toLowerCase()}@example.com`, password: 'User1234!' }
    })
    const session = await response.json()
    users[name] = { token: session.token, id: session.user.id }
}


async function waitingNames(serviceId) {
    const response = await request(`/api/queues/${serviceId}`, { token: adminToken })
    return (await response.json()).queue.map((entry) => entry.name)
}


//start the server and log in as an admin and four users
before(async () => {
    await authService.seedAdministrator({
        email: 'admin@example.com',
        password: 'test-admin-password'
    })

    server = app.listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    baseUrl = `http://127.0.0.1:${server.address().port}`

    const admin = await request('/api/auth/login', {
        method: 'POST',
        body: { email: 'admin@example.com', password: 'test-admin-password' }
    })
    adminToken = (await admin.json()).token

    for (const name of ['Alice', 'Bob', 'Cara', 'Dan']) {
        await register(name)
    }
})


after(async () => {
    await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve())
    })
})


//check that an entry takes the service priority when the user sends none
test('a new entry uses the service priority level by default', async () => {
    const join = await request('/api/queues/1/join', { method: 'POST', token: users.Alice.token })
    const queue = await (await request('/api/queues/1', { token: adminToken })).json()

    assert.equal(join.status, 201)
    assert.equal(queue.queue[0].priorityLevel, 'Medium')
    assert.equal(queue.queue[0].priority, 2)
})


//check that queue entries do not all get the same priority
test('a higher priority entry is placed ahead of earlier lower ones', async () => {
    const low = await request('/api/queues/1/join', {
        method: 'POST', token: users.Bob.token, body: { priority: 'Low' }
    })
    const high = await request('/api/queues/1/join', {
        method: 'POST', token: users.Cara.token, body: { priority: 'High' }
    })

    assert.equal((await low.json()).position, 2)
    assert.equal((await high.json()).position, 1)
    assert.deepEqual(await waitingNames(1), ['Cara', 'Alice', 'Bob'])
})


//check that a made up priority is rejected
test('joining with an unknown priority is rejected', async () => {
    for (const priority of ['Urgent', 3, true, null]) {
        const response = await request('/api/queues/1/join', {
            method: 'POST', token: users.Dan.token, body: { priority }
        })

        assert.equal(response.status, 400)
    }

    assert.equal((await waitingNames(1)).length, 3)
})


//check that priority decides who is served, not only arrival time
test('serve next takes the highest priority user first', async () => {
    const response = await request('/api/queues/1/next', { method: 'POST', token: adminToken })
    const data = await response.json()

    assert.equal(response.status, 200)
    assert.equal(data.user.name, 'Cara')
    assert.deepEqual(await waitingNames(1), ['Alice', 'Bob'])
})


//check that an admin can move someone up the line
test('admin can change the priority of a waiting user', async () => {
    const response = await request(`/api/queues/1/entries/${users.Bob.id}/priority`, {
        method: 'PATCH', token: adminToken, body: { priority: 'High' }
    })
    const data = await response.json()

    assert.equal(response.status, 200)
    assert.equal(data.user.priorityLevel, 'High')
    assert.equal(data.user.position, 1)
    assert.deepEqual(await waitingNames(1), ['Bob', 'Alice'])

    const status = await (await request('/api/queues/1/status', { token: users.Bob.token })).json()
    assert.equal(status.position, 1)
})


//check that the user is told when their priority changes
test('a priority change notifies the user', async () => {
    const data = await (await request('/api/notifications', { token: users.Bob.token })).json()

    assert.ok(data.notifications.some((n) => n.message.includes('priority in the Academic Advising queue is now High')))
})


//check the errors for changing a priority
test('changing a priority checks the level, the user and the service', async () => {
    const path = `/api/queues/1/entries/${users.Bob.id}/priority`

    const badLevel = await request(path, { method: 'PATCH', token: adminToken, body: { priority: 'Urgent' } })
    const noBody = await request(path, { method: 'PATCH', token: adminToken })
    const notWaiting = await request(`/api/queues/1/entries/${users.Dan.id}/priority`, {
        method: 'PATCH', token: adminToken, body: { priority: 'Low' }
    })
    const noService = await request(`/api/queues/99/entries/${users.Bob.id}/priority`, {
        method: 'PATCH', token: adminToken, body: { priority: 'Low' }
    })
    const notAdmin = await request(path, { method: 'PATCH', token: users.Alice.token, body: { priority: 'High' } })

    assert.equal(badLevel.status, 400)
    assert.equal(noBody.status, 400)
    assert.equal(notWaiting.status, 404)
    assert.equal(noService.status, 404)
    assert.equal(notAdmin.status, 403)
})


//check that an admin can remove someone who is waiting
test('admin can remove a waiting user', async () => {
    const response = await request(`/api/queues/1/entries/${users.Bob.id}`, {
        method: 'DELETE', token: adminToken
    })
    const data = await response.json()

    assert.equal(response.status, 200)
    assert.equal(data.user.name, 'Bob')
    assert.deepEqual(await waitingNames(1), ['Alice'])

    const status = await (await request('/api/queues/1/status', { token: users.Bob.token })).json()
    assert.equal(status.status, 'not_in_queue')
})


//check that being removed is saved for the user to see
test('a removed user gets a history row and a notification', async () => {
    const history = await (await request('/api/history', { token: users.Bob.token })).json()
    const data = await (await request('/api/notifications', { token: users.Bob.token })).json()

    assert.equal(history.history[0].outcome, 'Left queue')
    assert.ok(data.notifications.some((n) => n.message.includes('removed you from the Academic Advising queue')))
})


//check the errors for removing a user
test('removing a user checks the user, the service and the role', async () => {
    const notWaiting = await request(`/api/queues/1/entries/${users.Bob.id}`, { method: 'DELETE', token: adminToken })
    const noService = await request(`/api/queues/99/entries/${users.Bob.id}`, { method: 'DELETE', token: adminToken })
    const notAdmin = await request(`/api/queues/1/entries/${users.Alice.id}`, { method: 'DELETE', token: users.Bob.token })

    assert.equal(notWaiting.status, 404)
    assert.equal(noService.status, 404)
    assert.equal(notAdmin.status, 403)
    assert.deepEqual(await waitingNames(1), ['Alice'])
})


//check that the active queue comes back with the service name
test('the active queue includes the service name', async () => {
    const waiting = await (await request('/api/queues/me/active', { token: users.Alice.token })).json()
    const none = await (await request('/api/queues/me/active', { token: users.Dan.token })).json()

    assert.equal(waiting.activeQueue.serviceId, 1)
    assert.equal(waiting.activeQueue.serviceName, 'Academic Advising')
    assert.equal(waiting.activeQueue.position, 1)
    assert.equal(none.activeQueue, null)
})


//check that closing a service does not silently drop the people waiting
test('closing a service removes and notifies everyone waiting', async () => {
    await request('/api/queues/2/join', { method: 'POST', token: users.Dan.token })

    const close = await request('/api/services/2/status', {
        method: 'PATCH', token: adminToken, body: { isOpen: false }
    })
    assert.equal(close.status, 200)

    const active = await (await request('/api/queues/me/active', { token: users.Dan.token })).json()
    const history = await (await request('/api/history', { token: users.Dan.token })).json()
    const data = await (await request('/api/notifications', { token: users.Dan.token })).json()

    assert.equal(active.activeQueue, null)
    assert.deepEqual(history.history.map((entry) => entry.outcome), ['Left queue', 'Joined'])
    assert.ok(data.notifications.some((n) => n.message.includes('Financial Aid queue was closed')))
})


//check that closing through an edit behaves the same way
test('closing a service by editing it also notifies everyone waiting', async () => {
    await request('/api/services/2/status', { method: 'PATCH', token: adminToken, body: { isOpen: true } })
    await request('/api/queues/2/join', { method: 'POST', token: users.Dan.token })
    await request('/api/notifications', { method: 'DELETE', token: users.Dan.token })

    const edit = await request('/api/services/2', {
        method: 'PUT', token: adminToken, body: { isOpen: false }
    })
    const data = await (await request('/api/notifications', { token: users.Dan.token })).json()

    assert.equal(edit.status, 200)
    assert.ok(data.notifications.some((n) => n.message.includes('Financial Aid queue was closed')))
    assert.equal((await waitingNames(2)).length, 0)
})


//check that edits which do not close the service leave the queue alone
test('editing or reopening a service keeps the people waiting', async () => {
    const edit = await request('/api/services/1', {
        method: 'PUT', token: adminToken, body: { duration: 20 }
    })
    const reopen = await request('/api/services/1/status', {
        method: 'PATCH', token: adminToken, body: { isOpen: true }
    })
    const missing = await request('/api/services/99/status', {
        method: 'PATCH', token: adminToken, body: { isOpen: false }
    })

    assert.equal(edit.status, 200)
    assert.equal(reopen.status, 200)
    assert.equal(missing.status, 404)
    assert.deepEqual(await waitingNames(1), ['Alice'])
})


//check that true is not accepted as a duration of one minute
test('the API rejects a duration that is not a number', async () => {
    for (const duration of [true, false, null, [5], '', '1e2', 2.5]) {
        const response = await request('/api/services', {
            method: 'POST',
            token: adminToken,
            body: { name: 'Bad Duration', description: 'Should not be saved', duration, priority: 'Low' }
        })
        const data = await response.json()

        assert.equal(response.status, 400)
        assert.ok(data.errors.duration)
    }

    const edit = await request('/api/services/1', {
        method: 'PUT', token: adminToken, body: { duration: true }
    })
    const services = await (await request('/api/services', { token: adminToken })).json()

    assert.equal(edit.status, 400)
    assert.equal(services.services.some((service) => service.name === 'Bad Duration'), false)
    assert.equal(services.services.find((service) => service.id === 1).duration, 20)
})
