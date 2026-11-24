/**
 * Runtime state, kept on globalThis so every bundle in the Next.js server sees the same one
 * (Payload init and each route handler may load their own copy of a module). This file stays
 * light on purpose: the /runtime/status route imports it without pulling in analysis or sharp.
 */
import type { Payload } from 'payload'

import type { AnalysisDeps } from '../analysis/types'
import type { Indexer, ReconcileReport } from '../indexer'

export type SourceState = 'starting' | 'watching' | 'offline' | 'error'

export interface SourceStatus {
  id: string
  state: SourceState
  lastReconcile?: ReconcileReport
  /** Files being analyzed after the last scan; 0 when idle. */
  pendingAnalysis: number
}

export interface RuntimeStatus {
  sources: SourceStatus[]
}

export interface SourceEntry {
  status: SourceStatus
  indexer?: Indexer
  stop(): Promise<void>
}

export interface Runtime {
  payload: Payload
  entries: Map<string, SourceEntry>
  /** Missing when no cache folder is configured: scanning still works, analysis is skipped. */
  analysis?: AnalysisDeps
}

const G = globalThis as unknown as { __ggRuntime?: Runtime }

export const getRuntime = (): Runtime | undefined => G.__ggRuntime
export const setRuntime = (rt: Runtime | undefined): void => {
  G.__ggRuntime = rt
}

/** What the runtime is doing now. Only ids, states and counts: no paths, nothing from the OS. */
export function getRuntimeStatus(): RuntimeStatus {
  const rt = G.__ggRuntime
  const sources = rt ? [...rt.entries.values()].map((e) => ({ ...e.status })) : []
  return { sources: sources.sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id)) }
}
