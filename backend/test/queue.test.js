import test from 'node:test'
import assert from 'node:assert/strict'

import { createQueueService } from '../src/queueService.js'
import { createNotificationService } from '../src/notificationService.js'
import { createHistoryService } from '../src/historyService.js'
import { createInMemoryNotificationRepository } from '../src/notificationRepository.js'
import { withQueueActivity } from '../src/queueActivity.js'


//check if someone can join a queue
test('user can join a queue', () => {
    const service = createQueueService()

    const result = service.joinQueue(1, 'user1', true)

    assert.equal(result.position, 1)
    assert.equal(service.getQueue(1).length, 1)
})


//check that the same user cannot join twice
test('user cannot join the same queue twice', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true)

    const result = service.joinQueue(1, 'user1', true)

    assert.equal(result.status, 409)
    assert.equal(service.getQueue(1).length, 1)
})


//check that closed services do not accept users
test('cannot join a closed service', () => {
    const service = createQueueService()

    const result = service.joinQueue(1, 'user1', false)

    assert.equal(result.status, 409)
    assert.equal(service.getQueue(1).length, 0)
})


//check if the user can leave
test('user can leave their queue', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true)
    service.leaveQueue(1, 'user1')

    assert.equal(service.getQueue(1).length, 0)
})


//check if the users stay in arrival order
test('users are ordered by arrival time', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true)
    service.joinQueue(1, 'user2', true)

    const queue = service.getQueue(1)

    assert.equal(queue[0].userId, 'user1')
    assert.equal(queue[1].userId, 'user2')
})


//check if higher priority users move ahead
test('higher priority users go first', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true, 0)
    service.joinQueue(1, 'user2', true, 2)

    const queue = service.getQueue(1)

    assert.equal(queue[0].userId, 'user2')
})


//check if the admin serves the correct person
test('serve next removes the first waiting user', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true)
    service.joinQueue(1, 'user2', true)

    const result = service.serveNext(1)

    assert.equal(result.user.userId, 'user1')
    assert.equal(service.getQueue(1).length, 1)
})


//check that different services have separate queues
test('each service has its own queue', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true)
    service.joinQueue(2, 'user2', true)

    assert.equal(service.getQueue(1)[0].userId, 'user1')
    assert.equal(service.getQueue(2)[0].userId, 'user2')
})

//check if the position changes after serving someone
test('user position updates after serving the first user', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true)
    service.joinQueue(1, 'user2', true)

    const before = service.getUserStatus(1, 'user2')

    assert.equal(before.position, 2)

    service.serveNext(1)

    const after = service.getUserStatus(1, 'user2')

    assert.equal(after.position, 1)
    assert.equal(service.getUserStatus(1, 'user1').status, 'served')
})
//check that a user cannot join two different queues
test('user cannot join two services at once', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true)

    const result = service.joinQueue(2, 'user1', true)

    assert.equal(result.status, 409)
    assert.equal(service.getQueue(2).length, 0)
})

//check that people with the same priority keep their arrival order
test('same priority users stay in arrival order', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true, 2)
    service.joinQueue(1, 'user2', true, 3)
    service.joinQueue(1, 'user3', true, 2)
    service.joinQueue(1, 'user4', true, 1)

    const queue = service.getQueue(1)

    assert.deepEqual(queue.map(entry => entry.userId), ['user2', 'user1', 'user3', 'user4'])
    assert.deepEqual(queue.map(entry => entry.priorityLevel), ['High', 'Medium', 'Medium', 'Low'])
})


//check that a new entry is Medium unless a priority is given
test('priority defaults to Medium', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true)
    service.joinQueue(1, 'user2', true, 'soon')

    assert.deepEqual(service.getQueue(1).map(entry => entry.priority), [2, 2])
})


//check that an admin can move someone up the line
test('changing a priority moves the user in the queue', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true)
    service.joinQueue(1, 'user2', true)

    const result = service.setPriority(1, 'user2', 3)

    assert.equal(result.user.position, 1)
    assert.equal(result.user.priorityLevel, 'High')
    assert.equal(service.serveNext(1).user.userId, 'user2')
    assert.equal(service.setPriority(1, 'user9', 3).status, 404)
})


//check that an admin can remove someone who is waiting
test('removing a user takes them out of the queue', () => {
    const service = createQueueService()

    service.joinQueue(1, 'user1', true)
    service.joinQueue(1, 'user2', true)

    const result = service.removeUser(1, 'user1')

    assert.equal(result.user.userId, 'user1')
    assert.deepEqual(result.queue.map(entry => entry.userId), ['user2'])
    assert.equal(service.removeUser(1, 'user1').status, 404)
    assert.equal(service.getUserStatus(1, 'user1').status, 'not_in_queue')
})

//check that someone pushed back by a priority change is told again when they get close again
test('a user moved back down the line is notified again when they are next', async () => {
    const notificationRepository = createInMemoryNotificationRepository()
    const notificationService = createNotificationService({ notificationRepository })
    const service = withQueueActivity(createQueueService(), {
        notificationService,
        historyService: createHistoryService({ notificationRepository }),
        getService: () => ({ name: 'Advising' })
    })
    const nextCount = async () => (await notificationService.list('user1'))
        .filter(n => n.message.includes('next in line')).length

    await service.joinQueue(1, 'user1', true, 3)
    await service.joinQueue(1, 'user2', true, 2)
    await service.joinQueue(1, 'user3', true, 2)
    assert.equal(await nextCount(), 1)

    //user1 drops to the back, then the two people ahead are served
    await service.setPriority(1, 'user1', 1)
    assert.equal(service.getUserStatus(1, 'user1').position, 3)

    await service.serveNext(1)
    await service.serveNext(1)

    assert.equal(service.getUserStatus(1, 'user1').position, 1)
    assert.equal(await nextCount(), 2)
})
