/**
 * The one screen state of a sync target, a row and a task (design §5.8; UX §0, §1c, §6). Pure and
 * free of server code: the server uses it for lists, the board filter and the nav count, and UX/UI's
 * wording module (src/components/tasks/github/twoWayView.ts) uses it for the panel, so they never
 * disagree. Wording and actions are UX/UI's; only the state is decided here.
 */
import type { ChoiceReason, KeptReason, SyncState } from './fieldSync'
import type { RowView, ScreenState } from './screenTypes'

/** Worst first (UX §1c): a task shows the worst of its targets. */
export const WORST_FIRST: readonly ScreenState[] = ['missing', 'moved', 'choice', 'check', 'not-sent', 'not-applied', 'held', 'sending', 'waiting', 'kept', 'synced']

/** States that wait for the person: counted in "needs you" and in the task filter (UX §6). */
export const NEEDS_YOU: ReadonlySet<ScreenState> = new Set(['missing', 'moved', 'choice', 'check', 'not-sent', 'not-applied', 'held'])

export const worstState = (states: readonly ScreenState[]): ScreenState => WORST_FIRST.find((s) => states.includes(s)) ?? 'synced'

/** A live row's state; null for one that says nothing by itself (finished rows). */
export function rowScreenState(row: Pick<RowView, 'state'> | { state: string }): ScreenState | null {
  switch (row.state) {
    case 'waiting':
      return 'waiting'
    case 'sending':
      return 'sending'
    case 'failed':
      return 'not-sent'
    case 'unknown':
      return 'check'
    case 'held':
      return 'held'
    default:
      return null
  }
}

export interface TargetInput {
  state: SyncState
  reason?: ChoiceReason | KeptReason | null
  /** The target's live rows. */
  rows: readonly ({ state: string })[]
}

export interface LinkInput {
  missing?: boolean
  moved?: boolean
}

/**
 * One target's state. A missing or moved issue outranks everything; then a conflict or a choice;
 * then the worst live row; then kept; an edit with no row yet is waiting.
 */
export function screenStateOf(target: TargetInput, link: LinkInput = {}): ScreenState {
  if (link.missing) return 'missing'
  if (link.moved) return 'moved'
  if (target.state === 'conflict') return 'choice'
  if (target.state === 'choice-pending') return target.reason === 'not-applied' ? 'not-applied' : 'choice'
  const rows = target.rows.map(rowScreenState).filter((s): s is ScreenState => s !== null)
  if (rows.length) return worstState(rows)
  if (target.state === 'kept') return 'kept'
  if (target.state === 'local-pending') return 'waiting'
  return 'synced'
}
