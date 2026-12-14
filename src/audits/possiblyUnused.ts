/**
 * A5: which files are not referenced by anything indexed? Uses usedBy from src/model/references.ts
 * (same SIDECAR_KINDS exclusion as src/preview/usedBy.ts). Strictly never applies to any file
 * whose engine reads scripts (Godot, Unity, GameMaker, Unreal).
 */
import { sql } from 'drizzle-orm'
import { z } from 'zod'

import { engineMarker, type EngineName } from '../lib/engineFiles'
import { rowReader } from '../lib/pagedRows'
import { SIDECAR_KINDS } from '../model/references'
import type { Audit, AuditFile } from './types'
import { yieldNow } from './util'

/** Engines whose projects read script files that GameGrid never parses. */
export const SCRIPT_READING_ENGINES: ReadonlySet<EngineName> = new Set(['godot', 'unity', 'gamemaker', 'unreal'])

/**
 * Returns a predicate that is true when a file sits inside a project folder of a script-reading
 * engine (detected via engineMarker).
 */
export function underScriptEngine(files: readonly Pick<AuditFile, 'sourceId' | 'relPath'>[]): (f: Pick<AuditFile, 'sourceId' | 'relPath'>) => boolean {
  const dirsBySource = new Map<string, string[]>()
  for (const f of files) {
    const m = engineMarker(f.relPath)
    if (!m || !SCRIPT_READING_ENGINES.has(m.engine)) continue
    const list = dirsBySource.get(f.sourceId) ?? []
    const lowerDir = m.dir.toLowerCase()
    if (!list.includes(lowerDir)) list.push(lowerDir)
    dirsBySource.set(f.sourceId, list)
  }
  return (f) => {
    const dirs = dirsBySource.get(f.sourceId)
    if (!dirs?.length) return false
    const lower = f.relPath.toLowerCase()
    return dirs.some((d) => d === '' || lower === d || lower.startsWith(d + '/'))
  }
}

/** Files per query. */
const BATCH = 200

export const possiblyUnusedAudit: Audit<Record<string, never>> = {
  id: 'possibly-unused',
  title: 'Possibly unused',
  question: 'Which files have no indexed references? (Godot, Unity, GameMaker and Unreal folders are skipped because scripts are never read.)',
  cheap: false,
  params: z.strictObject({}),
  async *run(ctx) {
    const allFiles = await ctx.files()
    const isScriptEngineFile = underScriptEngine(allFiles)
    const db = rowReader(ctx.payload)
    const sidecars = sql.join(SIDECAR_KINDS.map((k) => sql`${k}`), sql`, `)
    const candidates = allFiles.filter((f) => !isScriptEngineFile(f))
    for (let i = 0; i < candidates.length; i += BATCH) {
      await yieldNow(ctx.signal)
      const batch = candidates.slice(i, i + BATCH)
      const wanted = sql.join(batch.map((f) => sql`${String(f.id)}`), sql`, `)
      // Used = some reference row, other than a sidecar kind, points at the file from a source record that
      // is present (the same rule as `usedBy`).
      const rows = await db.all<{ target_file_id: string }>(sql`
        SELECT DISTINCT r.target_file_id AS target_file_id
        FROM file_references r
        JOIN files s ON s.id = CAST(r.source_file_id AS INTEGER) AND r.source_file_id NOT GLOB '*[^0-9]*' AND r.source_file_id != ''
        WHERE r.target_file_id IN (${wanted}) AND r.kind NOT IN (${sidecars}) AND s.status = 'present'
      `)
      const used = new Set(rows.map((r) => String(r.target_file_id)))
      for (const file of batch) {
        if (used.has(String(file.id))) continue
        yield {
          fileId: file.id,
          sourceId: file.sourceId,
          path: file.relPath,
          severity: 'info',
          code: 'possibly-unused',
          message: 'not referenced by any indexed file',
          suggestion: 'Check whether it is still needed, or waive if loaded at runtime.',
        }
      }
    }
  },
}
