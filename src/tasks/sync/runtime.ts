/**
 * The running task-sync pieces, kept on globalThis like the other runtime state so every bundle
 * sees one set. Step S4 installs the real ones (the Czar's broker, the shared budget, a started
 * scheduler); tests install fakes. Until then the GitHub-facing routes answer 503. Server only.
 */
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
  G.__ggTaskSync?.scheduler?.stop()
  G.__ggTaskSync = rt
}

export const getTaskSyncRuntime = (): TaskSyncRuntime | undefined => G.__ggTaskSync
