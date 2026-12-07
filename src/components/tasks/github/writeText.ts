/**
 * What the GitHub issue-write screens say (docs/integrations/github-two-way-sync.md rev 7, §3). Pure,
 * for the browser. All wording is ours; a value that came from GitHub is only ever drawn as React text.
 */
import type { NotSentReason, TaskGithubView } from '@/tasks/sync/screenTypes'

export type Visibility = NonNullable<TaskGithubView['repo']>['visibility']

/** Always said where something is about to be sent. */
export const VISIBILITY_TEXT: Record<Visibility, string> = {
  public: 'Public: anyone can read what you send.',
  internal: 'Internal: everyone in the organisation can read what you send.',
  private: 'Private repository.',
}

/** The button that opens main's confirmation window, and what is said while it is open (§3.1). */
export const CONFIRM_LABEL = 'Continue to confirm…'
export const WAITING_TEXT = 'Waiting for you in GameGrid’s confirmation window. It closes itself after 10 minutes.'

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
  'signed-out': 'you’re signed out of GitHub. Sign in under Settings, Connections, GitHub',
  stopped: 'all writing to GitHub is stopped',
  'no-grant': 'GameGrid isn’t allowed to write to this repository. Allow it under Settings, Connections, GitHub',
  'grant-unknown': 'GameGrid couldn’t check whether it may write to this repository. Try again',
  'too-long': 'the description on GitHub is too long to edit here. Edit it on GitHub',
}

/**
 * What a Send that sent nothing says, for the floating button. null: the person cancelled. The changes are
 * always kept on this computer, and nothing is sent later by itself: only another Send sends them.
 */
export function sendFailText(reason: NotSentReason, retryAt?: string, time: (iso: string) => string = (iso) => new Date(iso).toLocaleTimeString()): string | null {
  if (reason === 'cancelled') return null
  if (reason === 'expired') return 'The confirmation window closed after 10 minutes. Nothing was sent.'
  if (reason === 'nothing') return 'Nothing to send: GitHub already has these changes. Nothing was sent.'
  if (reason === 'busy') return 'Another GitHub change is waiting for its confirmation. Finish or cancel it first.'
  if (reason === 'no-input') return 'GameGrid only asks you to confirm after you click or press a key in its window. Click Send again. Nothing was sent.'
  if (reason === 'cooling-down') return `You cancelled three confirmations in a row, so GameGrid waits a minute${retryAt ? ` (until ${time(retryAt)})` : ''} before asking again. Nothing was sent.`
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
  cut: 'This description is too long or wasn’t read in full. Edit it on GitHub.',
  'not-read-yet': 'Editable once GitHub has been read in full.',
}
