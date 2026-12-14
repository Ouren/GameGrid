/**
 * The audit framework's shapes (docs/contracts/naming-and-audits.md §6). Browser-safe: types only.
 * An audit answers one question about a project from what is already indexed. It reports and
 * suggests; it never changes a file.
 */
import type { Payload } from 'payload'
import type { z } from 'zod'

export const AUDIT_SEVERITIES = ['error', 'warning', 'info'] as const
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number]

export interface Finding {
  /** Absent for findings about a folder or the whole project; those cannot be waived. */
  fileId?: number
  /** The folder source `path` is relative to. */
  sourceId?: string
  /** Relative to the source root, or '.' for the root. Never absolute. */
  path: string
  severity: AuditSeverity
  code: string
  message: string
  suggestion?: string
  data?: Record<string, unknown>
}

export type FindingState = 'new' | 'still' | 'fixed'
export type RunFinding = Finding & { state: FindingState }
export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
export type Counts = Record<AuditSeverity, number>

export interface RunSummary {
  id: number
  auditId: string
  status: RunStatus
  startedAt: string
  finishedAt: string | null
  counts: Counts
  truncated: boolean
  /** The project's folders changed after this run: its findings may be out of date. */
  stale: boolean
  error: string | null
}

export interface RunPage {
  run: RunSummary
  findings: RunFinding[]
  nextCursor: string | null
  /** How many stored findings are hidden by a waiver. */
  waived: number
}

export interface AuditListEntry {
  id: string
  title: string
  question: string
  cheap: boolean
  afterScan: boolean
  lastRun: RunSummary | null
}

export interface AuditFile {
  id: number
  sourceId: string
  relPath: string
  class: string
  /** The file's `assetType` (the key of `budgets.byAssetType` overrides). `run.ts` always fills it in. */
  assetType?: string
  size: number
  mtimeMs: number
  checksum: string | null
}

export interface AuditSource {
  id: string
  name: string
  /** Where the root is on this computer, for lengths and for exports that ask for it. May be ''. */
  rootPath: string
}

export interface AuditContext<P = unknown> {
  payload: Payload
  projectId: number
  /** `projects.settings`. */
  settings: Record<string, unknown>
  sources: AuditSource[]
  /** The project's files that are on disk. Loaded once per run. */
  files(): Promise<AuditFile[]>
  params: P
  signal: AbortSignal
}

export interface Audit<P = unknown> {
  id: string
  title: string
  question: string
  /** Quick enough to run after every scan. */
  cheap: boolean
  params: z.ZodType<P>
  run(ctx: AuditContext<P>): AsyncIterable<Finding>
}
