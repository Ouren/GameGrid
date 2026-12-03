/** The Recent changes filters (top5 contract §5) as a query for GET /runtime/history. A plain module. */
export const SINCE_CHOICES = ['any', 'today', 'week', 'custom'] as const
export type SinceChoice = (typeof SINCE_CHOICES)[number]

export interface RecentFilters {
  source: string
  type: string
  since: SinceChoice
  /** yyyy-mm-dd, for 'custom'. */
  from: string
}

/** Local midnight of the day holding `ms`. */
const dayStart = (ms: number) => new Date(new Date(ms).setHours(0, 0, 0, 0))

/** The ISO start of the chosen period in this machine's time zone, or null for no limit (also while a custom date is incomplete). */
export function sinceIso(since: SinceChoice, from: string, now: number): string | null {
  if (since === 'today') return dayStart(now).toISOString()
  if (since === 'week') return new Date(now - 7 * 86_400_000).toISOString()
  if (since === 'custom') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(from)
    if (!m || Number(m[1]) < 1970) return null
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    return Number.isFinite(d.getTime()) ? d.toISOString() : null
  }
  return null
}

/** `hideEngine` asks the route to leave out files an engine writes by itself (.import, .uid ...). */
export function recentUrl(f: RecentFilters, now: number, hideEngine = false): string {
  const q = new URLSearchParams({ limit: '50' })
  if (hideEngine) q.set('engine', 'hide')
  if (f.source) q.set('source', f.source)
  if (f.type) q.set('type', f.type)
  const since = sinceIso(f.since, f.from, now)
  if (since) q.set('since', since)
  return `/runtime/history?${q.toString()}`
}
