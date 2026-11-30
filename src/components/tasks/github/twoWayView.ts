/**
 * What the two-way sync screens say (docs/integrations/github-two-way-sync.md §2.3, §5.3, §5.8 and
 * UX §3). Pure, for the browser: a target's sync state and its live outbox rows become one state on
 * screen, one line, and the actions offered. Nothing here decides what is sent: the engine does.
 * All wording is ours; no text from GitHub goes through it except where a caller passes a name,
 * which is rendered as React text.
 */
import type { ChoiceReason, KeptReason, SyncState } from '@/tasks/sync/fieldSync'
import type { OutboxState } from '@/tasks/sync/outboxPlan'

/** The outbox's hold reasons (src/collections/TaskSync.ts; a test keeps the two lists the same). */
export const HOLD_REASONS = [
  'not-approved',
  'changed-since-approval',
  'needs-confirmation',
  'confirmation-cancelled',
  'paused',
  'account-changed',
  'signed-out',
  'missing',
  'moved',
  'project-fields-changed',
  'label-gone',
  'bulk-review',
  'waits-for-issue',
  'issue-not-created',
  'review-to-send',
] as const
export type HoldReason = (typeof HOLD_REASONS)[number]

export const SEND_ERRORS = ['no-permission', 'not-approved-yet', 'locked', 'gone', 'rejected', 'rate-limited', 'network', 'moved', 'signed-out'] as const
export type SendError = (typeof SEND_ERRORS)[number]

/** One live outbox row, as the screens need it. */
export interface RowView {
  key: string
  state: OutboxState
  holdReason?: HoldReason
  error?: SendError
  /** When a row that failed will be tried again by itself (ISO). */
  retryAt?: string | null
  /** An unknown create or comment: how many things on GitHub look like it. */
  matches?: number
  /** A full pass ran since the unknown outcome and found nothing. */
  lookDone?: boolean
}

/** What a row would make on GitHub: an update can be settled by reading; a create or comment cannot. */
export type RowKind = 'update' | 'create' | 'comment'

/** The one vocabulary for the state of a field, a comment or a task (UX §0). */
export type ScreenState = 'missing' | 'moved' | 'choice' | 'check' | 'not-sent' | 'not-applied' | 'held' | 'sending' | 'waiting' | 'kept' | 'synced'

/** Worst first (UX §1c): a task shows the worst of its fields. */
export const WORST_FIRST: readonly ScreenState[] = ['missing', 'moved', 'choice', 'check', 'not-sent', 'not-applied', 'held', 'sending', 'waiting', 'kept', 'synced']

/** Said beside an icon, never by colour alone. */
export const STATE_LABEL: Record<ScreenState, string> = {
  missing: 'Missing on GitHub',
  moved: 'Moved on GitHub',
  choice: 'Needs your choice',
  check: 'Check on GitHub',
  'not-sent': 'Not sent',
  'not-applied': 'Not applied by GitHub',
  held: 'Held',
  sending: 'Sending…',
  waiting: 'Waiting to send',
  kept: 'Different by your choice',
  synced: 'Synced',
}

/** States that wait for the person: counted in "needs you" and in the task filter (UX §6). */
export const NEEDS_YOU: ReadonlySet<ScreenState> = new Set(['missing', 'moved', 'choice', 'check', 'not-sent', 'not-applied', 'held'])

export const worstState = (states: readonly ScreenState[]): ScreenState => WORST_FIRST.find((s) => states.includes(s)) ?? 'synced'

export type ActionId =
  | 'choose'
  | 'view'
  | 'cancel'
  | 'retry'
  | 'discard'
  | 'review'
  | 'choose-match'
  | 'look'
  | 'send-again'
  | 'stop-tracking'
  | 'link-issue'
  | 'keep-local'
  | 'take-github'
  | 'sync-again'

export interface Action {
  id: ActionId
  label: string
}

const ACTION_LABEL: Record<ActionId, string> = {
  choose: 'Choose',
  view: 'View',
  cancel: 'Cancel sending',
  retry: 'Retry',
  discard: 'Discard',
  review: 'Review and send',
  'choose-match': 'Choose which it is',
  look: 'Look for it on GitHub',
  'send-again': 'Send again',
  'stop-tracking': 'Stop tracking',
  'link-issue': 'Link an issue',
  'keep-local': 'Keep it in GameGrid only',
  'take-github': 'Take GitHub’s',
  'sync-again': 'Sync this field again',
}

const actions = (...ids: ActionId[]): Action[] => ids.map((id) => ({ id, label: ACTION_LABEL[id] }))

export interface Said {
  state: ScreenState
  /** The one line under the field; empty when Synced. */
  line: string
  actions: Action[]
  /** The row the actions act on, when they act on a row. */
  rowKey?: string
}

export interface Context {
  offline?: boolean
  /** How a time is written for the person. */
  time?: (iso: string) => string
}

const FAILED: Record<SendError, string> = {
  'no-permission': 'GitHub says you don’t have permission for this',
  'not-approved-yet': 'the GitHub App isn’t allowed to write to this repository yet',
  locked: 'the conversation is locked on GitHub',
  gone: 'the issue is no longer on GitHub',
  rejected: 'GitHub didn’t accept the value',
  'rate-limited': 'GitHub asked GameGrid to wait',
  network: 'GitHub couldn’t be reached',
  moved: 'the issue moved on GitHub',
  'signed-out': 'you’re signed out of GitHub',
}

interface Held {
  why: string
  /** Whether the person can send it from here now; otherwise its cause has to go first. */
  can: ActionId[]
}

const HELD: Record<Exclude<HoldReason, 'review-to-send'>, Held> = {
  'not-approved': { why: 'you chose to keep it here for now', can: ['review', 'discard'] },
  'changed-since-approval': { why: 'something changed since you approved it', can: ['review', 'discard'] },
  'needs-confirmation': { why: 'it needs your confirmation', can: ['review', 'discard'] },
  'confirmation-cancelled': { why: 'you cancelled the confirmation', can: ['review', 'discard'] },
  paused: { why: 'sending is paused', can: ['discard'] },
  'account-changed': { why: 'a different GitHub account is signed in', can: ['review', 'discard'] },
  'signed-out': { why: 'you’re signed out of GitHub', can: ['discard'] },
  missing: { why: 'the issue can’t be found on GitHub', can: ['discard'] },
  moved: { why: 'the issue moved on GitHub', can: ['discard'] },
  'project-fields-changed': { why: 'the Project’s fields changed; check the matches in Settings', can: ['discard'] },
  'label-gone': { why: 'the label is no longer in the repository', can: ['discard'] },
  'bulk-review': { why: 'many changes are waiting for one review', can: ['review', 'discard'] },
  'waits-for-issue': { why: 'it waits for the new issue', can: ['discard'] },
  'issue-not-created': { why: 'the issue wasn’t created', can: ['link-issue', 'keep-local', 'discard'] },
}

/** What one outbox row says. Finished rows say nothing: the target's state speaks for them. */
export function sayRow(row: RowView, kind: RowKind, ctx: Context = {}): Said | null {
  const said = (state: ScreenState, line: string, ...ids: ActionId[]): Said => ({ state, line, actions: actions(...ids), rowKey: row.key })
  switch (row.state) {
    case 'waiting':
      return said('waiting', ctx.offline ? 'Waiting: you’re offline.' : 'Waiting to send.', 'view', 'cancel')
    case 'sending':
      return said('sending', 'Sending…')
    case 'failed': {
      const why = row.error ? FAILED[row.error] : 'it couldn’t be sent'
      // A failure that may pass retries by itself: say when, and the person need not act.
      const again = row.retryAt ? ` GameGrid will try again${ctx.time ? ` at ${ctx.time(row.retryAt)}` : ' by itself'}.` : ''
      return said('not-sent', `Not sent: ${why}.${again}`, 'retry', 'discard')
    }
    case 'unknown': {
      const lead = 'GameGrid can’t tell whether this arrived.'
      // An update is settled by reading GitHub; it is never sent again by itself.
      if (kind === 'update') return said('check', `${lead} It checks at the next sync and won’t send it again by itself.`)
      if ((row.matches ?? 0) > 1) return said('check', `${lead} Several on GitHub look like it.`, 'choose-match')
      // Offered only once a full pass has looked and found nothing (§5.3): sooner could make a duplicate.
      if (row.lookDone) return said('check', `${lead} A sync found no match, which doesn’t prove it isn’t there.`, 'look', 'send-again', 'stop-tracking')
      return said('check', `${lead} GameGrid looks for it at the next sync and won’t send it again by itself.`)
    }
    case 'held': {
      if (row.holdReason === 'review-to-send') return said('held', 'Not sent: review to send again.', 'review', 'discard')
      const held = row.holdReason ? HELD[row.holdReason] : undefined
      if (!held) return said('held', 'Held.', 'review', 'discard')
      return said('held', `Held: ${held.why}.`, ...held.can)
    }
    default:
      return null
  }
}

export interface TargetView {
  state: SyncState
  reason?: ChoiceReason | KeptReason
  /** The target's live rows, oldest first. */
  rows: readonly RowView[]
}

export interface LinkView {
  missing?: boolean
  moved?: boolean
}

const quiet: Said = { state: 'synced', line: '', actions: [] }

/** What one field (or one label, or one assignee) shows. */
export function sayTarget(target: TargetView, link: LinkView = {}, ctx: Context = {}, kind: RowKind = 'update'): Said {
  // A missing or moved issue outranks everything: nothing can be sent until the person acts on it.
  if (link.missing) return { state: 'missing', line: 'The issue can’t be found on GitHub.', actions: [] }
  if (link.moved) return { state: 'moved', line: 'The issue moved on GitHub.', actions: [] }
  if (target.state === 'conflict') return { state: 'choice', line: 'Changed here and on GitHub.', actions: actions('choose') }
  if (target.state === 'choice-pending') {
    if (target.reason === 'not-applied') return { state: 'not-applied', line: 'GitHub didn’t apply this. You may not have push access to this repository.', actions: actions('keep-local', 'take-github') }
    return { state: 'choice', line: target.reason === 'setup-fill' ? 'Only one side has a value.' : 'Different here and on GitHub.', actions: actions('choose') }
  }
  const rows = target.rows.map((r) => sayRow(r, kind, ctx)).filter((s): s is Said => s !== null)
  const worst = worstState(rows.map((r) => r.state))
  const row = rows.find((r) => r.state === worst)
  if (row) return row
  if (target.state === 'kept') {
    return { state: 'kept', line: target.reason === 'kept-different' ? 'Kept different: this field doesn’t sync.' : 'Kept in GameGrid only.', actions: actions('sync-again') }
  }
  // An edit with no row yet is still on its way.
  if (target.state === 'local-pending') return { state: 'waiting', line: 'Waiting to send.', actions: [] }
  return quiet
}

/** The connection-wide problems, said once as a banner and not on every field (UX §3, §5.8). */
export type ConnectionProblem = 'signed-out' | 'access-removed' | 'app-cannot-write' | 'paused' | 'grant-missing' | 'visibility-changed' | 'offline'

export function connectionText(problem: ConnectionProblem, repo: string): string {
  switch (problem) {
    case 'signed-out':
      return 'Sending is stopped: you’re signed out of GitHub. Sign in from Settings.'
    case 'access-removed':
      return `Sending is stopped: GameGrid can no longer reach ${repo}.`
    case 'app-cannot-write':
      return 'Sending is stopped: your GitHub App can only read. Approve its write permissions, then check again.'
    case 'paused':
      return 'Sending is paused. Your changes are saved here.'
    case 'grant-missing':
      return `GameGrid is not allowed to write to ${repo}. Your changes are saved here.`
    case 'visibility-changed':
      return `Who can see ${repo} changed. Nothing is sent until you allow writing again.`
    case 'offline':
      return 'Working offline. Changes are saved here and sent when GitHub can be reached.'
  }
}

export type Visibility = 'public' | 'internal' | 'private'

/** Always said where something is about to be sent (UX §1b, §1d). */
export const VISIBILITY_TEXT: Record<Visibility, string> = {
  public: 'Public: anyone can read what you send.',
  internal: 'Internal: everyone in the organisation can read what you send.',
  private: 'Private repository.',
}

/** Said wherever GameGrid promises to check before sending; never "can’t overwrite" (§5.4). */
export const RACE_NOTE = 'GameGrid checks GitHub just before sending. If someone changes this on GitHub in the same moment, their change can be replaced; GitHub’s history keeps it.'

/** "adds bug; removes ui", for labels and assignees, which are never sent as a whole list. */
export function setChangeText(adds: readonly string[], removes: readonly string[]): string {
  return [adds.length ? `adds ${adds.join(', ')}` : '', removes.length ? `removes ${removes.join(', ')}` : ''].filter(Boolean).join('; ')
}

/** The line above the save button: every consequence, in words (UX §1c). */
export function alsoSendsText(repo: string, changes: readonly string[]): string {
  return changes.length ? `Saving also sends to ${repo}: ${changes.join(', ')}.` : ''
}

/** The nav count (UX §6): what waits for the person, with plain waiting said apart. */
export function needsYouText(needsYou: number, waiting: number): string {
  const parts: string[] = []
  if (needsYou > 0) parts.push(`${needsYou.toLocaleString('en-US')} ${needsYou === 1 ? 'needs' : 'need'} you`)
  if (waiting > 0) parts.push(`${waiting.toLocaleString('en-US')} waiting`)
  return parts.length ? `GitHub: ${parts.join(', ')}` : ''
}
