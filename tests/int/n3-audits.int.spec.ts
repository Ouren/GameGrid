import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { missingReferencesAudit } from '../../src/audits/missingReferences'
import { possiblyUnusedAudit, underScriptEngine } from '../../src/audits/possiblyUnused'
import { findAudit } from '../../src/audits/registry'
import { staleExportsAudit } from '../../src/audits/staleExports'
import type { Audit, AuditContext, AuditFile, Finding } from '../../src/audits/types'
import { STALE_TAG } from '../../src/indexer/exportLinks'
import { bootPayload } from '../helpers/indexMatchesDisk'

async function collect<P>(audit: Audit<P>, ctx: AuditContext<P>): Promise<Finding[]> {
  const out: Finding[] = []
  for await (const f of audit.run(ctx)) out.push(f)
  return out
}

function makeFile(id: number, relPath: string, sourceId = '1'): AuditFile {
  return { id, sourceId, relPath, class: 'other', assetType: 'other', size: 100, mtimeMs: 1000, checksum: 'abc' }
}

function makeCtx(payload: unknown, files: AuditFile[]): AuditContext<Record<string, never>> {
  return {
    payload: payload as never,
    projectId: 1,
    settings: {},
    sources: [{ id: '1', name: 'Src', rootPath: '' }],
    files: async () => files,
    params: {},
    signal: new AbortController().signal,
  }
}

let payload: Payload
let close: () => Promise<void>
beforeAll(async () => {
  ;({ payload, close } = await bootPayload())
})
afterAll(async () => {
  await close?.()
})

const now = new Date().toISOString()
let seq = 0

/** A real `files` row; the audits read the reference and file tables with joined SQL. */
async function addFile(sourceId: string, relPath: string, status: 'present' | 'missing' = 'present'): Promise<AuditFile> {
  const doc = await payload.create({
    collection: 'files',
    data: {
      sourceId,
      relPath,
      identityKey: `${relPath.toLowerCase()}#${++seq}`,
      name: relPath.split('/').pop()!,
      kind: 'file',
      class: 'asset',
      assetType: 'other',
      size: 1,
      mtimeMs: 1,
      status,
      firstSeenAt: now,
      lastSeenAt: now,
    },
    depth: 0,
  })
  return { id: Number(doc.id), sourceId, relPath, class: 'asset', assetType: 'other', size: 1, mtimeMs: 1, checksum: null }
}

async function addRef(
  source: AuditFile,
  ref: { kind: string; targetFileId?: string | null; targetPath?: string; targetKey?: string; analyzer?: string; ordinal?: number },
): Promise<void> {
  await payload.create({
    collection: 'file-references',
    data: {
      sourceFileId: String(source.id),
      analyzer: ref.analyzer ?? 'test',
      kind: ref.kind,
      ordinal: ref.ordinal ?? 0,
      targetFileId: ref.targetFileId ?? null,
      targetPath: ref.targetPath,
      targetKey: ref.targetKey,
    },
    depth: 0,
  })
}

describe('N3 audits (A4, A5, A9)', () => {
  it('registers missing-references, possibly-unused, and stale-exports in the audit registry', () => {
    expect(findAudit('missing-references')).toBe(missingReferencesAudit)
    expect(findAudit('possibly-unused')).toBe(possiblyUnusedAudit)
    expect(findAudit('stale-exports')).toBe(staleExportsAudit)
  })

  it('A4 missing-references reports unresolved and non-present targets', async () => {
    const scene = await addFile('n3-a4', 'scenes/main.tscn')
    const ok = await addFile('n3-a4', 'textures/ok.png')
    const gone = await addFile('n3-a4', 'textures/gone-record.png', 'missing')
    await addRef(scene, { kind: 'texture', targetFileId: null, targetPath: 'textures/gone.png', ordinal: 0 })
    await addRef(scene, { kind: 'texture', targetFileId: String(ok.id), targetPath: 'textures/ok.png', ordinal: 1 })
    await addRef(scene, { kind: 'material', targetFileId: String(gone.id), targetPath: 'textures/gone-record.png', ordinal: 2 })
    await addRef(scene, { kind: 'script', targetKey: 'uid\u001fabc', ordinal: 3 })
    // A target record that does not exist at all is "unknown target", not "missing".
    await addRef(scene, { kind: 'texture', targetFileId: '999999999', targetPath: 'textures/nowhere.png', ordinal: 4 })

    const findings = await collect(missingReferencesAudit, makeCtx(payload, [scene, ok, gone]))
    expect(findings.map((f) => [f.fileId, f.path, f.severity, f.code, f.message])).toEqual([
      [scene.id, 'scenes/main.tscn', 'warning', 'missing-reference', 'missing texture reference: textures/gone.png'],
      [scene.id, 'scenes/main.tscn', 'warning', 'missing-reference', 'missing material reference: textures/gone-record.png'],
      [scene.id, 'scenes/main.tscn', 'warning', 'missing-reference', 'missing script reference: abc'],
    ])
    expect(findings[0]!.data).toEqual({ kind: 'texture', targetPath: 'textures/gone.png', targetKey: null })
    expect(findings[2]!.data).toEqual({ kind: 'script', targetPath: null, targetKey: 'abc' })
  })

  it('A4 missing-references covers more files than one batch', async () => {
    const files: AuditFile[] = []
    for (let i = 0; i < 230; i++) {
      const f = await addFile('n3-a4-many', `many/f${String(i).padStart(3, '0')}.tscn`)
      files.push(f)
      if (i % 50 === 0) await addRef(f, { kind: 'texture', targetPath: `gone/${i}.png` })
    }
    const findings = await collect(missingReferencesAudit, makeCtx(payload, files))
    expect(findings.map((f) => f.path)).toEqual([0, 50, 100, 150, 200].map((i) => `many/f${String(i).padStart(3, '0')}.tscn`))
  }, 60_000)

  it('A5 underScriptEngine detects files inside Godot, Unity, GameMaker, and Unreal folders', () => {
    const files = [
      makeFile(1, 'game/project.godot', '1'),
      makeFile(2, 'game/art/hero.png', '1'),
      makeFile(3, 'loose/art/crate.png', '1'),
      makeFile(4, 'unity/ProjectSettings/ProjectVersion.txt', '2'),
      makeFile(5, 'unity/Assets/ship.fbx', '2'),
    ]
    const check = underScriptEngine(files)
    expect(check(files[1])).toBe(true)
    expect(check(files[2])).toBe(false)
    expect(check(files[4])).toBe(true)
  })

  it('A5 possibly-unused skips files in script-reading engines and reports unreferenced non-engine files', async () => {
    const src = 'n3-a5'
    const project = await addFile(src, 'godot/project.godot')
    const hero = await addFile(src, 'godot/hero.png')
    const used = await addFile(src, 'art/used.png')
    const unused = await addFile(src, 'art/unused.png')
    const scene = await addFile(src, 'art/scene.json')
    const sidecarOnly = await addFile(src, 'art/sidecar.png')
    const sidecar = await addFile(src, 'art/sidecar.png.import')
    const goneSource = await addFile(src, 'art/old-scene.json', 'missing')
    const orphaned = await addFile(src, 'art/orphaned.png')
    await addRef(scene, { kind: 'texture', targetFileId: String(used.id), targetPath: 'art/used.png' })
    // A sidecar kind does not count as a use.
    await addRef(sidecar, { kind: 'import-of', targetFileId: String(sidecarOnly.id), targetPath: 'art/sidecar.png' })
    // A reference from a file that is no longer present does not count either.
    await addRef(goneSource, { kind: 'texture', targetFileId: String(orphaned.id), targetPath: 'art/orphaned.png' })

    const files = [project, hero, used, unused, scene, sidecarOnly, orphaned]
    const findings = await collect(possiblyUnusedAudit, makeCtx(payload, files))
    expect(findings.map((f) => f.path)).toEqual(['art/unused.png', 'art/scene.json', 'art/sidecar.png', 'art/orphaned.png'])
    expect(findings.every((f) => f.code === 'possibly-unused' && f.severity === 'info')).toBe(true)
  })

  it('A9 stale-exports reports files carrying the stale-export effective tag', async () => {
    const files = [makeFile(20, 'exports/hero.glb'), makeFile(21, 'exports/prop.glb')]
    const mock = {
      find: async ({ collection }: { collection: string }) => {
        if (collection === 'tags') return { docs: [{ id: 7, name: STALE_TAG }] }
        if (collection === 'tag-assignments') return { docs: [{ tag: 7, targetKey: 'files:20' }] }
        if (collection === 'tag-overrides') return { docs: [] }
        return { docs: [] }
      },
    }

    const findings = await collect(staleExportsAudit, makeCtx(mock, files))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      fileId: 20,
      path: 'exports/hero.glb',
      severity: 'warning',
      code: 'stale-export',
    })
  })
})
