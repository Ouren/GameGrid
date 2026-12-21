/**
 * Append-only audited action log for Scoped Agent Writes (MCP Phase 2).
 * Lives under `src/storage/` to honor `check-fs-boundary`.
 * Stored at `<userData>/agent-audit-log.jsonl`, capped at 1,000 entries.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { resolveUserDataDir } from './setupState'

export const AGENT_AUDIT_LOG_FILE = 'agent-audit-log.jsonl'
export const MAX_AGENT_AUDIT_ENTRIES = 1000

export type AgentAuditActionKind = 'add-tag' | 'create-review-queue' | 'ship-gate-report'

export interface AgentAuditEntry {
  id: string
  at: string
  action: AgentAuditActionKind
  summary: string
  params: Record<string, unknown>
  undoData: Record<string, unknown> | null
  undoneAt?: string
}

export function agentAuditLogPath(userDataDir?: string): string {
  const dir = resolveUserDataDir(userDataDir)
  return dir ? path.join(dir, AGENT_AUDIT_LOG_FILE) : ''
}

function readAll(userDataDir?: string): AgentAuditEntry[] {
  const file = agentAuditLogPath(userDataDir)
  if (!file || !fs.existsSync(file)) return []
  try {
    const raw = fs.readFileSync(file, 'utf8')
    const out: AgentAuditEntry[] = []
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed) as Partial<AgentAuditEntry>
        if (typeof parsed.id === 'string' && typeof parsed.at === 'string' && typeof parsed.action === 'string') {
          out.push({
            id: parsed.id,
            at: parsed.at,
            action: parsed.action as AgentAuditActionKind,
            summary: typeof parsed.summary === 'string' ? parsed.summary : parsed.action,
            params: parsed.params && typeof parsed.params === 'object' ? parsed.params : {},
            undoData: parsed.undoData && typeof parsed.undoData === 'object' ? parsed.undoData : null,
            ...(typeof parsed.undoneAt === 'string' ? { undoneAt: parsed.undoneAt } : {}),
          })
        }
      } catch {
        // skip corrupt lines
      }
    }
    return out
  } catch {
    return []
  }
}

function writeAll(entries: readonly AgentAuditEntry[], userDataDir?: string): boolean {
  const file = agentAuditLogPath(userDataDir)
  if (!file) return false
  const dir = path.dirname(file)
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  const capped = entries.length > MAX_AGENT_AUDIT_ENTRIES ? entries.slice(-MAX_AGENT_AUDIT_ENTRIES) : entries
  const content = capped.map((e) => JSON.stringify(e)).join('\n') + (capped.length ? '\n' : '')
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(tmp, content, 'utf8')
    try {
      fs.renameSync(tmp, file)
    } catch {
      fs.writeFileSync(file, content, 'utf8')
    }
    return true
  } catch {
    return false
  } finally {
    try {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true })
    } catch {
      // ignore
    }
  }
}

export function appendAgentAuditEntry(
  input: {
    action: AgentAuditActionKind
    summary: string
    params: Record<string, unknown>
    undoData: Record<string, unknown> | null
  },
  userDataDir?: string,
): AgentAuditEntry {
  const entry: AgentAuditEntry = {
    id: `act_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`,
    at: new Date().toISOString(),
    action: input.action,
    summary: input.summary.slice(0, 240),
    params: input.params,
    undoData: input.undoData,
  }
  const all = readAll(userDataDir)
  all.push(entry)
  writeAll(all, userDataDir)
  return entry
}

export function listAgentAuditEntries(limit = 50, userDataDir?: string): AgentAuditEntry[] {
  const capped = Math.max(1, Math.min(200, Math.floor(limit)))
  return readAll(userDataDir).slice(-capped).reverse()
}

export function getAgentAuditEntry(id: string, userDataDir?: string): AgentAuditEntry | null {
  return readAll(userDataDir).find((e) => e.id === id) ?? null
}

export function markAgentAuditUndone(id: string, userDataDir?: string): AgentAuditEntry | null {
  const all = readAll(userDataDir)
  const hit = all.find((e) => e.id === id)
  if (!hit) return null
  hit.undoneAt = new Date().toISOString()
  writeAll(all, userDataDir)
  return hit
}
