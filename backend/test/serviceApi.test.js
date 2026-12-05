import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'

import { createApp } from '../src/app.js'
import { createAuthService } from '../src/authService.js'


const authService = createAuthService()
const app = createApp({ authService })
let server
let baseUrl
let adminToken
let userToken
let secondUserToken


//start the server and log in as an admin and a user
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

    const user = await request('/api/auth/register', {
        method: 'POST',
        body: { name: 'Test User', email: 'user@example.com', password: 'User1234!' }
    })
    userToken = (await user.json()).token

    const secondUser = await request('/api/auth/register', {
        method: 'POST',
        body: { name: 'Second User', email: 'second-user@example.com', password: 'User1234!' }
    })
    secondUserToken = (await secondUser.json()).token
})


after(async () => {
    await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve())
    })
})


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


//check that logged in users can see the services
test('GET /api/services lists services', async () => {
    const response = await request('/api/services', { token: userToken })
    const data = await response.json()

    assert.equal(response.status, 200)
    assert.equal(data.services.length, 3)
    assert.ok(data.services.every((service) => Number.isInteger(service.queueLength)))
})


test('service list exposes live queue lengths to users', async () => {
    await request('/api/queues/1/join', { method: 'POST', token: userToken })

    const response = await request('/api/services', { token: userToken })
    const data = await response.json()
    const service = data.services.find((item) => item.id === 1)

    assert.equal(service.queueLength, 1)
    await request('/api/queues/1/leave', { method: 'POST', token: userToken })
})


//check that you must log in first
test('GET /api/services requires login', async () => {
    const response = await request('/api/services')

    assert.equal(response.status, 401)
})


//check getting one service and a missing one
test('GET /api/services/:id returns one service or 404', async () => {
    const found = await request('/api/services/1', { token: userToken })
    const missing = await request('/api/services/99', { token: userToken })

    assert.equal(found.status, 200)
    assert.equal((await found.json()).service.name, 'Academic Advising')
    assert.equal(missing.status, 404)
})


//check that only admins can create services
test('regular users cannot create services', async () => {
    const response = await request('/api/services', {
        method: 'POST',
        token: userToken,
        body: { name: 'Tutoring', description: 'Help', duration: 30, priority: 'Low' }
    })

    assert.equal(response.status, 403)
})


//check that an admin can create a service
test('admin can create a service', async () => {
    const response = await request('/api/services', {
        method: 'POST',
        token: adminToken,
        body: { name: 'Tutoring', description: 'Help', duration: 30, priority: 'Low' }
    })
    const data = await response.json()

    assert.equal(response.status, 201)
    assert.equal(data.service.name, 'Tutoring')

    const listed = await request('/api/services', { token: userToken })
    const newService = (await listed.json()).services.find((service) => service.id === data.service.id)
    assert.ok(newService)
    assert.equal(newService.queueLength, 0)
})


//check that bad input returns the field errors
test('creating an invalid service returns 400 with errors', async () => {
    const response = await request('/api/services', {
        method: 'POST',
        token: adminToken,
        body: { name: '', duration: -1 }
    })
    const data = await response.json()

    assert.equal(response.status, 400)
    assert.ok(data.errors.name)
    assert.ok(data.errors.duration)
})

test('service duration must not be a boolean', async () => {
    const response = await request('/api/services', {
        method: 'POST',
        token: adminToken,
        body: {
            name: 'Boolean Duration',
            description: 'Invalid duration input',
            duration: true,
            priority: 'Low'
        }
    })
    const data = await response.json()

    assert.equal(response.status, 400)
    assert.ok(data.errors.duration)
})


//check that an admin can update a service
test('admin can update a service', async () => {
    const response = await request('/api/services/2', {
        method: 'PUT',
        token: adminToken,
        body: { duration: 25 }
    })
    const data = await response.json()

    assert.equal(response.status, 200)
    assert.equal(data.service.duration, 25)
})

test('service priority determines queue order through the API', async () => {
    const created = await request('/api/services', {
        method: 'POST',
        token: adminToken,
        body: {
            name: 'Priority Test',
            description: 'Queue ordering test',
            duration: 10,
            priority: 'Low'
        }
    })
    const service = (await created.json()).service

    await request(`/api/queues/${service.id}/join`, { method: 'POST', token: userToken })
    await request(`/api/services/${service.id}`, {
        method: 'PUT',
        token: adminToken,
        body: { priority: 'High' }
    })
    await request(`/api/queues/${service.id}/join`, { method: 'POST', token: secondUserToken })

    const queueResponse = await request(`/api/queues/${service.id}`, { token: adminToken })
    const queue = (await queueResponse.json()).queue
    assert.equal(queueResponse.status, 200)
    assert.deepEqual(queue.map((entry) => entry.priority), [2, 0])
    assert.equal(queue[0].name, 'Second User')

    const served = await request(`/api/queues/${service.id}/next`, {
        method: 'POST',
        token: adminToken
    })
    assert.equal((await served.json()).user.name, 'Second User')
    await request(`/api/queues/${service.id}/leave`, { method: 'POST', token: userToken })
})


//check that closing a service blocks people from joining
test('closed services cannot be joined', async () => {
    const close = await request('/api/services/2/status', {
        method: 'PATCH',
        token: adminToken,
        body: { isOpen: false }
    })
    const join = await request('/api/queues/2/join', {
        method: 'POST',
        token: userToken
    })

    assert.equal(close.status, 200)
    assert.equal(join.status, 409)
})


//check that a user gets their wait time after joining
test('user gets a wait time after joining a queue', async () => {
    const notInQueue = await request('/api/services/1/wait-time', { token: userToken })
    assert.equal(notInQueue.status, 404)

    await request('/api/queues/1/join', { method: 'POST', token: userToken })

    const response = await request('/api/services/1/wait-time', { token: userToken })
    const data = await response.json()

    assert.equal(response.status, 200)
    assert.equal(data.position, 1)
    assert.equal(data.waitMinutes, 0)
})