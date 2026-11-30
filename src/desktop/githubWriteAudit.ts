/**
 * Main's log of GitHub writes (docs/integrations/github-two-way-sync.md §7.4): JSON lines in
 * userData, an intent before each send and a result after it, flushed, capped and rotated once.
 * A line has only the fields below, so no token, title or body can reach it. `append` throws when
 * the line can't be written; the writer then refuses to send. Append-only is a convention (§7.0).
 */
import path from 'node:path'

export const AUDIT_FILE = 'github-write-audit.jsonl'
export const AUDIT_MAX_BYTES = 2 * 1024 * 1024

/** The file operations needed, injected by the main process (as StoreFs is). */
export interface AuditFs {
  appendFileSync(file: string, data: string, options?: { mode?: number }): void
  readFileSync(file: string): Buffer
  existsSync(file: string): boolean
  renameSync(from: string, to: string): void
  rmSync(file: string, options?: { force?: boolean }): void
  flushFileSync?(file: string): void
}

export interface AuditLine {
  phase: 'intent' | 'result'
  time: string
  op: string
  repoId: number
  number: number | null
  accountUserId: number
  argsHash: string
  approvalId: string
  key: string
  status: string
  /** Non-text results: ids and structured values. */
  applied?: { number?: number; state?: string; milestone?: number | null; labels?: string[]; assignees?: string[]; unverified?: boolean }
}

export function createWriteAudit(dir: string, io: AuditFs, opts: { maxBytes?: number } = {}) {
  const file = path.join(dir, AUDIT_FILE)
  const maxBytes = opts.maxBytes ?? AUDIT_MAX_BYTES
  return {
    file,
    append(line: AuditLine): void {
      // Picked by name, so nothing else a caller holds can be written.
      const { phase, time, op, repoId, number, accountUserId, argsHash, approvalId, key, status } = line
      const a = line.applied
      const applied = a && { number: a.number, state: a.state, milestone: a.milestone, labels: a.labels, assignees: a.assignees, unverified: a.unverified }
      const text = `${JSON.stringify({ phase, time, op, repoId, number, accountUserId, argsHash, approvalId, key, status, applied })}\n`
      const size = io.existsSync(file) ? io.readFileSync(file).length : 0
      if (size > 0 && size + Buffer.byteLength(text) > maxBytes) {
        io.rmSync(`${file}.1`, { force: true })
        io.renameSync(file, `${file}.1`)
      }
      io.appendFileSync(file, text, { mode: 0o600 })
      io.flushFileSync?.(file)
    },
  }
}

export type WriteAudit = ReturnType<typeof createWriteAudit>
