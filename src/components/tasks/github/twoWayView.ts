/**
 * What the two-way sync screens say (docs/integrations/github-two-way-sync.md §2.3, §5.3, §5.8 and
 * UX §3). Pure, for the browser: a target's sync state and its live outbox rows become one state on
 * screen, one line, and the actions offered. Nothing here decides what is sent: the engine does.
 * All wording is ours; no text from GitHub goes through it except where a caller passes a name,
 * which is rendered as React text.
 */
import type { ChoiceReason, KeptReason, SyncState } from '@/tasks/sync/fieldSync'
import { rowScreenState, screenStateOf, type LinkInput } from '@/tasks/sync/screenState'
import type { ConnectionBanner, HoldReason, RowKind, RowView, ScreenState, SendError, SideValue, SyncedField, TwoWayTask } from '@/tasks/sync/screenTypes'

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
  /** The connection's problem now (TwoWayTask.banner). Left out: not known. */
  banner?: ConnectionBanner | null
  /** There is no issue yet (a new one is queued, held or unknown). */
  noIssue?: boolean
}

/**
 * Holds whose cause can pass while the row stays held (§5.3, T28): once it has, the row waits only
 * for the person's review, and the line must not go on saying the cause is still there. null: the
 * cause is still there.
 */
function passed(reason: HoldReason, ctx: Context, link: LinkInput): string | null {
  if (reason === 'missing') return link.missing ? null : 'Held while the issue couldn’t be found.'
  if (reason === 'moved') return link.moved ? null : 'Held when the issue moved on GitHub.'
  // The banner names one problem at a time: only with none (or just being offline) is it known that
  // sending is neither paused nor signed out.
  if (ctx.banner !== null && ctx.banner !== 'offline') return null
  if (reason === 'paused') return 'Held while sending was paused.'
  if (reason === 'signed-out') return 'Held while you were signed out.'
  return null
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
  // Whether the matches have been checked since isn't known here: the engine refuses a review until they are.
  'project-fields-changed': { why: 'the Project’s fields changed; check the matches in Settings, then review', can: ['review', 'discard'] },
  'label-gone': { why: 'the label is no longer in the repository', can: ['discard'] },
  'bulk-review': { why: 'many changes are waiting for one review', can: ['review', 'discard'] },
  'waits-for-issue': { why: 'it waits for the new issue', can: ['discard'] },
  'issue-not-created': { why: 'the issue wasn’t created', can: ['link-issue', 'keep-local', 'discard'] },
}

/** What one outbox row says. Finished rows say nothing: the target's state speaks for them. */
export function sayRow(row: RowView, kind: RowKind, ctx: Context = {}, link: LinkInput = {}): Said | null {
  // The state is the shared one (screenState.ts); only the words and the actions are decided here.
  const state = rowScreenState(row)
  if (state === null) return null
  const said = (line: string, ...ids: ActionId[]): Said => ({ state, line, actions: actions(...ids), rowKey: row.key })
  switch (row.state) {
    case 'waiting':
      return said(ctx.offline ? 'Waiting: you’re offline.' : 'Waiting to send.', 'view', 'cancel')
    case 'sending':
      return said('Sending…')
    case 'failed': {
      const why = row.error ? FAILED[row.error] : 'it couldn’t be sent'
      // A failure that may pass retries by itself: say when, and the person need not act.
      const again = row.retryAt ? ` GameGrid will try again${ctx.time ? ` at ${ctx.time(row.retryAt)}` : ' by itself'}.` : ''
      return said(`Not sent: ${why}.${again}`, 'retry', 'discard')
    }
    case 'unknown': {
      const lead = 'GameGrid can’t tell whether this arrived.'
      // An update is settled by reading GitHub; it is never sent again by itself.
      if (kind === 'update') return said(`${lead} It checks at the next sync and won’t send it again by itself.`)
      if ((row.matches?.length ?? 0) > 1) return said(`${lead} Several on GitHub look like it.`, 'choose-match')
      // Offered only once a full pass has looked and found nothing (§5.3): sooner could make a duplicate.
      if (row.lookDone) return said(`${lead} A sync found no match, which doesn’t prove it isn’t there: sending again can make a duplicate.`, 'look', 'send-again', 'stop-tracking')
      return said(`${lead} GameGrid looks for it at the next sync and won’t send it again by itself.`)
    }
    case 'held': {
      if (row.holdReason === 'review-to-send') return said('Not sent: review to send again.', 'review', 'discard')
      const held = row.holdReason ? HELD[row.holdReason] : undefined
      const gone = row.holdReason ? passed(row.holdReason, ctx, link) : null
      if (gone) return said(`${gone} Review it to send.`, 'review', 'discard')
      if (!held) return said('Held.', 'review', 'discard')
      return said(`Held: ${held.why}.`, ...held.can)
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

/** What one field (or one label, or one assignee) shows. */
export function sayTarget(target: TargetView, link: LinkInput = {}, ctx: Context = {}, kind: RowKind = 'update'): Said {
  const state = screenStateOf(target, link)
  const said = (line: string, ...ids: ActionId[]): Said => ({ state, line, actions: actions(...ids) })
  switch (state) {
    case 'missing':
      return said('The issue can’t be found on GitHub.')
    case 'moved':
      return said('The issue moved on GitHub.')
    case 'choice':
      if (target.state === 'conflict') return said('Changed here and on GitHub.', 'choose')
      return said(target.reason === 'setup-fill' ? 'Only one side has a value.' : 'Different here and on GitHub.', 'choose')
    // Both of these lead to a block that shows the two values before anything is replaced or sent.
    case 'not-applied':
      return said('GitHub didn’t apply this. You may not have push access to this repository.', 'choose')
    case 'kept':
      if (ctx.noIssue) return said('Will stay different on the new issue.')
      return said(target.reason === 'kept-different' ? 'Kept different: this field doesn’t sync.' : 'Kept in GameGrid only.', 'sync-again')
    case 'synced':
      return said('')
    default: {
      // The line and actions of the first row in that state; with no row yet, the edit is on its way.
      const row = target.rows.find((r) => rowScreenState(r) === state)
      return (row && sayRow(row, kind, ctx, link)) || said('Waiting to send.')
    }
  }
}

/** The connection-wide problems, said once as a banner and not on every field (UX §3, §5.8). */
export function connectionText(problem: ConnectionBanner, repo: string): string {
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

export type Visibility = NonNullable<TwoWayTask['repo']>['visibility']

/** Always said where something is about to be sent (UX §1b, §1d). */
export const VISIBILITY_TEXT: Record<Visibility, string> = {
  public: 'Public: anyone can read what you send.',
  internal: 'Internal: everyone in the organisation can read what you send.',
  private: 'Private repository.',
}

/** Said wherever GameGrid promises to check before sending; never "can’t overwrite" (§5.4). */
export const RACE_NOTE = 'GameGrid checks GitHub just before sending. If someone changes this on GitHub in the same moment, their change can be replaced; GitHub’s history keeps it.'

const FIELD_NAME: Record<SyncedField, string> = {
  title: 'Title',
  body: 'Description',
  state: 'Open or closed',
  milestone: 'Milestone',
  labels: 'Labels',
  assignees: 'Assignees',
  priority: 'Priority',
  dueDate: 'Due date',
  projectStatus: 'Project status',
}

/** What a target is called. A label or an assignee is one element, with its own name. */
export function fieldName(field: SyncedField, element?: string): string {
  if (element === undefined) return FIELD_NAME[field]
  if (field === 'labels') return `Label “${element}”`
  if (field === 'assignees') return `Assignee @${element}`
  return `${FIELD_NAME[field]} “${element}”`
}

/** Why a closed issue says it was closed. */
const CLOSED_AS ={ completed: 'Closed as done', not_planned: 'Closed as won’t do', duplicate: 'Closed as a duplicate' } as const

/** One side's value in words. Text may be GitHub's: it is only ever drawn as React text. */
export function sideText(value: SideValue, field: SyncedField): string {
  switch (value.kind) {
    case 'text':
      return value.text === '' ? '(empty)' : value.text
    case 'present':
      if (field === 'assignees') return value.present ? 'Assigned' : 'Not assigned'
      return value.present ? 'On the issue' : 'Not on the issue'
    case 'state':
      if (value.state === 'open') return 'Open'
      return value.stateReason ? CLOSED_AS[value.stateReason] : 'Closed'
    case 'milestone':
      return value.milestone ? value.milestone.title : 'None'
    case 'option':
      return value.option ? value.option.name : 'None'
    case 'date':
      return value.date ?? 'None'
  }
}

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
