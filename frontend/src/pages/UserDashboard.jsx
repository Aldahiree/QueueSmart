import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getServices } from '../api/services'
import { getStatus } from '../utils/queueStatus'

export default function UserDashboard({ activeQueue, notifications, token }) {
  const [services, setServices] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    getServices(token)
      .then((data) => {
        if (active) setServices(data.services)
      })
      .catch((requestError) => {
        if (active) setError(requestError.message || 'Could not load services.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [token])

  const activeServices = services.filter((s) => s.isOpen)
  const queueService = services.find((s) => String(s.id) === String(activeQueue?.serviceId))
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
              {Math.max(activeQueue.position - 1, 0) * queueService.duration} minutes
            </p>
          </>
        ) : (
          <p>You are not in any queue right now.</p>
        )}
      </div>

      <div className="card">
        <h2>Active Services</h2>
        {loading && <p>Loading services...</p>}
        {error && <p role="alert">{error}</p>}
        {!loading && !error && activeServices.length === 0 && (
          <p>No services are currently open.</p>
        )}
        {activeServices.map((service) => (
          <p key={service.id}>
            <strong>{service.name}</strong>: {service.queueLength} in line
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