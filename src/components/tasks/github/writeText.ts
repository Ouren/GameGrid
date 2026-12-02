/**
 * What the GitHub issue-write screens say (docs/integrations/github-two-way-sync.md rev 7, §3). Pure,
 * for the browser. All wording is ours; a value that came from GitHub is only ever drawn as React text.
 */
import type { NotSentReason, SideValue, SyncedField, TaskGithubView } from '@/tasks/sync/screenTypes'

export type Visibility = NonNullable<TaskGithubView['repo']>['visibility']

/** Always said where something is about to be sent. */
export const VISIBILITY_TEXT: Record<Visibility, string> = {
  public: 'Public: anyone can read what you send.',
  internal: 'Internal: everyone in the organisation can read what you send.',
  private: 'Private repository.',
}

/** Said wherever GameGrid promises to check before sending; never "can’t overwrite" (§3.2). */
export const RACE_NOTE = 'GameGrid checks GitHub just before sending. If someone changes this on GitHub in the same moment, their change can be replaced; GitHub’s history keeps it.'

/** The button that opens main's confirmation window, and what is said while it is open (§3.1). */
export const CONFIRM_LABEL = 'Continue to confirm…'
export const WAITING_TEXT = 'Waiting for you in GameGrid’s confirmation window. It closes itself after 10 minutes.'

const FIELD_NAME: Record<SyncedField, string> = { title: 'Title', body: 'Description', state: 'Open or closed', labels: 'Labels', assignees: 'Assignees' }

/** What a change is called. A label or an assignee is one element, with its own name. */
export function fieldName(field: SyncedField, element?: string): string {
  if (element === undefined) return FIELD_NAME[field]
  if (field === 'assignees') return `Assignee @${element}`
  if (field === 'labels') return `Label “${element}”`
  return FIELD_NAME[field]
}

const CLOSED_AS = { completed: 'Closed as done', not_planned: 'Closed as won’t do', duplicate: 'Closed as a duplicate' } as const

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
  }
}

/** GitHub looked at it and refused (a 4xx). */
const REFUSED: Partial<Record<NotSentReason, string>> = {
  'no-permission': 'you don’t have permission for this',
  'not-found': 'it can’t find the issue or the repository',
  moved: 'the issue has moved',
  locked: 'the conversation is locked',
  'label-gone': 'the label is no longer in the repository',
  invalid: 'the value isn’t allowed',
}

const STOPPED: Partial<Record<NotSentReason, string>> = {
  offline: 'you’re offline',
  'signed-out': 'you’re signed out of GitHub',
  stopped: 'all writing to GitHub is stopped',
  'no-grant': 'GameGrid isn’t allowed to write to this repository. You can allow it in Settings',
  'too-long': 'the description on GitHub is too long to edit here. Edit it on GitHub',
}

const KEPT = 'Your change is still in the form.'

/**
 * What a write that sent nothing says (§3.4). null: the person cancelled, and nothing more is said.
 * Nothing is queued: none of these ever says it will be sent later.
 */
export function notSentText(reason: NotSentReason, retryAt?: string, time: (iso: string) => string = (iso) => new Date(iso).toLocaleTimeString()): string | null {
  if (reason === 'cancelled') return null
  if (reason === 'expired') return `Confirm again: the confirmation window closed after 10 minutes. ${KEPT}`
  if (reason === 'busy') return `Finish or cancel the other GitHub change first. ${KEPT}`
  if (reason === 'rate-limited') return `Not saved: GitHub asked GameGrid to wait${retryAt ? ` until ${time(retryAt)}` : ' a while'}. ${KEPT}`
  const refused = REFUSED[reason]
  if (refused) return `Not saved. GitHub didn’t accept this: ${refused}. ${KEPT}`
  return `Not saved: ${STOPPED[reason] ?? 'it couldn’t be sent'}. ${KEPT}`
}

/**
 * What a Send that sent nothing says, for the floating button. null: the person cancelled. The changes are
 * always kept on this computer, and nothing is sent later by itself: only another Send sends them.
 */
export function sendFailText(reason: NotSentReason, retryAt?: string, time: (iso: string) => string = (iso) => new Date(iso).toLocaleTimeString()): string | null {
  if (reason === 'cancelled') return null
  if (reason === 'expired') return 'The confirmation window closed after 10 minutes. Nothing was sent.'
  if (reason === 'busy') return 'Another GitHub change is waiting for its confirmation. Finish or cancel it first.'
  if (reason === 'rate-limited') return `GitHub asked GameGrid to wait${retryAt ? ` until ${time(retryAt)}` : ' a while'}. Nothing was sent.`
  const refused = REFUSED[reason]
  if (refused) return `GitHub didn’t accept this: ${refused}. Nothing was sent.`
  return `Not sent: ${STOPPED[reason] ?? 'it couldn’t be sent'}.`
}

/** Why edits can't go to GitHub now, said before the person edits. */
export function cannotWriteText(why: NotSentReason): string {
  const said = STOPPED[why] ?? REFUSED[why]
  return said ? `Changes can’t be saved to GitHub now: ${said}.` : 'Changes can’t be saved to GitHub now.'
}

export const BODY_READ_ONLY: Record<'does-not-round-trip' | 'cut' | 'not-read-yet', string> = {
  'does-not-round-trip': 'This description has formatting GameGrid would lose. Edit it on GitHub.',
  cut: 'This description is too long to edit here. Edit it on GitHub.',
  'not-read-yet': 'Editable once GitHub has been read in full.',
}
