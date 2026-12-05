/**
 * A milestone's remote entries (docs/integrations/github-hybrid-tasks.md, 1a): which of the tracker's
 * milestones it is, one per repository of the project's connection. Pure: no Payload, no network.
 */
type Doc = Record<string, unknown> & { id: number }

export const MILESTONE_FIELDS = ['title', 'description', 'dueOn', 'state'] as const
export type MilestoneField = (typeof MILESTONE_FIELDS)[number]
export type MilestoneValues = { title: string; description: string | null; dueOn: string | null; state: 'open' | 'closed' }

export interface MilestoneEntry {
  connection: number
  repoId: number
  number: number
  /** The tracker's title as last read: what an issue's milestone is compared by, whatever it is called here. */
  title: string
  values: MilestoneValues
  /** Issues the tracker counts in it. */
  counts: { open: number; closed: number } | null
  /** The last agreement per field, in each side's own value. Kept only for the source (sourceOf). */
  base: { local: Partial<Record<MilestoneField, string>>; remote: Partial<Record<MilestoneField, string>> }
  readAt: string
  /** The tracker no longer has it: a whole list was read without it. */
  gone?: true
  /** Another of the tracker's milestones in that repository now has this title: told, never merged. */
  clash?: true
  /** A milestone.create returned 'unknown' (lost answer): never auto-resent until resolved. */
  unsureCreate?: true
  /** ISO timestamp when an unsure create was recorded. */
  unsureAt?: string
}

/** A key no value has: a side that counts as changed until the two agree. */
const UNSEEN = '\u0000unseen'
export type MilestoneFieldState = 'same' | 'local' | 'conflict'
export type MilestoneStates = Record<MilestoneField, MilestoneFieldState | 'take'>

export const entriesOf = (m: Doc | undefined): MilestoneEntry[] => (Array.isArray(m?.remote) ? (m.remote as MilestoneEntry[]) : [])
export const usable = (e: MilestoneEntry) => !e.gone && !e.clash && !e.unsureCreate
/** The entry of a milestone in one repository, when the tracker still has it. */
export const entryIn = (m: Doc | undefined, connection: number, repoId: number | undefined): MilestoneEntry | undefined =>
  entriesOf(m).find((e) => e.connection === connection && e.repoId === repoId && usable(e))

/** The entry whose values are synced: the first of the connection's repositories that has it. */
export function sourceOf(m: Doc, connection: number, repoIds: readonly number[]): MilestoneEntry | undefined {
  for (const id of repoIds) {
    const e = entryIn(m, connection, id)
    if (e) return e
  }
  return undefined
}

export const keyOf = (v: unknown): string => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : '')

/** Each field's state between the milestone and its source; 'take': the source's value comes in. */
export function assessMilestone(m: Doc, e: MilestoneEntry): MilestoneStates {
  const out = {} as MilestoneStates
  for (const f of MILESTONE_FIELDS) {
    const lk = keyOf(m[f])
    const rk = keyOf(e.values[f])
    const bl = e.base.local[f]
    const br = e.base.remote[f]
    if (lk === rk) out[f] = 'same'
    else if (bl === undefined || br === undefined) {
      // First match: an empty side takes the other's (open is what a milestone starts as); two values are a choice.
      // Titles that differ only in case are the same one: the tracker's spelling.
      const emptyLocal = lk === '' || (f === 'state' && lk === 'open') || (f === 'title' && lk.toLowerCase() === rk.toLowerCase())
      out[f] = emptyLocal ? 'take' : rk === '' ? 'local' : 'conflict'
    } else out[f] = lk === bl ? 'take' : rk === br ? 'local' : 'conflict'
  }
  return out
}

/** The base after `states`: agreements recorded; a first difference is marked, so it is asked about until settled. */
export function nextBase(e: MilestoneEntry, states: MilestoneStates): MilestoneEntry['base'] {
  const base = { local: { ...e.base.local }, remote: { ...e.base.remote } }
  for (const f of MILESTONE_FIELDS) {
    const rk = keyOf(e.values[f])
    if (states[f] === 'same' || states[f] === 'take') {
      base.local[f] = rk
      base.remote[f] = rk
    } else if (base.local[f] === undefined || base.remote[f] === undefined) {
      base.local[f] = UNSEEN
      base.remote[f] = states[f] === 'local' ? rk : UNSEEN
    }
  }
  return base
}

/** The person kept the milestone's own value: it stays in GameGrid until the tracker changes again. */
export const keepMine = (e: MilestoneEntry, f: MilestoneField): MilestoneEntry['base'] => ({
  local: { ...e.base.local, [f]: UNSEEN },
  remote: { ...e.base.remote, [f]: keyOf(e.values[f]) },
})
