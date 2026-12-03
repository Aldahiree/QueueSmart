import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { services } from '../data/mockData'
import { getStatus } from '../utils/queueStatus'
import { formatWait, getWaitEstimates } from '../api/waitTimes'

export default function UserDashboard({ activeQueue, notifications, token }) {
  //Person 2 live services with smart wait estimates from the backend
  const [estimates, setEstimates] = useState(null)
  const [shortestId, setShortestId] = useState(null)

  useEffect(() => {
    if (!token) return

    let cancelled = false

    getWaitEstimates(token)
      .then((data) => {
        if (!cancelled) {
          setEstimates(data.estimates ?? [])
          setShortestId(data.shortestWaitServiceId ?? null)
        }
      })
      .catch(() => {
        if (!cancelled) setEstimates(null)
      })

    return () => {
      cancelled = true
    }
  }, [token, activeQueue?.serviceId, activeQueue?.position])

  //use the mock data only if the backend could not be reached
  const activeServices = estimates
    ? estimates.map((estimate) => ({
        id: estimate.serviceId,
        name: estimate.serviceName,
        queueLength: estimate.queueLength,
        waitMinutes: estimate.estimatedWaitMinutes
      }))
    : services.filter((s) => s.isOpen)

  const activeEstimate = estimates?.find(
    (estimate) => String(estimate.serviceId) === String(activeQueue?.serviceId)
  )
  const mockQueueService = services.find((s) => s.id === activeQueue?.serviceId)
  const queueService = activeQueue
    ? activeEstimate
      ? { name: activeEstimate.serviceName, duration: activeEstimate.minutesPerPerson }
      : mockQueueService
    : null
  const activeWait = activeEstimate
    ? activeEstimate.estimatedWaitMinutes
    : queueService
      ? Math.round(Math.max(activeQueue.position - 1, 0) * queueService.duration)
      : null
  const unread = notifications.filter((n) => !n.read)

  return (
    <div className="page-container">
      <h1>User Dashboard</h1>

      <div className="card">
        <h2>Current Queue Status</h2>
        {queueService ? (
          <>
            <p><strong>Service:</strong> {queueService.name}</p>
            <p><strong>Position:</strong> {activeQueue.position}</p>
            <p><strong>Status:</strong> {getStatus(activeQueue.position)}</p>
            <p>
              <strong>Estimated wait:</strong>{' '}
              {formatWait(activeWait)}
            </p>
          </>
        ) : (
          <p>You are not in any queue right now.</p>
        )}
      </div>

      <div className="card">
        <h2>Active Services</h2>
        {activeServices.map((s) => (
          <p key={s.id}>
            <strong>{s.name}</strong>: {s.queueLength} in line
            {s.waitMinutes !== undefined && `, estimated wait: ${formatWait(s.waitMinutes)}`}
            {String(s.id) === String(shortestId) && activeServices.length > 1 && ' (shortest)'}
          </p>
        ))}
        <Link to="/join-queue">
          <button>Join a Queue</button>
        </Link>
      </div>

      <div className="card">
        <h2>Notifications</h2>
        <p>You have {unread.length} unread notification(s).</p>
        {notifications.map((n) => (
          <p key={n.id}>{n.read ? n.message : <strong>{n.message}</strong>}</p>
        ))}
      </div>
    </div>
  )
}