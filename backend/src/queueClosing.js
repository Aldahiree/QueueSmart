// Person 3 (Final): connects service management to the queue.
//
// Closing a service removes everyone still waiting in its queue. Without this
// wrapper they would disappear without any explanation, so it reads who is
// waiting just before the service closes and passes that list to the queue
// service, which records their history and notifies them.
// Like queueActivity.js, this WRAPS the service layer instead of changing it.

export function withQueueClosing(serviceService, queueService) {

    async function watchForClose(id, change) {
        const before = await serviceService.getService(id)
        const waiting = before?.isOpen
            ? await queueService.getQueue(before.id)
            : []

        const result = await change()

        const closed = !result.error &&
            before?.isOpen === true &&
            result.service?.isOpen === false

        if (closed && waiting.length > 0) {
            await queueService.queueClosed(before.id, waiting)
        }

        return result
    }

    return {
        ...serviceService,

        setServiceStatus(id, isOpen) {
            return watchForClose(id, () => serviceService.setServiceStatus(id, isOpen))
        },

        updateService(id, input) {
            return watchForClose(id, () => serviceService.updateService(id, input))
        }
    }
}
