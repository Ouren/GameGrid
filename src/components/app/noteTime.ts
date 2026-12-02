/** "just now", "5 minutes ago", "yesterday", or the date: a comment's age in words, for people who skim a thread. */
export function noteAge(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return iso
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.round(h / 24)
  if (d === 1) return 'yesterday'
  if (d < 7) return `${d} days ago`
  return new Date(t).toLocaleDateString()
}

/** Edited means changed after it was posted, not saved a moment later by the same write. */
export function wasEdited(createdAt: string, updatedAt: string): boolean {
  const a = Date.parse(createdAt)
  const b = Date.parse(updatedAt)
  return Number.isFinite(a) && Number.isFinite(b) && b - a > 5000
}
