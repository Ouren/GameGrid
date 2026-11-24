/**
 * In-process event bus for live updates (backlog B7). The runtime publishes; the
 * /runtime/events route subscribes. Kept on globalThis (one bus per server, whichever bundle loads
 * this file) and light on purpose: no payload, no analysis, no sharp in here.
 *
 * Payloads carry ids and root-relative paths only: never an absolute path.
 */

export type RuntimeEventName = 'fileAdded' | 'fileChanged' | 'fileRemoved' | 'fileMoved' | 'analysisDone' | 'sourceStatus' | 'queueStatus'

export interface RuntimeEvent {
  name: RuntimeEventName
  /** Always has `sourceId` ('*' for events about the whole job queue). File events also have `fileId` and `relPath`. */
  data: { sourceId: string } & Record<string, unknown>
}

type Listener = (e: RuntimeEvent) => void
const G = globalThis as unknown as { __ggEvents?: Set<Listener> }
const listeners = (): Set<Listener> => (G.__ggEvents ??= new Set())

export function publishRuntimeEvent(e: RuntimeEvent): void {
  for (const cb of [...listeners()]) {
    try {
      cb(e)
    } catch {
      // one broken subscriber must not affect the indexer or the others
    }
  }
}

/** Returns the unsubscribe function. */
export function subscribeRuntimeEvents(cb: Listener): () => void {
  listeners().add(cb)
  return () => void listeners().delete(cb)
}

export const runtimeSubscriberCount = (): number => listeners().size
