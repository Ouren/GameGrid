/**
 * What the task page needs to know about one task and its tracker, whichever tracker it is (GitHub today).
 * Plain data and pure functions only, so server and client code can both use it and tests need no browser.
 * The data side (one merged record per task, pending changes, conflicts) is Task Tracking's; this is the
 * page's view of it.
 */

import type { HeldWhy, HybridField, HybridFieldState } from '@/tasks/sync/screenTypes'

export type FieldKey = 'title' | 'body' | 'status' | 'labels' | 'assignees' | 'milestone' | 'priority' | 'startDate' | 'dueDate' | 'effort' | 'asset' | 'version' | 'project' | 'files'

/** Words for each field, as the page and the confirmation name it. */
export const FIELD_LABEL: Record<FieldKey, string> = {
  title: 'Title',
  body: 'Description',
  status: 'Status',
  labels: 'Labels',
  assignees: 'Assignees',
  milestone: 'Milestone',
  priority: 'Priority',
  startDate: 'Start date',
  dueDate: 'Due date',
  effort: 'Effort',
  asset: 'Asset',
  version: 'Version',
  project: 'Project',
  files: 'Linked files',
}

/**
 * same: equal to the tracker. changed: edited here, not sent yet. conflict: the tracker changed it too.
 * local: GameGrid-only data that never goes to the tracker.
 */
export type FieldState = 'same' | 'changed' | 'conflict' | 'local'

/** One field's state. The texts are already readable ("To do", "12/04/2026"), never raw ids. */
export interface FieldSync {
  state: FieldState
  /** For changed: what the tracker holds now, so the page can say "was: To do". */
  was?: string
  /** For a conflict: both values. */
  mine?: string
  theirs?: string
}

export type SendPhase = 'idle' | 'sending' | 'failed' | 'sent'

export interface SendView {
  /** The tracker's name for this task: "e2e-org/fields" for a linked task, or the repo it would be created in. */
  tracker: string
  /** Whether the task is linked to an issue. An unlinked task is "created" instead of "updated". */
  linked: boolean
  online: boolean
  phase: SendPhase
  /** Fields with changes that would be sent. */
  pending: FieldKey[]
  /** Fields in conflict: held back from a send until chosen. */
  conflicts: FieldKey[]
  /** For a failed send: the reason, in words. */
  error?: string
  /** How many changes the last good send carried, for the short "Sent" word. */
  sentCount?: number
  /** Why a send cannot go now, in words (not signed in, writing stopped...). Offline is only learned on Send. */
  blocked?: string
}

export type SendKind = 'idle' | 'ready' | 'conflict' | 'create' | 'offline' | 'blocked' | 'sending' | 'failed' | 'sent'

export interface SendButtonState {
  kind: SendKind
  /** The button's words. */
  text: string
  /** The count shown in the small badge, if any. */
  badge: string | null
  /** True when pressing it does nothing (it still can be reached by keyboard). */
  inactive: boolean
  /** A line above the button, when there is more to say (held-back conflict, the changed fields). */
  summaryTitle: string | null
  summary: string | null
  /** True when the summary is about a conflict (drawn in red). */
  summaryIsConflict: boolean
  /** What a screen reader hears when the state changes. */
  announce: string
}

// ---- from the tracker's view to the page ------------------------------------------------------------------

/** The page's field for each field the tracker keeps in step. */
export const KEY_OF: Record<HybridField, FieldKey> = { title: 'title', description: 'body', state: 'status', assignees: 'assignees', labels: 'labels', milestone: 'milestone' }

/** The tracker's field for each page field that has one. */
export const HYBRID_OF: Partial<Record<FieldKey, HybridField>> = { title: 'title', body: 'description', status: 'state', assignees: 'assignees', labels: 'labels', milestone: 'milestone' }

/** A value for showing, in words. Text may be GitHub's: it is only ever drawn as React text. */
export function valueText(field: HybridField, v: unknown): string {
  if (field === 'state') return v === 'closed' ? 'Closed' : 'Open'
  if (Array.isArray(v)) return v.length ? v.map(String).join(', ') : 'none'
  if (v === null || v === undefined || v === '') return field === 'milestone' ? 'none' : '(empty)'
  return String(v)
}

/** What each page field says about itself, from the fields that are not in step. */
export function fieldSyncs(fields: readonly HybridFieldState[]): Partial<Record<FieldKey, FieldSync>> {
  const out: Partial<Record<FieldKey, FieldSync>> = {}
  for (const f of fields) {
    const key = KEY_OF[f.field]
    out[key] = f.state === 'conflict' ? { state: 'conflict', mine: valueText(f.field, f.mine), theirs: valueText(f.field, f.theirs) } : { state: 'changed', was: valueText(f.field, f.theirs) }
  }
  return out
}

/** The fields to send and the fields in conflict, as page fields. */
export function pendingAndConflicts(fields: readonly HybridFieldState[]): { pending: FieldKey[]; conflicts: FieldKey[] } {
  return { pending: fields.filter((f) => f.state === 'unsent').map((f) => KEY_OF[f.field]), conflicts: fields.filter((f) => f.state === 'conflict').map((f) => KEY_OF[f.field]) }
}

const HELD_WHY: Record<HeldWhy, string> = {
  conflict: 'GitHub changed it too: choose which value to keep',
  'only-here': 'only in GameGrid: the repository has no such milestone',
  'does-not-round-trip': 'it has formatting GameGrid would lose: edit it on GitHub',
  cut: 'it is too long to send from here: edit it on GitHub',
  'not-read-yet': 'GitHub has not been read in full yet',
}

/** "Not sent: Milestone (only in GameGrid: …)": what a send left out, and why. */
export function heldText(held: readonly { field: HybridField; why: HeldWhy }[]): string | null {
  if (!held.length) return null
  return `Not sent: ${held.map((h) => `${FIELD_LABEL[KEY_OF[h.field]]} (${HELD_WHY[h.why]})`).join('; ')}.`
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const names = (keys: FieldKey[]) => keys.map((k) => FIELD_LABEL[k]).join(', ')

/** The one function that decides what the floating button says and does. */
export function sendButtonState(v: SendView): SendButtonState {
  const n = v.pending.length
  const c = v.conflicts.length
  const base = { summaryTitle: null, summary: null, summaryIsConflict: false } as const

  if (v.phase === 'sending') {
    const text = `Sending ${plural(n, 'change')}…`
    return { ...base, kind: 'sending', text, badge: null, inactive: true, announce: text }
  }
  if (v.phase === 'sent') {
    const k = v.sentCount ?? n
    const text = `✓ Sent ${plural(k, 'change')}`
    return { ...base, kind: 'sent', text, badge: null, inactive: true, announce: `Sent ${plural(k, 'change')} to ${v.tracker}` }
  }
  if (v.phase === 'failed') {
    const text = `Could not send · ${plural(n, 'change')} kept. Try again`
    return { ...base, kind: 'failed', text, badge: null, inactive: false, summaryTitle: v.error ?? 'The change was not sent.', summary: 'Your changes are kept on this computer.', announce: `Could not send. ${plural(n, 'change')} kept.` }
  }
  if (!v.linked) {
    if (!v.online) {
      const text = 'Offline · this task is kept until you create it'
      return { ...base, kind: 'offline', text, badge: null, inactive: true, announce: text }
    }
    const text = 'Create on GitHub…'
    return { ...base, kind: 'create', text, badge: `in ${v.tracker}`, inactive: false, announce: `Create this task on ${v.tracker}. Opens a confirmation first.` }
  }
  if (n === 0 && c === 0) {
    const text = `● Up to date with ${v.tracker}`
    return { ...base, kind: 'idle', text, badge: null, inactive: true, announce: `Up to date with ${v.tracker}` }
  }
  if (!v.online) {
    const text = `Offline · ${plural(n + c, 'change')} kept until you Send`
    return { ...base, kind: 'offline', text, badge: null, inactive: true, announce: `Offline. ${plural(n + c, 'change')} kept until you Send.` }
  }
  if (v.blocked) {
    const text = `Can’t send now · ${plural(n + c, 'change')} kept`
    return { ...base, kind: 'blocked', text, badge: null, inactive: true, summaryTitle: v.blocked, summary: 'Your changes are kept on this computer.', announce: `Can’t send now. ${v.blocked}` }
  }
  const conflict = c > 0 ? { summaryTitle: `${plural(c, 'conflict')} held back: ${names(v.conflicts)}`, summary: n > 0 ? `Sending now sends ${names(v.pending)} only.` : 'Choose which value to keep, then send.', summaryIsConflict: true } : null
  if (n === 0) {
    const text = `Resolve ${plural(c, 'conflict')} first`
    return { kind: 'conflict', text, badge: null, inactive: false, ...(conflict ?? base), announce: text }
  }
  const text = `Send to ${v.tracker}`
  return {
    kind: 'ready',
    text,
    badge: plural(n, 'change'),
    inactive: false,
    ...(conflict ?? { summaryTitle: `Ready to send: ${plural(n, 'change')}`, summary: names(v.pending), summaryIsConflict: false }),
    announce: `${plural(n, 'change')} ready to send to ${v.tracker}${c ? `, ${plural(c, 'conflict')} held back` : ''}`,
  }
}
