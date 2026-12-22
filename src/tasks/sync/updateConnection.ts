/**
 * Deep Task Connection update orchestration: persists `autoImport`, `pollSec`, and `loginMap`
 * transactionally BEFORE repo/grant mutations so no racing scheduler tick sees new repos with
 * stale `autoImport`, updates grants safely for the connection's own tracker, then syncs added
 * repos or imports existing issues when `autoImport` is enabled. Kept separate from leaf
 * `taskConnection.ts` so `TaskCollections.ts` -> `hooks.ts` never enters an import cycle with `engine.ts`.
 */
import type { Payload } from 'payload'

import { inTransaction } from '../../model/tx'
import { ProviderError } from '../providers/types'
import {
  COLLECTIONS,
  SyncError,
  importItems,
  reposOf,
  setRepos,
  syncConnection,
  type AutoImportMode,
  type ConnectionRepo,
  type SyncResult,
} from './engine'
import { forgetLogins } from './forget'
import { resolveConnectionRuntime } from './runtime'
import { runSerializedWithSync, updateProviderConfigTx } from './taskConnection'
import { grantAdded, revokeFor, setEdits, writability, type WriteDeps } from './writes'

type Doc = Record<string, unknown> & { id: number }

/**
 * The read after a save that added repos. The save already stands: a read that fails is told in the
 * answer (and on each repo's line), never as a failed save.
 */
export async function syncConnectionAfterSave(
  payload: Payload,
  id: number,
): Promise<SyncResult | { state: 'error'; error: string } | null> {
  const conn = (await payload
    .findByID({ collection: COLLECTIONS.connections as never, id, depth: 0 })
    .catch(() => null)) as unknown as Doc | null
  if (!conn) return null
  const rt = resolveConnectionRuntime(conn)
  if (!rt) return null
  try {
    return (
      (rt.scheduler
        ? await rt.scheduler.syncNow(id)
        : await syncConnection({ payload, provider: rt.provider, accounts: rt.accounts }, id, { forceFields: true })) ?? null
    )
  } catch (e) {
    return { state: 'error', error: e instanceof ProviderError ? e.kind : 'internal' }
  }
}

export interface UpdateTaskConnectionInput {
  autoImport?: AutoImportMode
  pollSec?: number
  loginMap?: { login: string; profile: number }[]
  repos?: ConnectionRepo[]
  allowRepo?: number
  edits?: boolean
  actingProfile: number | null
  requireWriteDeps?: (conn: Doc) => WriteDeps
}

export interface UpdateTaskConnectionResult {
  unlinked: number
  added: string[]
  sync?: SyncResult | { state: 'error'; error: string } | null
  edits?: { on: boolean; granted?: boolean }
  addedGranted?: boolean
  imported?: number
  importError?: string
}

export async function updateTaskConnection(
  payload: Payload,
  id: number,
  input: UpdateTaskConnectionInput,
): Promise<UpdateTaskConnectionResult> {
  const loadConn = async (): Promise<Doc> => {
    const doc = (
      await payload.find({
        collection: COLLECTIONS.connections as never,
        where: { id: { equals: id } } as never,
        limit: 1,
        depth: 0,
      })
    ).docs[0] as unknown as Doc | undefined
    if (!doc) throw new SyncError('no such connection', 404)
    return doc
  }

  const data: Record<string, unknown> = {}
  if (input.pollSec !== undefined) data.pollSec = input.pollSec
  if (input.loginMap !== undefined) data.loginMap = input.loginMap

  if (input.autoImport !== undefined || Object.keys(data).length) {
    await inTransaction(payload, async (txReq) => {
      if (input.autoImport !== undefined) {
        await updateProviderConfigTx(payload, txReq, id, (prev) => ({ ...prev, autoImport: input.autoImport }))
      }
      if (Object.keys(data).length) {
        if (data.loginMap) {
          const was = (
            (await payload.findByID({ collection: COLLECTIONS.connections as never, id, depth: 0, req: txReq })) as unknown as Doc
          ).loginMap
          const now = new Map((data.loginMap as { login: string; profile: number }[]).map((e) => [e.login.toLowerCase(), Number(e.profile)]))
          const changed = (Array.isArray(was) ? (was as { login: string; profile: number }[]) : []).filter(
            (e) => now.get(String(e.login).toLowerCase()) !== Number(e.profile),
          )
          if (changed.length) await forgetLogins(payload, txReq, id, changed.map((e) => String(e.login)))
        }
        await payload.update({ collection: COLLECTIONS.connections as never, id, data: data as never, depth: 0, req: txReq })
      }
    })
  }

  const writeDepsFor = (conn: Doc): WriteDeps => {
    if (input.requireWriteDeps) return input.requireWriteDeps(conn)
    const rt = resolveConnectionRuntime(conn)
    if (!rt) throw new SyncError('This tracker is not available in this copy of GameGrid.', 503)
    return { payload, provider: rt.provider, writer: rt.writer, accounts: rt.accounts }
  }

  let unlinked = 0
  let added: string[] = []
  let grants: { granted: boolean } | undefined
  if (input.repos !== undefined) {
    const before = await loadConn()
    const beforeRt = resolveConnectionRuntime(before)
    const had = new Map(reposOf(before).map((r) => [r.repoId, r]))
    const twoWay = before.mode === 'two-way'
    const next = input.repos.map((r) =>
      !had.has(r.repoId)
        ? twoWay
          ? { ...r, noGrant: true as const }
          : r
        : had.get(r.repoId)!.noGrant
          ? { ...r, noGrant: true as const }
          : r,
    )
    const set = await setRepos(payload, id, next, input.actingProfile)
    unlinked = set.unlinked
    added = set.added
    const kept = new Set(next.map((r) => r.repoId))
    if (beforeRt?.writer) {
      await revokeFor(
        writeDepsFor(before),
        before,
        reposOf(before)
          .map((r) => r.repoId)
          .filter((r) => !kept.has(r)),
      )
    }
    const addedIds = next.filter((r) => !had.has(r.repoId)).map((r) => r.repoId)
    if (twoWay && addedIds.length && beforeRt?.writer) {
      grants = await grantAdded(writeDepsFor(before), id, addedIds)
    }
  }

  if (input.allowRepo !== undefined) {
    const conn = await loadConn()
    const rt = resolveConnectionRuntime(conn)
    if (!(await writability(rt?.writer, conn)).repos.some((r) => r.repoId === input.allowRepo && r.noGrant)) {
      throw new SyncError('That repo is not waiting for a grant.', 409)
    }
    grants = await grantAdded(writeDepsFor(conn), id, [input.allowRepo])
  }

  let edits: { on: boolean; granted?: boolean } | undefined
  if (input.edits !== undefined) {
    const conn = await loadConn()
    edits = await setEdits(writeDepsFor(conn), id, input.edits)
  }

  const sync = added.length ? await syncConnectionAfterSave(payload, id) : undefined
  let imported: number | undefined
  let importError: string | undefined
  const syncRanAutoImport = Boolean(sync && 'items' in sync && sync.state === 'idle')
  const autoImportMode = input.autoImport
  if (autoImportMode && autoImportMode !== 'off' && !syncRanAutoImport) {
    try {
      const imp = await runSerializedWithSync(async () => {
        const updatedConn = await loadConn()
        const rt = resolveConnectionRuntime(updatedConn)
        const kind = typeof updatedConn.provider === 'string' && updatedConn.provider ? updatedConn.provider : 'github'
        return importItems(
          { payload, provider: rt?.provider ?? ({ id: kind } as never), accounts: rt?.accounts },
          id,
          { state: autoImportMode },
          false,
          input.actingProfile,
          { excludeDismissed: true, skipComments: true },
        )
      })
      imported = imp.created ?? 0
    } catch (e) {
      importError = e instanceof SyncError ? e.message : 'Could not import existing issues.'
    }
  }

  return {
    unlinked,
    added,
    ...(added.length ? { sync } : {}),
    ...(edits ? { edits } : {}),
    ...(grants ? { addedGranted: grants.granted } : {}),
    ...(imported !== undefined ? { imported } : {}),
    ...(importError ? { importError } : {}),
  }
}
