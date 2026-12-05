/**
 * Task status words. A plain module on purpose (no 'use client'): server pages and client components both
 * read it. A constant exported from a client component is only a reference stub when a server page
 * imports it, which made the /tasks status filter match nothing.
 */
const LABELS: Record<string, string> = {
  backlog: 'Backlog',
  todo: 'To do',
  'in-progress': 'In progress',
  'in-review': 'In review',
  blocked: 'Blocked',
  done: 'Done',
  cancelled: 'Cancelled',
}

/** Human-readable status word (single source of truth across server pages and client views). */
export const statusWord = (s: string): string => LABELS[s] ?? s
