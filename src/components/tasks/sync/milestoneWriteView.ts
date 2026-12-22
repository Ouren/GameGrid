/**
 * Pure, tracker-neutral view helpers and preload write-arming helper for GitHub 1.2 milestone writes
 * (docs/integrations/comments-sync.md §"Milestones: the write side"). Client- and Node-safe; renders no HTML.
 */
import { FIELD_WORD, conflictFields, stayingFields, type MilestoneFieldKey, type MilestoneSource } from '@/components/app/milestoneView'
import { sendFailText } from '@/components/tasks/github/writeText'
import { getDesktopBridge } from '@/lib/desktopBridge'
import type {
  LocalOnlyMilestoneHint,
  MilestoneDeleteAnswer,
  MilestoneRepoWriteResult,
  MilestoneSendAnswer,
} from '@/tasks/sync/screenTypes'

export interface ArmWritePermit {
  ok: boolean
  reason?: 'no-input' | 'cooling-down' | 'busy'
  retryAt?: string
}

/**
 * Arms Electron main's user-gesture write permit synchronously on click before any await.
 * Supports both `window.gamegrid.armGithubSend` (preload) and `armGithubWrite` (test stubs).
 */
export function armTrackerWrite(): Promise<ArmWritePermit> | undefined {
  const bridge = getDesktopBridge()
  if (bridge?.armGithubSend) return bridge.armGithubSend()
  if (typeof window === 'undefined') return undefined
  const stub = (window as unknown as { gamegrid?: { armGithubWrite?: () => Promise<ArmWritePermit> } }).gamegrid
  return stub?.armGithubWrite?.()
}

export interface MilestoneViewWithUnsure extends MilestoneSource {
  unsureCreates?: { repo: string; at: string }[]
}

export interface MilestoneSendPlanView {
  mode: 'create' | 'update'
  sourceRepo: string | null
  sourceGranted: boolean
  changedFields: MilestoneFieldKey[]
  conflictFields: MilestoneFieldKey[]
  /** Granted repositories available to create into when mode === 'create'. */
  createRepos: string[]
  /** Additional granted repositories (other than sourceRepo) when mode === 'update'. */
  extraRepos: { repo: string; existsThere: boolean }[]
  unsureCreates: { repo: string; at: string }[]
}

const fold = (s: string) => s.toLowerCase()

/** Computes what Send controls a milestone offers given its remote view and granted repositories. */
export function planMilestoneSendView(
  view: MilestoneViewWithUnsure | undefined,
  grantedRepos: readonly string[],
): MilestoneSendPlanView {
  const unsureCreates = view?.unsureCreates ?? []
  const isUnsure = (repo: string) => unsureCreates.some((u) => fold(u.repo) === fold(repo))
  const sourceRepo = view?.source?.repo ?? null
  const existingRepos = view?.repos ?? []
  const changed = stayingFields(view).map(([f]) => f)
  const conflicts = conflictFields(view).map(([f]) => f)

  if (!sourceRepo) {
    return {
      mode: 'create',
      sourceRepo: null,
      sourceGranted: false,
      changedFields: changed,
      conflictFields: conflicts,
      createRepos: grantedRepos.filter((r) => !isUnsure(r)),
      extraRepos: [],
      unsureCreates,
    }
  }

  const sourceGranted = grantedRepos.some((r) => fold(r) === fold(sourceRepo)) && !isUnsure(sourceRepo)
  const extraRepos = grantedRepos
    .filter((r) => fold(r) !== fold(sourceRepo) && !isUnsure(r))
    .map((repo) => ({
      repo,
      existsThere: existingRepos.some((x) => fold(x) === fold(repo)),
    }))

  return {
    mode: 'update',
    sourceRepo,
    sourceGranted,
    changedFields: changed,
    conflictFields: conflicts,
    createRepos: [],
    extraRepos,
    unsureCreates,
  }
}

function repoResultSentence(r: MilestoneRepoWriteResult, trackerName: string, multi: boolean): string | null {
  const prefix = multi ? `${r.repo}: ` : ''
  switch (r.kind) {
    case 'sent':
      if (r.action === 'created') return `${prefix}Created milestone #${r.number} on ${multi ? r.repo : trackerName}.`
      if (r.action === 'updated') return `${prefix}Sent changes to milestone #${r.number} on ${multi ? r.repo : trackerName}.`
      return `${prefix}Removed milestone #${r.number} from ${multi ? r.repo : trackerName}.`
    case 'nothing':
      return `${prefix}Already up to date.`
    case 'conflict': {
      const names = r.fields?.length ? ` (${r.fields.map((f) => FIELD_WORD[f]).join(', ')})` : ''
      return `${prefix}${trackerName} changed this milestone too${names}. Choose which value to keep first.`
    }
    case 'unknown':
      return `${prefix}${trackerName} did not answer, so it isn’t known whether this went through. Check ${r.repo} before sending again.`
    case 'not-sent': {
      if (r.reason === 'cancelled') return `${prefix}Cancelled — nothing was sent.`
      return `${prefix}${sendFailText(r.reason, r.retryAt) ?? `Could not send to ${trackerName}.`}`
    }
  }
}

/** Plain status/error message for POST /runtime/milestones/:id/send. */
export function milestoneSendResultText(
  answer: MilestoneSendAnswer,
  trackerName: string,
): { text: string; bad: boolean } {
  const multi = answer.results.length > 1
  const lines = answer.results.map((r) => repoResultSentence(r, trackerName, multi)).filter((x): x is string => Boolean(x))
  if (lines.length > 0) {
    const cancelledOnly =
      answer.kind === 'not-sent' &&
      answer.reason === 'cancelled' &&
      answer.results.every((r) => r.kind === 'not-sent' && r.reason === 'cancelled')
    const bad = answer.kind !== 'sent' && answer.kind !== 'nothing' && !cancelledOnly
    return { text: lines.join(' '), bad }
  }
  if (answer.kind === 'not-sent' && answer.reason) {
    if (answer.reason === 'cancelled') return { text: 'Cancelled — nothing was sent.', bad: false }
    return { text: sendFailText(answer.reason, answer.retryAt) ?? `Could not send to ${trackerName}.`, bad: true }
  }
  if (answer.kind === 'nothing') return { text: 'Nothing to send.', bad: false }
  return { text: `Could not send milestone to ${trackerName}.`, bad: true }
}

/** Plain status/error message for POST /runtime/milestones/:id/delete when the milestone remains on the page. */
export function milestoneDeleteResultText(
  answer: MilestoneDeleteAnswer,
  trackerName: string,
): { text: string; bad: boolean } {
  if (answer.ok && !answer.deletedLocal) {
    const count = answer.results.filter((r) => r.kind === 'sent').length
    return {
      text:
        count > 1
          ? `Removed from ${count} repositories on ${trackerName}; kept in GameGrid.`
          : `Removed from ${trackerName}; kept in GameGrid.`,
      bad: false,
    }
  }
  const multi = answer.results.length > 1
  const lines = answer.results.map((r) => repoResultSentence(r, trackerName, multi)).filter((x): x is string => Boolean(x))
  if (lines.length > 0) {
    const cancelled = answer.reason === 'cancelled'
    return {
      text: `${lines.join(' ')} Kept in GameGrid.`,
      bad: !cancelled,
    }
  }
  if (answer.reason === 'cancelled') return { text: 'Cancelled — milestone was kept.', bad: false }
  if (answer.reason) {
    return {
      text: `${sendFailText(answer.reason, answer.retryAt) ?? `Could not remove from ${trackerName}.`} Kept in GameGrid.`,
      bad: true,
    }
  }
  return { text: `Could not delete this milestone.`, bad: true }
}

/** Prompt shown on a linked task when its chosen milestone exists only in GameGrid. */
export function localOnlyMilestoneText(hint: LocalOnlyMilestoneHint, trackerName: string): string {
  return `Milestone “${hint.title}” exists only in GameGrid — send it to ${trackerName} first before attaching it to this issue.`
}
