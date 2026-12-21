/** Display formatting shared by server pages and client components (a plain module: no 'use client'). */
export function formatSize(n: number, mode: 'iec' | 'si' = 'iec'): string {
  const base = mode === 'si' ? 1000 : 1024
  const units = mode === 'si' ? ['B', 'kB', 'MB', 'GB', 'TB'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let v = n
  let i = 0
  while (v >= base && i < units.length - 1) {
    v /= base
    i++
  }
  return `${i === 0 ? v : v.toFixed(1)} ${units[i]}`
}

const STEPS: [limit: number, size: number, unit: Intl.RelativeTimeFormatUnit][] = [
  [60, 1, 'second'],
  [3600, 60, 'minute'],
  [86_400, 3600, 'hour'],
  [30 * 86_400, 86_400, 'day'],
  [365 * 86_400, 30 * 86_400, 'month'],
  [Infinity, 365 * 86_400, 'year'],
]

/** "3 minutes ago". `now` is passed in so the text is testable. */
export function relativeTime(atMs: number, now: number): string {
  const seconds = Math.round((atMs - now) / 1000)
  const [, size, unit] = STEPS.find(([limit]) => Math.abs(seconds) < limit)!
  return new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(Math.trunc(seconds / size), unit)
}
