/**
 * Runtime state, kept on globalThis so every bundle in the Next.js server sees the same one
 * (Payload init and each route handler may load their own copy of a module). This file stays
 * light on purpose: the /runtime/status route imports it without pulling in analysis or sharp.
 */
import type { Payload } from 'payload'

import type { AnalysisDeps } from '../analysis/types'
import type { Indexer, ReconcileReport } from '../indexer'

export type SourceState = 'starting' | 'watching' | 'offline' | 'error'
export type SourcePhase = 'idle' | 'scanning' | 'analyzing'

export interface SourceStatus {
  id: string
  state: SourceState
  lastReconcile?: ReconcileReport
  /**
   * Moves to a new, higher number after each scan that changed the index, and never otherwise; 0 until one has.
   * To ask "has anything changed since I looked?", compare this: two reports can be equal in every field.
   */
  revision: number
  /** Files still waiting to be analyzed after the last scan; 0 when idle. */
  pendingAnalysis: number
  phase: SourcePhase
  /** Entries walked so far in the current (or last) scan. */
  filesSeen: number
  /** Files known from the previous scan; null until there is one (a first scan). */
  filesTotal: number | null
  /** Analysis progress for the current pass: done of total. */
  analysisDone: number
  analysisTotal: number
  /** Local git state of this source (src/git). */
  git: { repo: boolean; lastScanAt?: string; error?: string }
}

export interface RuntimeStatus {
  sources: SourceStatus[]
}

export interface SourceEntry {
  status: SourceStatus
  indexer?: Indexer
  reanalyze?: () => void
  stop(): Promise<void>
}

export interface Runtime {
  payload: Payload
  entries: Map<string, SourceEntry>
  /** Missing when no cache folder is configured: scanning still works, analysis is skipped. */
  analysis?: AnalysisDeps
  /** Folder-source changes being applied, in order (see scheduleSourceChange). */
  sourceChanges?: Promise<unknown>
  /** Stops the job-queue status feed. */
  stopQueueFeed?: () => void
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

/**
 * Starts a scan of one source now. null = no such source; started=false = a scan is already running
 * (or the source cannot scan, e.g. its settings are invalid).
 */
export function rescanSource(id: string): { started: boolean } | null {
  const entry = getRuntime()?.entries.get(id)
  if (!entry) return null
  if (!entry.indexer || entry.status.phase === 'scanning' || entry.status.state === 'error') return { started: false }
  entry.status.phase = 'scanning'
  entry.indexer.reconcile().catch(() => undefined) // failures show up as source states, never as a crash
  return { started: true }
}

/** Queues a full analysis pass on every running source (e.g. after clearing derived cache). */
export function reanalyzeAllSources(): number {
  const rt = G.__ggRuntime
  if (!rt) return 0
  let started = 0
  for (const entry of rt.entries.values()) {
    if (!entry.reanalyze) continue
    entry.reanalyze()
    started++
  }
  return started
}
