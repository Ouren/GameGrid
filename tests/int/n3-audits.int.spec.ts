import { describe, expect, it } from 'vitest'

import { missingReferencesAudit } from '../../src/audits/missingReferences'
import { possiblyUnusedAudit, underScriptEngine } from '../../src/audits/possiblyUnused'
import { findAudit } from '../../src/audits/registry'
import { staleExportsAudit } from '../../src/audits/staleExports'
import type { Audit, AuditContext, AuditFile, Finding } from '../../src/audits/types'
import { STALE_TAG } from '../../src/indexer/exportLinks'

async function collect<P>(audit: Audit<P>, ctx: AuditContext<P>): Promise<Finding[]> {
  const out: Finding[] = []
  for await (const f of audit.run(ctx)) out.push(f)
  return out
}

function makeFile(id: number, relPath: string, sourceId = '1'): AuditFile {
  return { id, sourceId, relPath, class: 'other', size: 100, mtimeMs: 1000, checksum: 'abc' }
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

describe('N3 audits (A4, A5, A9)', () => {
  it('registers missing-references, possibly-unused, and stale-exports in the audit registry', () => {
    expect(findAudit('missing-references')).toBe(missingReferencesAudit)
    expect(findAudit('possibly-unused')).toBe(possiblyUnusedAudit)
    expect(findAudit('stale-exports')).toBe(staleExportsAudit)
  })

  it('A4 missing-references reports unresolved and non-present targets', async () => {
    const files = [makeFile(10, 'scenes/main.tscn'), makeFile(11, 'textures/ok.png')]
    const payload = {
      find: async ({ collection, where }: { collection: string; where?: Record<string, unknown> }) => {
        if (collection === 'file-references') {
          const src = (where?.sourceFileId as { equals?: string } | undefined)?.equals
          if (src === '10') {
            return {
              docs: [
                { id: 1, sourceFileId: '10', kind: 'texture', targetFileId: null, targetPath: 'textures/gone.png', targetKey: null, via: null, ambiguous: false },
                { id: 2, sourceFileId: '10', kind: 'texture', targetFileId: '11', targetPath: 'textures/ok.png', targetKey: null, via: 'path', ambiguous: false },
              ],
            }
          }
          return { docs: [] }
        }
        if (collection === 'files') {
          return {
            docs: [{ id: 11, name: 'ok.png', relPath: 'textures/ok.png', assetType: 'texture', status: 'present' }],
          }
        }
        return { docs: [] }
      },
    }

    const findings = await collect(missingReferencesAudit, makeCtx(payload, files))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      fileId: 10,
      path: 'scenes/main.tscn',
      severity: 'warning',
      code: 'missing-reference',
    })
    expect(findings[0].message).toContain('textures/gone.png')
  })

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
    const files = [
      makeFile(1, 'godot/project.godot', '1'),
      makeFile(2, 'godot/hero.png', '1'),
      makeFile(3, 'art/used.png', '2'),
      makeFile(4, 'art/unused.png', '2'),
      makeFile(5, 'art/scene.json', '2'),
    ]
    const payload = {
      find: async ({ collection, where }: { collection: string; where?: { and?: Array<Record<string, unknown>> } }) => {
        if (collection === 'file-references') {
          const targetCond = where?.and?.find((c) => 'targetFileId' in c) as { targetFileId?: { equals?: string } } | undefined
          if (targetCond?.targetFileId?.equals === '3') {
            return { docs: [{ id: 99, sourceFileId: '5', kind: 'texture', via: 'path', ambiguous: false }] }
          }
          return { docs: [] }
        }
        if (collection === 'files') {
          return { docs: [{ id: 5, name: 'scene.json', relPath: 'art/scene.json', assetType: 'other', status: 'present' }] }
        }
        return { docs: [] }
      },
    }

    const findings = await collect(possiblyUnusedAudit, makeCtx(payload, files))
    expect(findings.map((f) => f.path)).toEqual(['art/unused.png', 'art/scene.json'])
    expect(findings.every((f) => f.code === 'possibly-unused' && f.severity === 'info')).toBe(true)
  })

  it('A9 stale-exports reports files carrying the stale-export effective tag', async () => {
    const files = [makeFile(20, 'exports/hero.glb'), makeFile(21, 'exports/prop.glb')]
    const payload = {
      find: async ({ collection }: { collection: string }) => {
        if (collection === 'tags') return { docs: [{ id: 7, name: STALE_TAG }] }
        if (collection === 'tag-assignments') return { docs: [{ tag: 7, targetKey: 'files:20' }] }
        if (collection === 'tag-overrides') return { docs: [] }
        return { docs: [] }
      },
    }

    const findings = await collect(staleExportsAudit, makeCtx(payload, files))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      fileId: 20,
      path: 'exports/hero.glb',
      severity: 'warning',
      code: 'stale-export',
    })
  })
})
