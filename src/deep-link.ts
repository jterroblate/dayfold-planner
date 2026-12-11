export function readWidgetLink(search: string): {
  page: 'today' | 'deadlines'
  day?: string
} | null {
  const params = new URLSearchParams(search)
  const page = params.get('view')
  if (page !== 'today' && page !== 'deadlines') return null
  const day = params.get('date') || ''
  const instant = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(day + 'T12:00:00Z') : NaN
  return {
    page,
    ...(Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === day
      ? { day } : {}),
  }
}
