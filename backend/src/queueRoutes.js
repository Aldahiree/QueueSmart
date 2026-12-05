import { Router } from 'express'

import { DEFAULT_PRIORITY, toPriorityValue } from './priority.js'


// Person 3 (Final): work out the priority for a new queue entry.
// Users can say how urgent their visit is when they join. If they do not,
// the entry takes the priority level the admin gave the service.
function defaultPriority(user, service, requested) {
    return toPriorityValue(requested)
        ?? toPriorityValue(service?.priority)
        ?? DEFAULT_PRIORITY
}


export function createQueueRoutes({
    queueService,
    getService,
    getPriority = defaultPriority
}) {

    const router = Router()


    // Send the response depending on whether the request worked
    function sendResult(response, result, status = 200) {
        if (result.error) {
            return response.status(result.status).json({
                message: result.error
            })
        }

        return response.status(status).json(result)
    }


    // Check if the person is an administrator
    function adminOnly(request, response, next) {
        if (request.user.role !== 'Administrator') {
            return response.status(403).json({
                message: 'Only administrators can do this.'
            })
        }

        next()
    }


    // Person 3: Restore the user's active queue after refreshing
    router.get('/me/active', async (request, response) => {

        if (request.user.role !== 'User') {
            return response.status(403).json({
                message: 'Only users can check their queue.'
            })
        }

        const result = await queueService.getMyActiveQueue(
            request.user.id
        )

        if (!result.activeQueue) {
            return response.json(result)
        }

        // Include the service name so the frontend can show it right away
        const service = await getService(result.activeQueue.serviceId)

        return response.json({
            activeQueue: {
                ...result.activeQueue,
                serviceName: service?.name ?? null
            }
        })
    })


    // Let a user join a queue
    router.post('/:serviceId/join', async (request, response) => {

        if (request.user.role !== 'User') {
            return response.status(403).json({
                message: 'Only users can join queues.'
            })
        }

        const service = await getService(request.params.serviceId)

        if (!service) {
            return response.status(404).json({
                message: 'Service not found.'
            })
        }

        // Get the service status from the backend
        const isOpen = service.isOpen === true ||
            String(service.status).toLowerCase() === 'open'

        // Person 3 (Final): the user may send Low, Medium, or High
        const requested = request.body?.priority

        if (requested !== undefined && toPriorityValue(requested) === null) {
            return response.status(400).json({
                message: 'Priority must be Low, Medium, or High.'
            })
        }

        const priority = getPriority(request.user, service, requested)

        const result = await queueService.joinQueue(
            request.params.serviceId,
            request.user.id,
            isOpen,
            priority,
            request.user.name
        )

        return sendResult(response, result, 201)
    })


    // Let a user leave their queue
    router.post('/:serviceId/leave', async (request, response) => {

        if (request.user.role !== 'User') {
            return response.status(403).json({
                message: 'Only users can leave queues.'
            })
        }

        const result = await queueService.leaveQueue(
            request.params.serviceId,
            request.user.id,
            request.user.name
        )

        return sendResult(response, result)
    })


    // Let users check their own queue status
    router.get('/:serviceId/status', async (request, response) => {

        if (request.user.role !== 'User') {
            return response.status(403).json({
                message: 'Only users can check their queue status.'
            })
        }

        const service = await getService(request.params.serviceId)

        if (!service) {
            return response.status(404).json({
                message: 'Service not found.'
            })
        }

        const result = await queueService.getUserStatus(
            request.params.serviceId,
            request.user.id
        )

        return response.json(result)
    })


    // Allow an admin to see everyone waiting
    router.get('/:serviceId', adminOnly, async (request, response) => {

        const service = await getService(request.params.serviceId)

        if (!service) {
            return response.status(404).json({
                message: 'Service not found.'
            })
        }

        const queue = await queueService.getQueue(
            request.params.serviceId
        )

        return response.json({
            serviceId: request.params.serviceId,
            queueLength: queue.length,
            queue
        })
    })


    // Admin serves the next user in the queue
    router.post('/:serviceId/next', adminOnly, async (request, response) => {

        const service = await getService(request.params.serviceId)

        if (!service) {
            return response.status(404).json({
                message: 'Service not found.'
            })
        }

        const result = await queueService.serveNext(
            request.params.serviceId
        )

        return sendResult(response, result)
    })


    // Person 3 (Final): Admin changes a waiting user's priority,
    // which moves them up or down the line
    router.patch('/:serviceId/entries/:userId/priority', adminOnly, async (request, response) => {

        const service = await getService(request.params.serviceId)

        if (!service) {
            return response.status(404).json({
                message: 'Service not found.'
            })
        }

        const priority = toPriorityValue(request.body?.priority)

        if (priority === null) {
            return response.status(400).json({
                message: 'Priority must be Low, Medium, or High.'
            })
        }

        const result = await queueService.setPriority(
            request.params.serviceId,
            request.params.userId,
            priority
        )

        return sendResult(response, result)
    })


    // Person 3 (Final): Admin removes a waiting user from the queue
    router.delete('/:serviceId/entries/:userId', adminOnly, async (request, response) => {

        const service = await getService(request.params.serviceId)

        if (!service) {
            return response.status(404).json({
                message: 'Service not found.'
            })
        }

        const result = await queueService.removeUser(
            request.params.serviceId,
            request.params.userId
        )

        return sendResult(response, result)
    })


    return router
}