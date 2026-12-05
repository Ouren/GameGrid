/**
 * The running task-sync pieces, kept on globalThis like the other runtime state so every bundle
 * sees one set. Registers the active provider/writer into the tracker registry so callers resolve
 * trackers by kind rather than assuming GitHub. Server only.
 */
import { registerTracker, trackerFor, unregisterTracker, type RegisteredTracker } from '../providers/registry'
import { describeTracker, type TrackerKind } from '../providers/tracker'
import type { BrokerAccount, TaskProvider, TaskWriter } from '../providers/types'
import type { TaskSyncScheduler } from './scheduler'

export interface TaskSyncRuntime {
  provider: TaskProvider
  accounts: () => Promise<BrokerAccount[]>
  scheduler?: TaskSyncScheduler
  /** The tracker's writer, over main's (design revision 7): absent where this copy can't write. */
  writer?: TaskWriter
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
