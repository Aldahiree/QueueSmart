import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { describeEstimate, formatWait, getWaitEstimates } from '../api/waitTimes'
import { PRIORITY_LEVELS } from '../api/queues'

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001'

export default function JoinQueue({ activeQueue, onJoin, onLeave, token }) {
  const [services, setServices] = useState([])
  const [selectedId, setSelectedId] = useState('')
  const [error, setError] = useState('')
  const [serviceError, setServiceError] = useState('')
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadingServices, setLoadingServices] = useState(true)
  const [joinedQueue, setJoinedQueue] = useState(null)
  const [queueInfo, setQueueInfo] = useState(null)
  const [refresh, setRefresh] = useState(0)
  const [estimates, setEstimates] = useState({ list: [], shortestId: null })

  //Person 3 (Final): priority the user picked, or '' to use the service's level
  const [priority, setPriority] = useState('')

  const joinedId = activeQueue?.serviceId ?? joinedQueue

  const openServices = services.filter(
    (service) => service.isOpen || String(service.id) === String(joinedId)
  )

  const selected = services.find(
    (service) => String(service.id) === String(joinedId ?? selectedId)
  )

  const joined = services.find(
    (service) => String(service.id) === String(joinedId)
  )

  const position = activeQueue?.position ?? queueInfo?.position

  //each service has a priority level, which is the default for new entries
  const chosenPriority = priority || selected?.priority || 'Medium'

  //Person 2  smart estimate from historical queue data
  const estimateFor = (id) => estimates.list.find(
    (estimate) => String(estimate.serviceId) === String(id)
  )

  const selectedEstimate = selected ? estimateFor(selected.id) : null

  //fall back to the A3 formula if the estimate has not loaded
  const waitTime = selectedEstimate
    ? selectedEstimate.estimatedWaitMinutes
    : selected && position > 0
      ? Math.max(0, position - 1) * selected.duration
      : null

  //suggest the open service with the shortest predicted wait
  const shortest = estimateFor(estimates.shortestId)
  const suggestion = joinedId == null &&
    selectedEstimate &&
    shortest &&
    String(shortest.serviceId) !== String(selectedEstimate.serviceId) &&
    shortest.estimatedWaitMinutes < selectedEstimate.estimatedWaitMinutes
    ? shortest
    : null


  //load smart wait estimates for every open service
  useEffect(() => {
    if (!token) return

    let cancelled = false

    getWaitEstimates(token)
      .then((data) => {
        if (!cancelled) {
          setEstimates({
            list: Array.isArray(data.estimates) ? data.estimates : [],
            shortestId: data.shortestWaitServiceId ?? null
          })
        }
      })
      .catch(() => {
        //keep the A3 fallback if the estimate cannot load
        if (!cancelled) setEstimates({ list: [], shortestId: null })
      })

    return () => {
      cancelled = true
    }
  }, [token, refresh, joinedId])


  //load the actual services from the backend
  useEffect(() => {
    let cancelled = false

    async function loadServices() {
      if (!token) {
        setServices([])
        setServiceError('Please log in to view services.')
        setLoadingServices(false)
        return
      }

      setLoadingServices(true)
      setServiceError('')

      try {
        const response = await fetch(`${API_URL}/api/services`, {
          headers: {
            Authorization: `Bearer ${token}`
          }
        })

        const data = await response.json()

        if (!response.ok) {
          throw new Error(data.message || 'Could not load services.')
        }

        if (!cancelled) {
          const list = Array.isArray(data.services) ? data.services : []

          setServices(list)

          setSelectedId((current) => {
            if (!current) return ''

            const exists = list.some(
              (service) => String(service.id) === String(current)
            )

            return exists ? current : ''
          })
        }

      } catch (error) {
        if (!cancelled) {
          setServices([])
          setServiceError(error.message)
        }

      } finally {
        if (!cancelled) {
          setLoadingServices(false)
        }
      }
    }

    loadServices()

    return () => {
      cancelled = true
    }

  }, [token, refresh])


  //join the selected queue
  async function handleJoin() {
    if (!selectedId) {
      setError('Please select a service before joining.')
      return
    }

    if (joinedId != null) {
      setError('You are already in a queue. Leave it before joining another.')
      return
    }

    if (!token) {
      setError('Please log in before joining a queue.')
      return
    }

    if (!selected?.isOpen) {
      setError('This service is currently closed.')
      return
    }

    setError('')
    setMessage('')
    setLoading(true)

    try {
      const response = await fetch(`${API_URL}/api/queues/${selectedId}/join`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ priority: chosenPriority })
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.message || 'Could not join the queue.')
      }

      setJoinedQueue(Number(selectedId))

      setQueueInfo({
        position: data.position,
        queueLength: data.queueLength
      })

      onJoin?.(Number(selectedId), data.position, selected.name)

      setMessage(`You joined the ${selected.name} queue.`)

    } catch (error) {
      setError(error.message)

    } finally {
      setLoading(false)
    }
  }


  //leave the current queue
  async function handleLeave() {
    if (!token || joinedId == null) {
      setError('Please log in to leave the queue.')
      return
    }

    setError('')
    setMessage('')
    setLoading(true)

    try {
      const response = await fetch(`${API_URL}/api/queues/${joinedId}/leave`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`
        }
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.message || 'Could not leave the queue.')
      }

      setMessage(`You left the ${joined?.name ?? 'selected'} queue.`)

      setJoinedQueue(null)
      setQueueInfo(null)
      setSelectedId('')
      setPriority('')

      onLeave?.()

    } catch (error) {
      setError(error.message)

    } finally {
      setLoading(false)
    }
  }


  //refresh the service list
  function refreshServices() {
    setError('')
    setMessage('')
    setRefresh((value) => value + 1)
  }


  return (
    <div className="page-container">
      <h1>Join a Queue</h1>

      {message && <div className="card">{message}</div>}

      <div className="card">
        <label htmlFor="service">Select a service</label>

        <select
          id="service"
          value={joinedId ?? selectedId}
          onChange={(e) => {
            setSelectedId(e.target.value)
            setPriority('')
            setError('')
          }}
          disabled={joinedId != null || loading || loadingServices}
        >
          <option value="">Choose a service</option>

          {openServices.map((service) => {
            const estimate = estimateFor(service.id)
            return (
              <option key={service.id} value={service.id}>
                {service.name}
                {estimate ? ` (${formatWait(estimate.estimatedWaitMinutes)})` : ''}
                {String(service.id) === String(estimates.shortestId) && openServices.length > 1
                  ? ' - shortest wait'
                  : ''}
              </option>
            )
          })}
        </select>

        {loadingServices && (
          <p>Loading services...</p>
        )}

        {serviceError && (
          <p style={{ color: '#c0392b' }}>{serviceError}</p>
        )}

        {!loadingServices && !serviceError && openServices.length === 0 && (
          <p>No services are currently open.</p>
        )}

        <button
          type="button"
          onClick={refreshServices}
          disabled={loadingServices || loading}
        >
          Refresh Services
        </button>

        {error && (
          <p style={{ color: '#c0392b' }}>{error}</p>
        )}

        {selected && (
          <div>
            <p>{selected.description}</p>

            <p>
              <strong>Service Status:</strong>{' '}
              {selected.isOpen ? 'Open' : 'Closed'}
            </p>

            <p>
              <strong>People in line:</strong>{' '}
              {selectedEstimate
                ? selectedEstimate.queueLength
                : queueInfo ? queueInfo.queueLength : 'Available after joining'}
            </p>

            <p>
              <strong>
                {joinedId != null ? 'Estimated wait:' : 'Estimated wait if you join now:'}
              </strong>{' '}
              {waitTime !== null ? formatWait(waitTime) : 'Available after joining'}
            </p>

            {selectedEstimate && (
              <p className="wait-estimate-note">
                {describeEstimate(selectedEstimate)}
              </p>
            )}

            {suggestion && (
              <div className="wait-suggestion" role="status">
                <p>
                  <strong>Tip:</strong> If {suggestion.serviceName} also works for
                  you, its predicted wait is shorter
                  ({formatWait(suggestion.estimatedWaitMinutes)}).
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(String(suggestion.serviceId))
                    setPriority('')
                  }}
                >
                  Switch to {suggestion.serviceName}
                </button>
              </div>
            )}

            {joinedId == null && (
              <>
                <label htmlFor="priority">Priority</label>

                <select
                  id="priority"
                  value={chosenPriority}
                  onChange={(e) => setPriority(e.target.value)}
                  disabled={loading}
                >
                  {PRIORITY_LEVELS.map((level) => (
                    <option key={level} value={level}>
                      {level}
                      {level === selected.priority ? ' (default for this service)' : ''}
                    </option>
                  ))}
                </select>

                <p className="wait-estimate-note">
                  Higher priority visits are served first, then earlier
                  arrivals. Staff can change your priority while you wait.
                </p>
              </>
            )}
          </div>
        )}

        {joinedId != null ? (
          <>
            <p>
              You are in this queue.{' '}
              <Link to="/queue-status">Track your position</Link>
            </p>

            <button onClick={handleLeave} disabled={loading}>
              {loading ? 'Leaving...' : 'Leave Queue'}
            </button>
          </>
        ) : (
          <button
            onClick={handleJoin}
            disabled={loading || loadingServices || !selected?.isOpen}
          >
            {loading ? 'Joining...' : 'Join Queue'}
          </button>
        )}
      </div>
    </div>
  )
}