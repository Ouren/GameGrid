/**
 * The field-level three-way merge for two-way sync (docs/integrations/github-two-way-sync.md §5.4).
 *
 * Pure: no database, no network, nothing sent. The pass and the sender call it with, per field:
 *  - the base: what both sides last agreed on;
 *  - GameGrid's value and GitHub's value;
 *  - whether GameGrid really changed the field: a person's change-log entry after the base was
 *    set (§2.3). A difference from the base with no such entry is never a local change; it is
 *    repaired (§5.1).
 *
 * Lead's rule:
 *  - A conflict is the same field changed on both sides, differently, since the last successful
 *    sync. It is never resolved here, and neither side is touched.
 *  - Sets never conflict. Compared per element against one base, each side can only keep or
 *    remove an element that is in the base, and only keep or add one that isn't.
 */

export type ScalarMerge<T> =
  /** Neither side changed. */
  | { kind: 'none' }
  /** Only GitHub changed: take its value on the task (the base moves to it). */
  | { kind: 'take-remote'; value: T }
  /** Only GameGrid changed: this value is what an approved row sends. */
  | { kind: 'send'; value: T }
  /** Both changed to the same value: nothing to send; the base moves. */
  | { kind: 'agree'; value: T }
  /** The task differs from the base with no local change behind it: set it back to the base. Never sent. */
  | { kind: 'repair'; value: T }
  /** Both changed, differently: wait for the person. Nothing is written on either side. */
  | { kind: 'conflict'; base: T; local: T; remote: T }

export interface ScalarInput<T> {
  base: T
  local: T
  remote: T
  /** A person's change-log entry for this field after the base was set. */
  localChanged: boolean
}

/** Deep equality for the JSON-shaped values task fields hold. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const bb = b as unknown[]
    return a.length === bb.length && a.every((v, i) => sameValue(v, bb[i]))
  }
  const ka = Object.keys(a as object).sort()
  const kb = Object.keys(b as object).sort()
  return sameValue(ka, kb) && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

export function mergeScalar<T>(input: ScalarInput<T>, eq: (a: T, b: T) => boolean = sameValue): ScalarMerge<T> {
  const { base, local, remote } = input
  const remoteChanged = !eq(remote, base)
  // A change and a change back is no change.
  const localChanged = input.localChanged && !eq(local, base)
  if (!localChanged) {
    if (remoteChanged) return { kind: 'take-remote', value: remote }
    // The task drifted from the base with nothing behind it (a crash mid-write, say): set it back.
    if (!eq(local, base)) return { kind: 'repair', value: base }
    return { kind: 'none' }
  }
  if (!remoteChanged) return { kind: 'send', value: local }
  if (eq(local, remote)) return { kind: 'agree', value: local }
  return { kind: 'conflict', base, local, remote }
}

export interface SetMerge {
  /** The merged set, in a stable order: GitHub's order first, then GameGrid's new elements. */
  value: string[]
  /** Elements GitHub doesn't have that the merged set has: sent as adds. */
  add: string[]
  /** Elements GitHub has that the merged set doesn't: sent as removes. */
  remove: string[]
  /** The task needs updating: the merged set differs from GameGrid's. */
  localDiffers: boolean
}

export interface SetInput {
  base: readonly string[]
  local: readonly string[]
  remote: readonly string[]
  /** As for scalars: without a person's change, GameGrid's set counts as the base (repaired). */
  localChanged: boolean
  /** How two elements are the same one: GitHub label names and logins ignore case. */
  key?: (element: string) => string
}

const caseless = (s: string) => s.toLowerCase()

/**
 * Per element:
 *  - one in the base stays only if both sides kept it;
 *  - one not in the base is added if either side added it.
 * GitHub's spelling wins for an element both have.
 */
export function mergeSet(input: SetInput): SetMerge {
  const key = input.key ?? caseless
  const index = (xs: readonly string[]) => {
    const m = new Map<string, string>()
    for (const x of xs) if (!m.has(key(x))) m.set(key(x), x)
    return m
  }
  const base = index(input.base)
  const remote = index(input.remote)
  const local = input.localChanged ? index(input.local) : base
  const merged = new Map<string, string>()
  for (const [k, v] of remote) {
    const removedHere = base.has(k) && !local.has(k)
    if (!removedHere) merged.set(k, v)
  }
  for (const [k, v] of local) {
    if (merged.has(k)) continue
    const removedThere = base.has(k) && !remote.has(k)
    if (!removedThere) merged.set(k, v)
  }
  const value = [...merged.values()]
  const add = [...merged.keys()].filter((k) => !remote.has(k)).map((k) => merged.get(k)!)
  const remove = [...remote.keys()].filter((k) => !merged.has(k)).map((k) => remote.get(k)!)
  const localNow = index(input.local)
  const localDiffers = localNow.size !== merged.size || [...merged.keys()].some((k) => !localNow.has(k))
  return { value, add, remove, localDiffers }
}
