import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getStatus } from '../utils/queueStatus'
import { formatWait, getWaitEstimates } from '../api/waitTimes'

//Person 3 (Final): how often the service list reloads, so services an
//administrator creates, opens, or closes show up without a page refresh
const REFRESH_INTERVAL_MS = 5000

export default function UserDashboard({ activeQueue, notifications, token }) {
  //Person 2 live services with smart wait estimates from the backend
  const [estimates, setEstimates] = useState(null)
  const [shortestId, setShortestId] = useState(null)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)

  //every service shown here comes from the backend, never from mock data
  useEffect(() => {
    if (!token) return

    let cancelled = false

    getWaitEstimates(token)
      .then((data) => {
        if (!cancelled) {
          setEstimates(data.estimates ?? [])
          setShortestId(data.shortestWaitServiceId ?? null)
          setError('')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('Could not load services from the server. Trying again...')
        }
      })

    return () => {
      cancelled = true
    }
  }, [token, refresh, activeQueue?.serviceId, activeQueue?.position])

  useEffect(() => {
    const timer = setInterval(
      () => setRefresh((value) => value + 1),
      REFRESH_INTERVAL_MS
    )

    return () => {
      clearInterval(timer)
    }
  }, [])

  const activeServices = estimates ?? []

  const activeEstimate = activeServices.find(
    (estimate) => String(estimate.serviceId) === String(activeQueue?.serviceId)
  )
  const queueName = activeQueue
    ? activeQueue.serviceName ?? activeEstimate?.serviceName ?? 'your service'
    : null
  const activeWait = activeEstimate?.inQueue
    ? activeEstimate.estimatedWaitMinutes
    : null
  const unread = notifications.filter((n) => !n.read)

  return (
    <div className="page-container">
      <h1>User Dashboard</h1>

      <div className="card">
        <h2>Current Queue Status</h2>
        {!activeQueue ? (
          <p>You are not in any queue right now.</p>
        ) : activeQueue.position > 0 ? (
          <>
            <p><strong>Service:</strong> {queueName}</p>
            <p><strong>Position:</strong> {activeQueue.position}</p>
            <p><strong>Status:</strong> {getStatus(activeQueue.position)}</p>
            <p>
              <strong>Estimated wait:</strong>{' '}
              {formatWait(activeWait)}
            </p>
            <p>
              <Link to="/queue-status">Track your position</Link>
            </p>
          </>
        ) : (
          <p>
            <strong>It's your turn</strong> at {queueName}.
          </p>
        )}
      </div>

      <div className="card">
        <h2>Active Services</h2>

        {error && (
          <p style={{ color: '#c0392b' }} role="alert">{error}</p>
        )}

        {estimates === null && !error && <p>Loading services...</p>}

        {estimates !== null && activeServices.length === 0 && (
          <p>No services are open right now.</p>
        )}

        {activeServices.map((s) => (
          <p key={s.serviceId}>
            <strong>{s.serviceName}</strong>: {s.queueLength} in line
            {`, estimated wait: ${formatWait(s.estimatedWaitMinutes)}`}
            {String(s.serviceId) === String(shortestId) && activeServices.length > 1 && ' (shortest)'}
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
