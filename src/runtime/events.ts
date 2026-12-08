/**
 * In-process event bus for live updates (backlog B7). The runtime publishes; the
 * /runtime/events route subscribes. Kept on globalThis (one bus per server, whichever bundle loads
 * this file) and light on purpose: no payload, no analysis, no sharp in here.
 *
 * Payloads carry ids and root-relative paths only: never an absolute path.
 */

import type { SourceStatus } from './state'

export type RuntimeEventName = 'fileAdded' | 'fileChanged' | 'fileRemoved' | 'fileMoved' | 'analysisDone' | 'sourceStatus' | 'queueStatus' | 'taskSync'

export interface RuntimeEvent {
  name: RuntimeEventName
  /**
   * Always has `sourceId` ('*' for events about the whole job queue or about tasks). File events also have `fileId`
   * and `relPath`; `taskSync` has only `projectId` besides: never a URL, a title, a body or a token.
   */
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

/**
 * A source's status as the stream carries it: state, phase and the numeric progress counts. Never the last scan's
 * report: its unreadable folder paths stay on GET /runtime/status, which the client reads when a scan completes.
 */
export function sourceStatusEventData(id: string, s: Pick<SourceStatus, 'state' | 'phase' | 'pendingAnalysis' | 'filesSeen' | 'filesTotal' | 'analysisDone' | 'analysisTotal' | 'revision'>): RuntimeEvent['data'] {
  return {
    sourceId: id,
    state: s.state,
    phase: s.phase,
    pendingAnalysis: s.pendingAnalysis,
    filesSeen: s.filesSeen,
    filesTotal: s.filesTotal,
    analysisDone: s.analysisDone,
    analysisTotal: s.analysisTotal,
    revision: s.revision,
  }
}

/** Something about a project's linked tasks changed (a sync, a link, an unlink): the shell's sync summary reads again. */
export function publishTaskSync(projectId: number): void {
  if (!Number.isInteger(projectId) || projectId <= 0) return
  publishRuntimeEvent({ name: 'taskSync', data: { sourceId: '*', projectId } })
}
