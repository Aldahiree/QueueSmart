// Person 2 (Final Project): Smart wait-time prediction from historical queue data.
//
// The A3 estimate was "people ahead x the service's expected duration", which is
// only as good as the number the admin typed in. This module learns how long each
// person actually takes from past served QueueEntry rows and blends that with the
// configured duration.
//
// How "minutes per person" is measured:
//   serveNext() stamps finished_at when a user is called. Within one queue, the time
//   between two consecutive calls is how long the staff member spent on the person
//   before. If the next user joined after the previous call, we count from when they
//   joined instead, so idle time with an empty queue is not counted.
//
// How the blend works:
//   weight = samples / (samples + PRIOR_STRENGTH)
//   minutesPerPerson = weight x observedMedian + (1 - weight) x configuredDuration
// With no history the estimate is exactly the A3 formula. As more people are served
// the estimate leans more on what really happened.

export const HISTORY_LIMIT = 30          // most recent served entries to look at
export const PRIOR_STRENGTH = 5          // how much we trust the configured duration
export const OUTLIER_FACTOR = 4          // gaps over 4x the expected duration are breaks, not service
export const MIN_SAMPLES_FOR_HISTORY = 3 // below this we say the estimate is from settings

function toTime(value) {
    if (value instanceof Date) return value.getTime()
    const time = new Date(value).getTime()
    return Number.isNaN(time) ? null : time
}

// Turn served entries into "minutes spent per person" samples
export function serviceTimeSamples(entries, configuredMinutes) {
    if (!Array.isArray(entries)) return []

    const rows = entries
        .map(entry => ({
            queueId: String(entry.queueId),
            joinedAt: toTime(entry.joinedAt),
            servedAt: toTime(entry.servedAt)
        }))
        .filter(entry => entry.joinedAt !== null && entry.servedAt !== null)
        .sort((a, b) => a.servedAt - b.servedAt)

    const maxMinutes = configuredMinutes * OUTLIER_FACTOR
    const samples = []

    for (let i = 1; i < rows.length; i++) {
        const previous = rows[i - 1]
        const current = rows[i]

        // only compare people served from the same queue session
        if (previous.queueId !== current.queueId) continue

        const start = Math.max(previous.servedAt, current.joinedAt)
        const minutes = (current.servedAt - start) / 60000

        if (minutes > 0 && minutes <= maxMinutes) {
            samples.push(minutes)
        }
    }

    return samples
}

export function median(values) {
    if (values.length === 0) return null
    const sorted = [...values].sort((a, b) => a - b)
    const middle = Math.floor(sorted.length / 2)
    return sorted.length % 2 === 1
        ? sorted[middle]
        : (sorted[middle - 1] + sorted[middle]) / 2
}

function confidenceFor(sampleSize) {
    if (sampleSize >= 10) return 'high'
    if (sampleSize >= MIN_SAMPLES_FOR_HISTORY) return 'medium'
    return 'low'
}

function roundTo(value, places) {
    const factor = 10 ** places
    return Math.round(value * factor) / factor
}

// Main prediction. Returns minutes per person and the total wait for peopleAhead.
export function predictWaitTime({ configuredMinutes, history = [], peopleAhead }) {
    if (!Number.isFinite(configuredMinutes) || configuredMinutes < 1) {
        return { error: 'Expected duration must be a positive number.', status: 400 }
    }
    if (!Number.isInteger(peopleAhead) || peopleAhead < 0) {
        return { error: 'People ahead must be a whole number of 0 or more.', status: 400 }
    }

    const samples = serviceTimeSamples(history, configuredMinutes)
    const observed = median(samples)
    const weight = samples.length / (samples.length + PRIOR_STRENGTH)

    const minutesPerPerson = observed === null
        ? configuredMinutes
        : weight * observed + (1 - weight) * configuredMinutes

    return {
        peopleAhead,
        minutesPerPerson: roundTo(minutesPerPerson, 1),
        estimatedWaitMinutes: Math.round(peopleAhead * minutesPerPerson),
        configuredMinutes,
        observedMinutesPerPerson: observed === null ? null : roundTo(observed, 1),
        sampleSize: samples.length,
        basedOn: samples.length >= MIN_SAMPLES_FOR_HISTORY ? 'history' : 'service setting',
        confidence: confidenceFor(samples.length)
    }
}


// In-memory history, used by unit tests and when the API runs without MySQL
export function createInMemoryWaitHistoryRepository() {
    const served = []

    return {
        async record({ serviceId, queueId, joinedAt, servedAt = new Date().toISOString() }) {
            served.push({
                serviceId: String(serviceId),
                queueId: String(queueId ?? serviceId),
                joinedAt,
                servedAt
            })
        },
        async getServedEntries(serviceId, limit = HISTORY_LIMIT) {
            return served
                .filter(entry => entry.serviceId === String(serviceId))
                .slice(-limit)
                .map(entry => ({ ...entry }))
        }
    }
}


// Wraps the queue service so in-memory mode also builds up history.
// With MySQL this is not needed: served QueueEntry rows already are the history.
export function withWaitHistory(queueService, historyRepository) {
    return {
        ...queueService,
        async serveNext(serviceId) {
            const result = await queueService.serveNext(serviceId)
            if (!result.error && result.user) {
                await historyRepository.record({
                    serviceId,
                    joinedAt: result.user.joinedAt
                })
            }
            return result
        }
    }
}


// Ties the predictor to services and live queues
export function createWaitTimeService({ serviceService, queueService, historyRepository }) {

    async function estimateFor(service, userId) {
        const queue = await queueService.getQueue(service.id)
        const mine = queue.find(entry => String(entry.userId) === String(userId))

        // not in line yet: everyone waiting is ahead of you if you join now
        const peopleAhead = mine ? mine.position - 1 : queue.length
        const history = await historyRepository.getServedEntries(service.id, HISTORY_LIMIT)

        const prediction = predictWaitTime({
            configuredMinutes: Number(service.duration),
            history,
            peopleAhead
        })

        return {
            serviceId: service.id,
            serviceName: service.name,
            isOpen: service.isOpen,
            queueLength: queue.length,
            inQueue: Boolean(mine),
            position: mine ? mine.position : null,
            ...prediction
        }
    }

    async function estimateService(serviceId, userId) {
        const service = await serviceService.getService(serviceId)
        if (!service) {
            return { error: 'Service not found.', status: 404 }
        }
        return { estimate: await estimateFor(service, userId) }
    }

    // every open service, plus the one with the shortest predicted wait
    async function estimateOpenServices(userId) {
        const services = (await serviceService.listServices()).filter(service => service.isOpen)
        const estimates = []
        for (const service of services) {
            estimates.push(await estimateFor(service, userId))
        }

        const shortest = estimates.reduce(
            (best, estimate) => best === null || estimate.estimatedWaitMinutes < best.estimatedWaitMinutes
                ? estimate
                : best,
            null
        )

        return {
            estimates,
            shortestWaitServiceId: shortest ? shortest.serviceId : null
        }
    }

    return { estimateService, estimateOpenServices }
}
