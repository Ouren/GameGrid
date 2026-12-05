/**
 * A5: which files are not referenced by anything indexed? Uses usedBy from src/model/references.ts
 * (same SIDECAR_KINDS exclusion as src/preview/usedBy.ts). Strictly never applies to any file
 * whose engine reads scripts (Godot, Unity, GameMaker, Unreal).
 */
import { z } from 'zod'

import { SIDECAR_KINDS } from '../components/app/godotReferenceKinds'
import { engineMarker, type EngineName } from '../lib/engineFiles'
import { usedBy } from '../model/references'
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

export const possiblyUnusedAudit: Audit<Record<string, never>> = {
  id: 'possibly-unused',
  title: 'Possibly unused',
  question: 'Which files have no indexed references? (Godot, Unity, GameMaker and Unreal folders are skipped because scripts are never read.)',
  cheap: false,
  params: z.strictObject({}),
  async *run(ctx) {
    const allFiles = await ctx.files()
    const isScriptEngineFile = underScriptEngine(allFiles)
    let seen = 0
    for (const file of allFiles) {
      if (++seen % 200 === 0) await yieldNow(ctx.signal)
      if (isScriptEngineFile(file)) continue
      const used = await usedBy(ctx.payload, String(file.id), { excludeKinds: SIDECAR_KINDS, limit: 1 })
      if (used.total > 0) continue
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
  },
}
