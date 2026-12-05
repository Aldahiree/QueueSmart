const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001'

export async function getReport(token, filters = {}) {
  const query = new URLSearchParams()
  Object.entries(filters).forEach(([key, value]) => {
    if (value) {
      query.set(key, value)
    }
  })

  const suffix = query.size ? `?${query.toString()}` : ''
  const response = await fetch(`${API_BASE_URL}/api/reports${suffix}`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  })
  const result = await response.json()

  if (!response.ok) {
    throw new Error(result.message || 'Could not load the report.')
  }

  return result
}
