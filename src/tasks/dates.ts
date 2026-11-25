/**
 * Calendar days as 'YYYY-MM-DD' text (contract decision 4). A due date is a day, not an instant, so
 * it never shifts across time zones. "Today" is the machine's local calendar day. Pure.
 */
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/

/** True for a real calendar day in 'YYYY-MM-DD' form (no 2026-02-30, no times, no padding errors). */
export function isYmd(v: unknown): v is string {
  if (typeof v !== 'string') return false
  const m = YMD.exec(v)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (mo < 1 || mo > 12 || d < 1) return false
  // An impossible day rolls over into the next month; a real day survives the round trip.
  return ymdOf(utcDay(y, mo - 1, d)) === v
}

/** A UTC date for a calendar day. setUTCFullYear, because Date.UTC reads years 0-99 as 1900-1999. */
function utcDay(y: number, monthIndex: number, d: number): Date {
  const t = new Date(0)
  t.setUTCFullYear(y, monthIndex, d)
  return t
}

function ymdOf(t: Date): string {
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/** The local calendar day of `now`. */
export function localYmd(now: Date): string {
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** `ymd` plus `days` calendar days (no clock involved, so no DST surprises). */
export function addDays(ymd: string, days: number): string {
  const m = YMD.exec(ymd)
  if (!m) throw new Error('not a YYYY-MM-DD day')
  return ymdOf(utcDay(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days))
}
