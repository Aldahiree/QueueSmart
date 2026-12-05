import { Router } from 'express'

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }

  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function buildReport({ historyService, serviceService, fromDate, toDate, serviceId }) {
  const services = serviceService.listServices()
  const serviceById = new Map(services.map((service) => [String(service.id), service]))
  const entries = historyService.listAll()
    .filter((entry) => !fromDate || entry.date >= fromDate)
    .filter((entry) => !toDate || entry.date <= toDate)
    .filter((entry) => !serviceId || entry.serviceId === serviceId)
    .map((entry) => {
      const service = serviceById.get(entry.serviceId)
      return {
        id: entry.id,
        customerName: entry.customerName,
        date: entry.date,
        createdAt: entry.createdAt,
        serviceId: entry.serviceId,
        serviceName: entry.serviceName,
        serviceDescription: service?.description ?? '',
        serviceDuration: service?.duration ?? null,
        outcome: entry.outcome,
        waitMinutes: entry.waitMinutes,
      }
    })

  const servedEntries = entries.filter((entry) => entry.outcome === 'Served')
  const measuredWaits = servedEntries
    .map((entry) => entry.waitMinutes)
    .filter(Number.isFinite)

  return {
    entries,
    services,
    totals: {
      totalUsersServed: servedEntries.length,
      averageWaitMinutes: measuredWaits.length
        ? Math.round((measuredWaits.reduce((sum, value) => sum + value, 0) / measuredWaits.length) * 10) / 10
        : null,
      participationCount: entries.length,
    },
  }
}

export function createReportRoutes({ historyService, serviceService }) {
  const router = Router()

  router.get('/', (request, response) => {
    if (request.user.role !== 'Administrator') {
      return response.status(403).json({ message: 'Only administrators can do this.' })
    }

    const { fromDate, toDate, serviceId } = request.query
    if ([fromDate, toDate, serviceId].some((value) => value !== undefined && typeof value !== 'string')) {
      return response.status(400).json({ message: 'Each report filter must be provided once.' })
    }
    if ((fromDate && !isValidDate(fromDate)) || (toDate && !isValidDate(toDate))) {
      return response.status(400).json({ message: 'Dates must be valid YYYY-MM-DD values.' })
    }
    if (fromDate && toDate && fromDate > toDate) {
      return response.status(400).json({ message: '"From" date cannot be after the "To" date.' })
    }
    const selectedService = serviceId ? serviceService.getService(serviceId) : null
    if (serviceId && !selectedService) {
      return response.status(400).json({ message: 'Select a valid service.' })
    }

    return response.json(buildReport({
      historyService,
      serviceService,
      fromDate,
      toDate,
      serviceId: selectedService ? String(selectedService.id) : undefined,
    }))
  })

  return router
}
