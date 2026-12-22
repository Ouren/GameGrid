/**
 * Process-wide tracker registry, kept on globalThis so Next.js route/action bundles share one map.
 * Any tracker (GitHub, GitLab, Forgejo, Gitea, or a test fake) registers its descriptor, provider,
 * optional writer, and account loader here.
 */
import { BUILT_IN_DESCRIPTORS, type RemoteRef, type TrackerDescriptor, type TrackerKind } from './tracker'
import type { BrokerAccount, TaskProvider, TaskWriter } from './types'

export interface RegisteredTracker {
  descriptor: TrackerDescriptor
  provider: TaskProvider
  writer?: TaskWriter
  accounts?: () => Promise<BrokerAccount[]>
}

interface RegistrySlot {
  trackers: Map<TrackerKind, RegisteredTracker>
  descriptors: Map<TrackerKind, TrackerDescriptor>
}

const G = globalThis as unknown as { __ggTrackerRegistry?: RegistrySlot }

function slot(): RegistrySlot {
  if (!G.__ggTrackerRegistry) {
    G.__ggTrackerRegistry = {
      trackers: new Map(),
      descriptors: new Map(Object.entries(BUILT_IN_DESCRIPTORS)),
    }
  }
  return G.__ggTrackerRegistry
}

/** Registers a live tracker implementation. Throws on duplicate kind unless `replace: true`. */
export function registerTracker(entry: RegisteredTracker, opts: { replace?: boolean } = {}): void {
  const s = slot()
  const kind = entry.descriptor.kind
  if (!opts.replace && s.trackers.has(kind)) {
    throw new Error(`Tracker "${kind}" is already registered`)
  }
  s.trackers.set(kind, entry)
  s.descriptors.set(kind, entry.descriptor)
}

/** Removes a live tracker implementation (keeps built-in descriptors intact). */
export function unregisterTracker(kind: TrackerKind): void {
  const s = slot()
  s.trackers.delete(kind)
  if (kind in BUILT_IN_DESCRIPTORS) s.descriptors.set(kind, BUILT_IN_DESCRIPTORS[kind])
  else s.descriptors.delete(kind)
}

/** Returns the live registered tracker for `kind`, or null if unavailable. */
export function trackerFor(kind: TrackerKind): RegisteredTracker | null {
  return slot().trackers.get(kind) ?? null
}

/** Returns the descriptor for `kind` (registered or built-in), or null if completely unknown. */
export function descriptorFor(kind: TrackerKind): TrackerDescriptor | null {
  const s = slot()
  return s.trackers.get(kind)?.descriptor ?? s.descriptors.get(kind) ?? null
}

/** Lists all currently registered live trackers' descriptors. */
export function listTrackers(): TrackerDescriptor[] {
  return [...slot().trackers.values()].map((t) => t.descriptor)
}

/** Lists all currently registered live tracker entries (for cross-tracker account aggregation). */
export function listRegisteredTrackers(): RegisteredTracker[] {
  return [...slot().trackers.values()]
}

/** Parses an item reference against every registered tracker (never guesses unknown hosts). */
export function parseAnyRef(input: string, containers?: readonly string[], baseUrl?: string): { kind: TrackerKind; ref: RemoteRef } | null {
  for (const t of slot().trackers.values()) {
    const ref = t.descriptor.parseRef(input, containers, baseUrl)
    if (ref) return { kind: t.descriptor.kind, ref }
  }
  return null
}

/** Resets the registry to its clean initial state (tests only). */
export function resetTrackersForTests(): void {
  G.__ggTrackerRegistry = {
    trackers: new Map(),
    descriptors: new Map(Object.entries(BUILT_IN_DESCRIPTORS)),
  }
}
