// Person 3 (Final Project): queue endpoints shared by the user and admin pages
const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001'

export const PRIORITY_LEVELS = ['Low', 'Medium', 'High']

async function request(path, { token, body, ...options } = {}) {
  const headers = new Headers(options.headers)
  if (body) {
    headers.set('Content-Type', 'application/json')
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`)
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })
  const result = await response.json()

  if (!response.ok) {
    const error = new Error(result.message || 'The request failed.')
    error.status = response.status
    throw error
  }
  return result
}

// the queue the signed-in user is waiting in, or null
export function getActiveQueue(token) {
  return request('/api/queues/me/active', { token })
}

// the signed-in user's position and status for one service
export function getQueueStatus(token, serviceId) {
  return request(`/api/queues/${serviceId}/status`, { token })
}

// priority is Low, Medium or High; leave it out to use the service's level
export function joinQueue(token, serviceId, priority) {
  return request(`/api/queues/${serviceId}/join`, {
    method: 'POST',
    token,
    body: priority ? { priority } : undefined,
  })
}

export function leaveQueue(token, serviceId) {
  return request(`/api/queues/${serviceId}/leave`, { method: 'POST', token })
}

// admin: everyone waiting for a service, in the order they will be served
export function getQueue(token, serviceId) {
  return request(`/api/queues/${serviceId}`, { token })
}

// admin: move a waiting user up or down by changing their priority
export function setEntryPriority(token, serviceId, userId, priority) {
  return request(`/api/queues/${serviceId}/entries/${userId}/priority`, {
    method: 'PATCH',
    token,
    body: { priority },
  })
}

// admin: take a waiting user out of the queue
export function removeEntry(token, serviceId, userId) {
  return request(`/api/queues/${serviceId}/entries/${userId}`, {
    method: 'DELETE',
    token,
  })
}
