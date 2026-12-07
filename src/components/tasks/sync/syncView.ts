/**
 * What the task page needs to know about one task and its tracker, whichever tracker it is (GitHub today).
 * Plain data and pure functions only, so server and client code can both use it and tests need no browser.
 * The data side (one merged record per task, pending changes, conflicts) is Task Tracking's, served as
 * TaskSyncView (src/tasks/sync/screenTypes.ts); this is the page's reading of it.
 */
import type { TrackerKind } from '@/tasks/providers/tracker'
import type { HeldWhy, HybridField, HybridFieldView } from '@/tasks/sync/screenTypes'

/** The fields kept in step with the tracker, and the ones that never leave GameGrid. */
export type FieldKey = HybridField | 'project' | 'files'

/** Words for each field, as the page and the confirmation name it. */
export const FIELD_LABEL: Record<FieldKey, string> = {
  title: 'Title',
  description: 'Description',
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
  artReview: 'Art Review',
  project: 'Project',
  files: 'Linked files',
}

/**
 * same: equal to the tracker. changed: edited here, not sent yet. conflict: the tracker changed it too.
 * local: stays in GameGrid (GameGrid-only data, or a field the tracker has no place for), with `note` saying why.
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
  /** For local: why this field is not sent, when it matters. */
  note?: HeldWhy
  /** For the note 'wrong-type': the tracker's field, the type it is and the type GameGrid needs. */
  fieldType?: HybridFieldView['fieldType']
  /** On status: the task's own label named blocked stays in GameGrid, whatever state the status is in. */
  labelStays?: true
}

export type SendPhase = 'idle' | 'sending' | 'failed' | 'sent'

export interface SendView {
  /** The tracker's container name for this task: "org/repo" for a linked task, or the target container for a create. */
  tracker: string
  /** Tracker provider id (defaults to 'github'). */
  trackerKind?: TrackerKind
  /** Human-readable tracker name (defaults to 'GitHub'). */
  trackerName?: string
  /** Singular item noun (defaults to 'issue'). */
  itemNoun?: string
  /** Whether the task is linked to a remote item. An unlinked task is "created" instead of "updated". */
  linked: boolean
  online: boolean
  phase: SendPhase
  /** Fields with changes that would be sent (for a create: everything the new issue will carry). */
  pending: FieldKey[]
  /** Fields in conflict: held back from a send until chosen. */
  conflicts: FieldKey[]
  /** For a failed send: the reason, in words. */
  error?: string
  /** How many changes the last good send carried, for the short "Sent" word. */
  sentCount?: number
  /** Why a send cannot go now, in words (not signed in, writing stopped...). Offline is only learned on Send. */
  blocked?: string
  /** Changed here but held back (it stays in GameGrid): not counted, said apart from "up to date". */
  held?: FieldKey[]
  /** Offline as a Send learned it, not as the computer reports it: the button can be pressed to try again. */
  retryable?: boolean
  /** Number of comments ready to send on the next Send (capped at 10 per Send). */
  pendingComments?: number
  /** Number of comments in conflict on a linked task. */
  commentConflicts?: number
  /** Number of comments held back in GameGrid. */
  heldComments?: number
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

const STATUS_WORDS: Record<string, string> = { backlog: 'Backlog', todo: 'To do', 'in-progress': 'In progress', 'in-review': 'In review', blocked: 'Blocked', done: 'Done', cancelled: 'Cancelled', open: 'Open' }
const PRIORITY_WORDS: Record<string, string> = { none: 'No priority', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' }

const nameOf = (x: unknown): string => {
  if (typeof x === 'string') return x
  if (x && typeof x === 'object') {
    const o = x as { name?: unknown; title?: unknown; login?: unknown }
    if (typeof o.name === 'string') return o.name
    if (typeof o.title === 'string') return o.title
    if (typeof o.login === 'string') return o.login
  }
  return String(x)
}

/** A value for showing, in words. Text may be GitHub's: it is only ever drawn as React text. */
export function valueText(field: HybridField, v: unknown): string {
  if (Array.isArray(v)) {
    if (!v.length) return 'none'
    // A profile with no GitHub match stays local: say so.
    return v.map((x) => (field === 'assignees' && x && typeof x === 'object' && (x as { login?: unknown }).login === null ? `${nameOf(x)} (no GitHub match)` : nameOf(x))).join(', ')
  }
  if (v === null || v === undefined || v === '') return field === 'description' || field === 'title' ? '(empty)' : 'none'
  if (field === 'status') return STATUS_WORDS[String(v)] ?? String(v)
  if (field === 'priority') return PRIORITY_WORDS[String(v)] ?? String(v)
  if (typeof v === 'object') return nameOf(v)
  return String(v)
}

const HELD_WHY: Record<HeldWhy, string> = {
  conflict: 'GitHub changed it too: choose which value to keep',
  'only-here': 'only in GameGrid: the repository has no such milestone',
  'no-status': 'GitHub’s issue status isn’t available here, or GitHub didn’t take it',
  'no-field': 'GitHub has no field of this name yet',
  'fields-not-read': 'GameGrid could not read your GitHub fields',
  'wrong-type': 'GitHub’s field has a type GameGrid can’t use',
  'not-read': 'its values on GitHub have not been read yet',
  'no-option': 'GitHub’s field has no option for this value',
  'not-yet': 'GameGrid will send this once Issue Fields are switched on',
  'does-not-round-trip': 'it has formatting GameGrid would lose: edit it on GitHub',
  cut: 'it is too long, not read in full, or has line breaks or hidden characters',
  'not-read-yet': 'GitHub has not been read in full yet',
}

const TYPE_WORDS: Record<string, string> = { text: 'a text field', date: 'a date', single_select: 'a single select', multi_select: 'a multi-select', number: 'a number' }

/** What the line under a field says about a field that stays in GameGrid. */
export function localNoteText(label: string, note: HeldWhy | undefined, fieldType?: FieldSync['fieldType']): string {
  if (!note) return 'Stays in GameGrid.'
  if (note === 'no-status') return 'Stays in GameGrid: GitHub’s issue status isn’t available here. Open and closed still sync.'
  if (note === 'no-field') return `Stays in GameGrid: GitHub has no “${label}” field yet.`
  if (note === 'fields-not-read') return 'Stays in GameGrid: GameGrid couldn’t read your GitHub fields. See Settings > Connections > GitHub.'
  if (note === 'wrong-type') return fieldType ? `Stays in GameGrid: GitHub’s ${fieldType.name} field is ${TYPE_WORDS[fieldType.is] ?? 'of another type'}; GameGrid needs ${TYPE_WORDS[fieldType.needs] ?? 'another type'}.` : `Stays in GameGrid: ${HELD_WHY[note]}.`
  if (note === 'no-option') return `Stays in GameGrid: GitHub’s “${label}” field has no option for this value.`
  if (note === 'only-here') return 'Only in GameGrid: the repository has no such milestone.'
  if (note === 'not-read') return 'Not sent yet: GitHub’s values for this field have not been read.'
  if (note === 'not-yet') return 'Not sent yet: GameGrid will send this once Issue Fields are switched on.'
  if (note === 'cut') {
    return label === 'Description'
      ? 'Not sent: this description is too long or was not read in full — edit it on GitHub.'
      : 'Not sent: this value is over 256 characters, has line breaks, or has hidden characters.'
  }
  return `Not sent: ${HELD_WHY[note]}.`
}

/** The line under Status when a label named blocked is on the task: GitHub's status is the tracker's, the label is not. */
export const LABEL_STAYS_TEXT = 'A label named blocked on this task stays in GameGrid: GitHub keeps its own status for blocked.'

/** What each page field says about itself, from the fields of the sync view that are not in step. */
export function fieldSyncs(fields: Partial<Record<HybridField, HybridFieldView>>): Partial<Record<FieldKey, FieldSync>> {
  const out: Partial<Record<FieldKey, FieldSync>> = {}
  for (const [key, f] of Object.entries(fields) as [HybridField, HybridFieldView][]) {
    if (f.state === 'conflict') out[key] = { state: 'conflict', mine: valueText(key, f.local), theirs: valueText(key, f.remote) }
    else if (f.state === 'changed') out[key] = { state: 'changed', was: valueText(key, f.remote), ...(f.note ? { note: f.note } : {}) }
    else if (f.state === 'local-only') out[key] = { state: 'local', ...(f.note ? { note: f.note } : {}), ...(f.fieldType ? { fieldType: f.fieldType } : {}) }
    else if (f.labelStays) out[key] = { state: 'same' }
    if (f.labelStays && out[key]) out[key] = { ...out[key]!, labelStays: true }
  }
  return out
}

/** The fields with no GitHub field, as far as GameGrid could read, in the page's order: they are told once, not under each field. */
export function missingFieldKeys(notes: Partial<Record<FieldKey, FieldSync>>, order: readonly FieldKey[]): FieldKey[] {
  return order.filter((k) => notes[k]?.state === 'local' && (notes[k]?.note === 'no-field' || notes[k]?.note === 'fields-not-read'))
}

/**
 * One line for all of them: "GitHub has no Priority, Start date or Effort field yet, so they stay in
 * GameGrid." `unread`: GameGrid couldn't read the fields, so it doesn't know what GitHub has.
 */
export function missingFieldsText(keys: readonly FieldKey[], unread = false): string | null {
  if (!keys.length) return null
  const names = keys.map((k) => FIELD_LABEL[k])
  if (unread) {
    const all = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`
    return `GameGrid couldn’t read your GitHub fields, so ${all} ${names.length === 1 ? 'stays' : 'stay'} in GameGrid. See Settings > Connections > GitHub.`
  }
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]!}`
  return `GitHub has no ${list} ${names.length === 1 ? 'field' : 'fields'} yet, so ${names.length === 1 ? 'it stays' : 'they stay'} in GameGrid.`
}

/** "Not sent: Milestone (only in GameGrid: …)": what a send left out, and why. */
export function heldText(held: readonly { field: HybridField; why: HeldWhy }[]): string | null {
  if (!held.length) return null
  const reason = (h: { field: HybridField; why: HeldWhy }) =>
    h.why === 'cut'
      ? h.field === 'description'
        ? 'too long or not read in full: edit it on GitHub'
        : 'over 256 characters, has line breaks, or has hidden characters'
      : HELD_WHY[h.why]
  return `Not sent: ${held.map((h) => `${FIELD_LABEL[h.field]} (${reason(h)})`).join('; ')}.`
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const names = (keys: FieldKey[], extraComments = 0, commentWord = 'comment') => {
  const list = keys.map((k) => FIELD_LABEL[k])
  if (extraComments > 0) list.push(plural(extraComments, commentWord))
  return list.join(', ')
}

/**
 * The one function that decides what the floating button says and does. Most important first: a send
 * that is running or just finished, then what is true now (nothing to send, offline, blocked), and only
 * then the last failure, which is stale once any of those is true.
 */
export function sendButtonState(v: SendView): SendButtonState {
  const commentPending = v.linked ? (v.pendingComments ?? 0) : 0
  const commentConflicts = v.linked ? (v.commentConflicts ?? 0) : 0
  const commentHeld = v.linked ? (v.heldComments ?? 0) : 0
  const n = v.pending.length + commentPending
  const c = v.conflicts.length + commentConflicts
  const heldFields = v.held ?? []
  const totalHeld = heldFields.length + commentHeld
  const serviceName = v.trackerName ?? 'GitHub'
  const noun = v.itemNoun ?? 'issue'
  const base = { summaryTitle: null, summary: null, summaryIsConflict: false } as const
  const kept = (k: number) => plural(k, 'change')

  if (v.phase === 'sending') {
    const text = v.linked ? `Sending ${kept(n)}…` : `Creating the ${noun}…`
    return { ...base, kind: 'sending', text, badge: null, inactive: true, announce: text }
  }
  if (v.phase === 'sent') {
    const k = v.sentCount ?? n
    const text = `✓ Sent ${kept(k)}`
    return { ...base, kind: 'sent', text, badge: null, inactive: true, announce: `Sent ${kept(k)} to ${v.tracker}` }
  }
  if (v.linked && n === 0 && c === 0 && totalHeld > 0) {
    const heldWhat = names(heldFields, commentHeld)
    const text = `Nothing to send · ${plural(totalHeld, 'change')} ${totalHeld === 1 ? 'stays' : 'stay'} here`
    const summary = heldFields.length > 0 && commentHeld > 0 ? 'The reason is under each field or comment.' : commentHeld > 0 ? 'The reason is on each comment.' : 'The reason is under each field.'
    return { ...base, kind: 'idle', text, badge: null, inactive: true, summaryTitle: `Stays in GameGrid: ${heldWhat}`, summary, announce: `${text}. ${heldWhat}` }
  }
  if (v.linked && n === 0 && c === 0) {
    const text = `● Up to date with ${v.tracker}`
    return { ...base, kind: 'idle', text, badge: null, inactive: true, announce: `Up to date with ${v.tracker}` }
  }
  if (!v.online) {
    // Offline as the computer says it is: nothing to press. Offline as a Send learned it: pressing it tries again.
    const again = v.retryable === true
    const text = v.linked ? `Offline · ${kept(n + c)} kept until you Send${again ? '. Try again' : ''}` : `Offline · this task is kept until you create it${again ? '. Try again' : ''}`
    return { ...base, kind: 'offline', text, badge: null, inactive: !again, announce: text }
  }
  if (v.blocked) {
    const text = v.linked ? `Can’t send now · ${kept(n + c)} kept` : 'Can’t create now · this task is kept'
    return { ...base, kind: 'blocked', text, badge: null, inactive: true, summaryTitle: v.blocked, summary: 'Your changes are kept on this computer.', announce: `Can’t send now. ${v.blocked}` }
  }
  if (v.phase === 'failed') {
    const text = v.linked ? `Could not send · ${kept(n)} kept. Try again` : `Could not create the ${noun}. Try again`
    return { ...base, kind: 'failed', text, badge: null, inactive: false, summaryTitle: v.error ?? 'The change was not sent.', summary: 'Your changes are kept on this computer.', announce: v.linked ? `Could not send. ${kept(n)} kept.` : `Could not create the ${noun}.` }
  }
  if (!v.linked) {
    const text = `Create on ${serviceName}…`
    const what = v.pending.length ? { summaryTitle: `Create will send: ${plural(v.pending.length, 'field')}`, summary: names(v.pending), summaryIsConflict: false } : base
    return { ...what, kind: 'create', text, badge: `in ${v.tracker}`, inactive: false, announce: `Create this task on ${v.tracker}. Opens a confirmation first.` }
  }
  const pendingWhat = names(v.pending, commentPending)
  const conflictWhat = names(v.conflicts, commentConflicts)
  const conflict = c > 0 ? { summaryTitle: `${plural(c, 'conflict')} held back: ${conflictWhat}`, summary: n > 0 ? `Sending now sends ${pendingWhat} only.` : 'Choose which value to keep, then send.', summaryIsConflict: true } : null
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
    ...(conflict ?? { summaryTitle: `Ready to send: ${plural(n, 'change')}`, summary: pendingWhat, summaryIsConflict: false }),
    announce: `${kept(n)} ready to send to ${v.tracker}${c ? `, ${plural(c, 'conflict')} held back` : ''}`,
  }
}

/** The ticked profiles that no GitHub user is matched to: the sync view lists each with its login, null when unmatched. */
export function unmatchedAssignees(fields: Partial<Record<HybridField, { local: unknown }>> | undefined): string[] {
  const local = fields?.assignees?.local
  if (!Array.isArray(local)) return []
  return local.filter((p): p is { name: string; login: null } => Boolean(p) && typeof p === 'object' && (p as { login?: unknown }).login === null && typeof (p as { name?: unknown }).name === 'string').map((p) => p.name)
}

/** What is said under Assignees about them. */
export function unmatchedText(unmatched: readonly string[]): string | null {
  if (!unmatched.length) return null
  const list = unmatched.length === 1 ? unmatched[0]! : `${unmatched.slice(0, -1).join(', ')} and ${unmatched[unmatched.length - 1]!}`
  return unmatched.length === 1 ? `${list} isn’t matched to a GitHub user, so this stays in GameGrid.` : `${list} aren’t matched to GitHub users, so they stay in GameGrid.`
}

const CONFLICT_NOTICE = 'GitHub changed some of these fields too. Choose which value to keep for each, then send again.'

/**
 * What the last Send held back or found in conflict, said for now: a field that is settled since (a conflict
 * resolved, a change undone) drops out of the line, and the line is gone when none is left.
 */
export function liveNoticeText(
  last: { held: readonly { field: HybridField; why: HeldWhy }[]; conflict: boolean },
  now: { pending: readonly HybridField[]; conflicts: readonly HybridField[]; held: readonly { field: HybridField }[] },
): string | null {
  const open = (f: HybridField) => now.pending.includes(f) || now.conflicts.includes(f) || now.held.some((h) => h.field === f)
  const parts = [last.conflict && now.conflicts.length ? CONFLICT_NOTICE : null, heldText(last.held.filter((h) => open(h.field)))]
  return parts.filter(Boolean).join(' ') || null
}
