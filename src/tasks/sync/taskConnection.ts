/**
 * Deep Task Connection module: owns per-connection `providerConfig` updates (including bounded
 * `dismissedAutoImport` tracking so unlinked or deleted Tasks are never resurrected by automatic
 * import), unified health/open-importable queries shared by the sidebar summary and sync routes,
 * and serialized execution of imports alongside the sync scheduler. Server only.
 */
import { sql } from 'drizzle-orm'
import type { Payload, PayloadRequest } from 'payload'

import { rowReader } from '../../lib/pagedRows'
import { inTransaction } from '../../model/tx'
import { getTaskSyncRuntime } from './runtime'

export type ConnectionAttention = 'needs-signin' | 'paused' | 'error'

export const AUTO_IMPORT_DISMISSED_MAX = 2000
const IMPORT_MAX = 500

const COLLECTIONS = { connections: 'task-connections', items: 'remote-items', links: 'task-links' } as const

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Reads the bounded set of `remoteId`s dismissed from automatic import on `conn`. */
export function dismissedAutoImportOf(conn: Record<string, unknown>): Set<string> {
  const cfg = conn.providerConfig
  if (!isObj(cfg)) return new Set()
  const raw = cfg.dismissedAutoImport
  if (!Array.isArray(raw)) return new Set()
  return new Set(raw.filter((x): x is string => typeof x === 'string' && x.length > 0))
}

/**
 * Re-reads `providerConfig` inside the caller's transaction, merges `patch`, and writes it back
 * so concurrent updates to `autoImport` or `dismissedAutoImport` never clobber one another.
 */
export async function updateProviderConfigTx(
  payload: Payload,
  req: PayloadRequest,
  connectionId: number,
  updater: (prev: Record<string, unknown>) => Record<string, unknown> | null,
): Promise<boolean> {
  const doc = (await payload
    .findByID({ collection: COLLECTIONS.connections as never, id: connectionId, depth: 0, req })
    .catch(() => null)) as unknown as Record<string, unknown> | null
  if (!doc) return false
  const prev = isObj(doc.providerConfig) ? doc.providerConfig : {}
  const next = updater(prev)
  if (!next) return false
  await payload.update({
    collection: COLLECTIONS.connections as never,
    id: connectionId,
    data: { providerConfig: next } as never,
    depth: 0,
    req,
  })
  return true
}

/** Records `remoteIds` as dismissed from automatic import on unlink or linked-task deletion. */
export async function recordAutoImportDismissal(
  payload: Payload,
  req: PayloadRequest,
  connectionId: number,
  remoteIds: readonly string[],
): Promise<void> {
  const clean = remoteIds.map((r) => String(r).trim()).filter(Boolean)
  if (!clean.length) return
  await updateProviderConfigTx(payload, req, connectionId, (prev) => {
    const existing = Array.isArray(prev.dismissedAutoImport)
      ? prev.dismissedAutoImport.filter((x): x is string => typeof x === 'string' && x.length > 0)
      : []
    const seen = new Set(existing)
    let changed = false
    for (const id of clean) {
      if (!seen.has(id)) {
        seen.add(id)
        existing.push(id)
        changed = true
      }
    }
    if (!changed) return null
    const bounded = existing.length > AUTO_IMPORT_DISMISSED_MAX ? existing.slice(-AUTO_IMPORT_DISMISSED_MAX) : existing
    return { ...prev, dismissedAutoImport: bounded }
  })
}

/** Removes `remoteIds` from automatic-import dismissal when a user explicitly links or imports them. */
export async function clearAutoImportDismissal(
  payload: Payload,
  req: PayloadRequest,
  connectionId: number,
  remoteIds: readonly string[],
): Promise<void> {
  const drop = new Set(remoteIds.map((r) => String(r).trim()).filter(Boolean))
  if (!drop.size) return
  await updateProviderConfigTx(payload, req, connectionId, (prev) => {
    const existing = Array.isArray(prev.dismissedAutoImport)
      ? prev.dismissedAutoImport.filter((x): x is string => typeof x === 'string' && x.length > 0)
      : []
    const filtered = existing.filter((id) => !drop.has(id))
    if (filtered.length === existing.length) return null
    return { ...prev, dismissedAutoImport: filtered }
  })
}

/** Runs `fn` through the active sync scheduler's serial queue so imports never race background syncs. */
export async function runSerializedWithSync<T>(fn: () => Promise<T>): Promise<T> {
  const scheduler = getTaskSyncRuntime()?.scheduler
  return scheduler ? scheduler.runSerialized(fn) : fn()
}

/**
 * Unified query for a project's connection attention state and unlinked open remote issues ready
 * to import (shared between the sidebar sync summary and Task Connection invariants).
 */
export async function projectHealthAndImportable(
  payload: Payload,
  project: number,
): Promise<{ importable: number; attention: ConnectionAttention | null }> {
  const db = rowReader(payload)
  const conns = await db.all<{ state: string | null }>(
    sql`SELECT state FROM task_connections WHERE project_id = ${project}`,
  )
  if (!conns.length) return { importable: 0, attention: null }
  let attention: ConnectionAttention | null = null
  for (const c of conns) {
    if (c.state === 'needs-signin') {
      attention = 'needs-signin'
      break
    }
    if (c.state === 'paused') attention = 'paused'
    else if (c.state === 'error' && !attention) attention = 'error'
  }
  const [row] = await db.all<{ n: number }>(
    sql`SELECT count(*) AS n
      FROM remote_items r
      JOIN task_connections c ON c.id = r.connection_id
      WHERE c.project_id = ${project}
        AND r.kind = 'issue'
        AND r.state = 'open'
        AND coalesce(r.missing, 0) = 0
        AND NOT EXISTS (SELECT 1 FROM task_links l WHERE l.remote_item_id = r.id)`,
  )
  return { importable: Math.min(Number(row?.n ?? 0), IMPORT_MAX), attention }
}

/** Atomically clears dismissed ids for a connection in its own transaction (best-effort after manual import). */
export async function clearDismissedInTx(payload: Payload, connectionId: number, remoteIds: readonly string[]): Promise<void> {
  if (!remoteIds.length) return
  await inTransaction(payload, (req) => clearAutoImportDismissal(payload, req, connectionId, remoteIds))
}
