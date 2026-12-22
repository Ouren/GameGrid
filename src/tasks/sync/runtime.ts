/**
 * The running task-sync pieces, kept on globalThis like the other runtime state so every bundle
 * sees one set. Registers the active provider/writer into the tracker registry so callers resolve
 * trackers by kind rather than assuming GitHub. Server only.
 */
import { listRegisteredTrackers, registerTracker, trackerFor, unregisterTracker, type RegisteredTracker } from '../providers/registry'
import { describeTracker, type TrackerDescriptor, type TrackerKind } from '../providers/tracker'
import type { BrokerAccount, TaskProvider, TaskWriter } from '../providers/types'
import type { TaskSyncScheduler } from './scheduler'

export interface TaskSyncRuntime {
  provider: TaskProvider
  accounts: () => Promise<BrokerAccount[]>
  scheduler?: TaskSyncScheduler
  /** The tracker's writer, over main's (design revision 7): absent where this copy can't write. */
  writer?: TaskWriter
}

export interface ResolvedTrackerRuntime {
  descriptor: TrackerDescriptor
  provider: TaskProvider
  writer?: TaskWriter
  accounts: () => Promise<BrokerAccount[]>
  scheduler?: TaskSyncScheduler
}

const G = globalThis as unknown as { __ggTaskSync?: TaskSyncRuntime }

export function setTaskSyncRuntime(rt: TaskSyncRuntime | undefined): void {
  const prev = G.__ggTaskSync
  prev?.scheduler?.stop()
  if (prev) unregisterTracker(prev.provider.id)
  G.__ggTaskSync = rt
  if (rt) {
    const descriptor = rt.provider.describe?.() ?? describeTracker(rt.provider.id)
    registerTracker({ descriptor, provider: rt.provider, writer: rt.writer, accounts: rt.accounts }, { replace: true })
  }
}

export const getTaskSyncRuntime = (): TaskSyncRuntime | undefined => G.__ggTaskSync

/** Resolves a registered tracker by kind (defaults to the active runtime's kind if omitted). */
export function getTrackerRuntime(kind?: TrackerKind): RegisteredTracker | null {
  if (kind) return trackerFor(kind)
  const rt = G.__ggTaskSync
  if (!rt) return null
  return trackerFor(rt.provider.id)
}

/**
 * Resolves the runtime for a connection document or explicit tracker kind.
 * Never silently falls back to a different provider (e.g. never routes `'linear'` to `'github'`).
 */
export function resolveConnectionRuntime(
  conn: Record<string, unknown> | string | null | undefined,
): ResolvedTrackerRuntime | null {
  const kind =
    typeof conn === 'string'
      ? conn || undefined
      : typeof conn?.provider === 'string' && conn.provider
        ? conn.provider
        : undefined
  const reg = getTrackerRuntime(kind)
  const rt = G.__ggTaskSync
  if (reg) {
    return {
      descriptor: reg.descriptor,
      provider: reg.provider,
      writer: reg.writer,
      accounts: reg.accounts ?? (rt && rt.provider.id === reg.descriptor.kind ? rt.accounts : async () => []),
      scheduler: rt?.scheduler,
    }
  }
  if (rt && (!kind || rt.provider.id === kind)) {
    return {
      descriptor: rt.provider.describe?.() ?? describeTracker(rt.provider.id),
      provider: rt.provider,
      writer: rt.writer,
      accounts: rt.accounts,
      scheduler: rt.scheduler,
    }
  }
  return null
}

/** Unified tracker runtime port aggregating all registered trackers over `providers/registry.ts`. */
export interface TrackerRuntimePort {
  resolve(connOrKind?: Record<string, unknown> | string | null): ResolvedTrackerRuntime | null
  allAccounts(): Promise<BrokerAccount[]>
  readonly scheduler?: TaskSyncScheduler
}

/** Returns the default process tracker runtime port backed by `providers/registry.ts`. */
export function getDefaultTrackerRuntime(): TrackerRuntimePort {
  return {
    resolve: (connOrKind) => resolveConnectionRuntime(connOrKind),
    async allAccounts(): Promise<BrokerAccount[]> {
      const out: BrokerAccount[] = []
      const seen = new Set<string>()
      const entries = listRegisteredTrackers()
      const lists = await Promise.all(
        entries.map(async (entry) => {
          const fn = entry.accounts ?? (G.__ggTaskSync?.provider.id === entry.descriptor.kind ? G.__ggTaskSync.accounts : undefined)
          if (!fn) return []
          return fn().catch(() => [] as BrokerAccount[])
        }),
      )
      for (const list of lists) {
        for (const acc of list) {
          const key = `${acc.kind}:${acc.accountId}`
          if (seen.has(key)) continue
          seen.add(key)
          out.push(acc)
        }
      }
      return out
    },
    get scheduler() {
      return G.__ggTaskSync?.scheduler
    },
  }
}
