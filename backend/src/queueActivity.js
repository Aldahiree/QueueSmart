// Person 4 - connects queue events to notifications and history.
//
// This WRAPS an existing queue service instead of changing it, so Person 3's
// queueService.js stays untouched. join / leave / serveNext are intercepted to
// record history and raise notifications; every other method passes straight through.
// The stores are awaited because the running API writes them to the Notification table.

const NEAR_FRONT_POSITION = 2 // "close to being served" means position 1 or 2

export function withQueueActivity(queueService, { notificationService, historyService, getService }) {
  // per service: userId -> best (lowest) position we've already notified them about,
  // so each user hears "almost up" (pos 2) and "you're next" (pos 1) at most once each.
  const notifiedByService = new Map()

  async function serviceName(serviceId) {
    const service = await getService?.(serviceId)
    return service?.name ?? 'the service'
  }

  function notifiedMap(serviceId) {
    const key = String(serviceId)
    if (!notifiedByService.has(key)) {
      notifiedByService.set(key, new Map())
    }
    return notifiedByService.get(key)
  }

  // after any change to a queue, notify users who just got closer to the front
  async function notifyNearFront(serviceId) {
    const queue = await queueService.getQueue(serviceId)
    const notified = notifiedMap(serviceId)
    const stillWaiting = new Set(queue.map((entry) => entry.userId))

    // forget people who left or were served so they start fresh if they ever return
    for (const userId of notified.keys()) {
      if (!stillWaiting.has(userId)) {
        notified.delete(userId)
      }
    }

    const name = await serviceName(serviceId)
    for (const entry of queue) {
      if (entry.position > NEAR_FRONT_POSITION) {
        // Person 3 (Final): a priority change can push someone back down the line,
        // so forget them here and they are told again when they get close again
        notified.delete(entry.userId)
        continue
      }

      // skip if we already told them about this position or a closer one
      const best = notified.get(entry.userId)
      if (best !== undefined && best <= entry.position) {
        continue
      }

      notified.set(entry.userId, entry.position)
      const message = entry.position === 1
        ? `You're next in line for ${name}.`
        : `You're almost up for ${name} - ${entry.position - 1} ahead of you.`
      await notificationService.add(entry.userId, message)
    }
  }

  return {
    ...queueService,

    async joinQueue(serviceId, userId, isOpen, priority, name = '') {
      const result = await queueService.joinQueue(serviceId, userId, isOpen, priority, name)

      if (!result.error) {
        const service = await serviceName(serviceId)
        await historyService.record({
          userId,
          serviceId,
          serviceName: service,
          customerName: name,
          outcome: 'Joined',
        })
        await notificationService.add(userId, `You joined the ${service} queue.`)
        await notifyNearFront(serviceId)
      }

      return result
    },

    async leaveQueue(serviceId, userId, customerName) {
      const service = await serviceName(serviceId) // capture before the entry is gone
      const queue = await queueService.getQueue(serviceId)
      const entry = queue.find((item) => String(item.userId) === String(userId))
      const result = await queueService.leaveQueue(serviceId, userId)

      if (!result.error) {
        await historyService.record({
          userId,
          serviceId,
          serviceName: service,
          customerName: customerName || entry?.name,
          outcome: 'Left queue',
        })
        await notificationService.add(userId, `You left the ${service} queue.`)
        await notifyNearFront(serviceId) // people behind them may now be close
      }

      return result
    },

    async serveNext(serviceId) {
      const service = await serviceName(serviceId)
      const result = await queueService.serveNext(serviceId)

      if (!result.error && result.user) {
        const servedUserId = result.user.userId
        const joinedAt = Date.parse(result.user.joinedAt)
        const waitMinutes = Number.isFinite(joinedAt)
          ? Math.max(0, (Date.now() - joinedAt) / 60000)
          : null
        await historyService.record({
          userId: servedUserId,
          serviceId,
          serviceName: service,
          customerName: result.user.name,
          outcome: 'Served',
          waitMinutes,
        })
        await notificationService.add(servedUserId, `It's your turn at ${service} - you're being served now.`)
        await notifyNearFront(serviceId) // the next person is now at the front
      }

      return result
    },

    // Person 3 (Final): an admin changed someone's priority, which can move
    // them and the people around them up or down the line.
    async setPriority(serviceId, userId, priority) {
      const result = await queueService.setPriority(serviceId, userId, priority)

      if (!result.error && result.user) {
        const service = await serviceName(serviceId)
        await notificationService.add(
          userId,
          `Your priority in the ${service} queue is now ${result.user.priorityLevel}. You are number ${result.user.position} in line.`,
        )
        await notifyNearFront(serviceId)
      }

      return result
    },

    // Person 3 (Final): an admin removed someone who was waiting.
    async removeUser(serviceId, userId) {
      const service = await serviceName(serviceId)
      const result = await queueService.removeUser(serviceId, userId)

      if (!result.error) {
        await historyService.record({
          userId,
          serviceId,
          serviceName: service,
          customerName: result.user?.name,
          outcome: 'Left queue',
        })
        await notificationService.add(userId, `An administrator removed you from the ${service} queue.`)
        await notifyNearFront(serviceId) // people behind them may now be close
      }

      return result
    },

    // Person 3 (Final): the service was closed while people were still waiting.
    // `waiting` is the list of entries from just before it closed.
    async queueClosed(serviceId, waiting) {
      const service = await serviceName(serviceId)

      for (const entry of waiting) {
        // MySQL already marked them as left when the queue closed; the
        // in-memory queue still holds them, so take them out here.
        await queueService.removeUser(serviceId, entry.userId)
        await historyService.record({
          userId: entry.userId,
          serviceId,
          serviceName: service,
          customerName: entry.name,
          outcome: 'Left queue',
        })
        await notificationService.add(entry.userId, `The ${service} queue was closed, so you were removed from it.`)
      }

      notifiedByService.delete(String(serviceId))
    },
  }
}
