// Person 2 (Final Project): smart wait-time estimates from the backend
const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001'

async function request(path, token) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${token}` }
  })
  const result = await response.json()
  if (!response.ok) {
    throw new Error(result.message || 'Could not load wait estimates.')
  }
  return result
}

// every open service with its predicted wait and the shortest one
export function getWaitEstimates(token) {
  return request('/api/services/wait-estimates', token)
}

// one service, works before and after joining
export function getWaitEstimate(token, serviceId) {
  return request(`/api/services/${serviceId}/wait-estimate`, token)
}

// short text for how the estimate was made
export function describeEstimate(estimate) {
  if (!estimate) return ''
  if (estimate.basedOn === 'history') {
    return `Based on ${estimate.sampleSize} recent visits (about ${estimate.minutesPerPerson} min per person, ${estimate.confidence} confidence).`
  }
  return `Based on the expected service time of ${estimate.configuredMinutes} min per person. This gets more accurate as people are served.`
}

export function formatWait(minutes) {
  if (minutes == null) return '...'
  if (minutes === 0) return 'No wait'
  return `About ${minutes} min`
}
