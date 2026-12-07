/**
 * Godot sidecar analyzer (`.import`, `.uid`). Godot writes these beside the file they belong to:
 * `foo.glb.import` (importer, type, uid, source) and `foo.gd.uid` (the uid of a script or shader). They
 * are hidden from the Files list but analyzed here, for one reason: the uid they carry is the key that
 * finds the file again after it moves. The owner (`foo.glb`, `foo.gd`) is named by path and never opened:
 * a code file owner only gets an id stored. Contract: docs/contracts/step-6-engine.md §2.
 */
import { EngineParseError } from '@/engine/errors'
import { parseImportRecord, parseUidFile, SIDECAR_MAX_BYTES } from '@/engine/godot/sidecar'

import { projectDepth, projectScope } from './godot'
import { notApplicable } from './quakeRead'
import type { Analyzer, FileDoc } from './types'

const EXTS = new Set(['uid', 'import'])
const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

/** The path of the file this sidecar belongs to: the sidecar's own path without its last extension. */
const ownerOf = (relPath: string, ext: string): string | null => {
  const owner = relPath.slice(0, relPath.length - ext.length - 1)
  const name = owner.slice(owner.lastIndexOf('/') + 1)
  return name === '' ? null : owner
}

export const godotSidecarAnalyzer: Analyzer = {
  id: 'godot-sidecar',
  version: 2,
  exts: [...EXTS],
  projectScoped: 'godot',
  accepts: (file) => EXTS.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const ext = extOf(file)
    const bytes = await access.readBytes(file.id, SIDECAR_MAX_BYTES + 1)
    if (bytes.byteLength > SIDECAR_MAX_BYTES) throw new EngineParseError('godot', 'file is too large')
    const text = new TextDecoder('utf-8').decode(bytes)
    const owner = ownerOf(file.relPath, ext)
    if (owner === null || !file.relPath.toLowerCase().endsWith(`.${ext}`)) return notApplicable()
    // A uid is unique in its Godot project, not in the folder source: scope the key to the project folder.
    const up = await projectDepth(access, file)
    const scope = up === null ? undefined : projectScope(file, up) || undefined
    const scoped = (uid: string) => ({ key: uid, ownerPath: owner, ...(scope ? { scope } : {}) })

    if (ext === 'uid') {
      const uid = parseUidFile(text)
      if (uid === null) return notApplicable()
      return { tags: [], metadata: { kind: 'uid', uid }, keys: [scoped(uid)], references: [{ kind: 'uid-of', targetPath: owner }] }
    }

    const record = parseImportRecord(text)
    if (record === null) return notApplicable()
    const metadata: Record<string, unknown> = {
      kind: 'import',
      importer: record.importer,
      ...(up === null && record.sourceFile === undefined ? { missingProjectRoot: true } : {}),
      ...(!record.sourceFile ? { missingSourceFile: true } : {}),
    }
    if (record.type !== undefined) metadata.type = record.type
    if (record.uid !== undefined) metadata.uid = record.uid
    if (record.sourceFile !== undefined) metadata.sourceFile = record.sourceFile
    if (record.truncated) metadata.truncated = true
    return {
      tags: [],
      metadata,
      keys: record.uid === undefined ? [] : [scoped(record.uid)],
      references: [{ kind: 'import-of', targetPath: owner }],
    }
  },
}
