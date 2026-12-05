import { Router } from 'express'

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }

  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function toReportEntry(entry, servicesById) {
  const service = servicesById.get(String(entry.serviceId))
  const createdAt = entry.createdAt instanceof Date
    ? entry.createdAt.toISOString()
    : entry.createdAt
  const date = entry.date ?? createdAt.slice(0, 10)

  return {
    id: entry.id,
    customerName: entry.customerName || 'Unknown customer',
    date,
    createdAt,
    serviceId: entry.serviceId === null ? null : String(entry.serviceId),
    serviceName: entry.serviceName || service?.name || 'Unknown service',
    serviceDescription: entry.serviceDescription ?? service?.description ?? '',
    serviceDuration: entry.serviceDuration ?? service?.duration ?? null,
    outcome: entry.outcome,
    waitMinutes: Number.isFinite(entry.waitMinutes) ? entry.waitMinutes : null,
  }
}

export async function buildReport({
  historyService,
  serviceService,
  queueEntryRepository,
  fromDate,
  toDate,
  serviceId,
}) {
  const services = await serviceService.listServices()
  const servicesById = new Map(services.map((service) => [String(service.id), service]))
  const rawEntries = queueEntryRepository?.listParticipationHistory
    ? await queueEntryRepository.listParticipationHistory({
      fromDate,
      toDate,
      serviceId,
    })
    : await historyService.listAll()

  const entries = rawEntries
    .map((entry) => toReportEntry(entry, servicesById))
    .filter((entry) => !fromDate || entry.date >= fromDate)
    .filter((entry) => !toDate || entry.date <= toDate)
    .filter((entry) => !serviceId || entry.serviceId === String(serviceId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  const servedEntries = entries.filter((entry) => entry.outcome === 'Served')
  const measuredWaits = servedEntries
    .map((entry) => entry.waitMinutes)
    .filter((value) => Number.isFinite(value))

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

export function createReportRoutes({ historyService, serviceService, queueEntryRepository }) {
  const router = Router()

  router.get('/', async (request, response) => {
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

    const selectedService = serviceId
      ? await serviceService.getService(serviceId)
      : null
    if (serviceId && !selectedService) {
      return response.status(400).json({ message: 'Select a valid service.' })
    }

    const report = await buildReport({
      historyService,
      serviceService,
      queueEntryRepository,
      fromDate,
      toDate,
      serviceId: selectedService ? String(selectedService.id) : undefined,
    })

    return response.json(report)
  })

  return router
}
