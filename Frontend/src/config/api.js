export const apiBaseUrl = (
  import.meta.env.VITE_API_BASE_URL || '/api/v1'
).replace(/\/$/, '')

// Uploaded Agent activity and device heartbeats use the same refresh cadence.
export const dataRefreshMs = 15000
