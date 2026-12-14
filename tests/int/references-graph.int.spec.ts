/**
 * Tests Wave 2C-1 Reference Graph helpers (`SIDECAR_KINDS`, `outgoingForMany`,
 * `incomingForMany`, and bounded cycle-safe `traverseReferences`).
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  SIDECAR_KINDS,
  incomingForMany,
  outgoingForMany,
  replaceReferences,
  resolveReferencesOf,
  traverseReferences,
} from '@/model/references'
import { identityKey } from '@/storage/paths'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

interface FakeRow {
  id: string
  sourceFileId: string
  targetFileId: string | null
  targetPath: string | null
  kind: string
  via: 'path' | null
  ambiguous: boolean
}

function makeFakePayload(rows: FakeRow[]): Payload {
  const matchCond = (row: FakeRow, cond: Record<string, unknown>): boolean => {
    for (const [k, v] of Object.entries(cond)) {
      if (k === 'and' && Array.isArray(v)) return v.every((c) => matchCond(row, c as Record<string, unknown>))
      const val = row[k as keyof FakeRow]
      const op = v as Record<string, unknown>
      if ('equals' in op && val !== op.equals) return false
      if ('in' in op && Array.isArray(op.in) && !op.in.includes(val)) return false
      if ('not_in' in op && Array.isArray(op.not_in) && op.not_in.includes(val)) return false
    }
    return true
  }
  return {
    async find({ where }: { where?: Record<string, unknown> }) {
      const docs = where ? rows.filter((r) => matchCond(r, where)) : rows
      return { docs }
    },
  } as unknown as Payload
}

describe('traverseReferences (fake Payload)', () => {
  it('excludes SIDECAR_KINDS by default and terminates on 2- and 3-node cycles', async () => {
    expect(SIDECAR_KINDS).toEqual(['import-of', 'uid-of', 'meta-of'])
    const fake = makeFakePayload([
      { id: '1', sourceFileId: '10', targetFileId: '20', targetPath: 'b.mat', kind: 'material', via: 'path', ambiguous: false },
      { id: '2', sourceFileId: '10', targetFileId: '99', targetPath: 'a.import', kind: 'import-of', via: 'path', ambiguous: false },
      { id: '3', sourceFileId: '20', targetFileId: '30', targetPath: 'c.png', kind: 'texture', via: 'path', ambiguous: false },
      { id: '4', sourceFileId: '20', targetFileId: '10', targetPath: 'a.glb', kind: 'material', via: 'path', ambiguous: false },
      { id: '5', sourceFileId: '30', targetFileId: '10', targetPath: 'a.glb', kind: 'texture', via: 'path', ambiguous: false },
      { id: '6', sourceFileId: '30', targetFileId: null, targetPath: 'missing/normal.png', kind: 'texture', via: null, ambiguous: false },
    ])

    const g = await traverseReferences(fake, ['10'])
    expect(g.nodeIds).toEqual(['10', '20', '30'])
    expect(g.depthByNode.get('10')).toBe(0)
    expect(g.depthByNode.get('20')).toBe(1)
    expect(g.depthByNode.get('30')).toBe(2)
    expect(g.edges.some((e) => e.kind === 'import-of')).toBe(false)
    expect(g.missingEdges.map((e) => e.targetPath)).toEqual(['missing/normal.png'])
    expect(g.truncated).toBe(false)
  })

  it('respects maxDepth, maxNodes, and stopOnKinds', async () => {
    const fake = makeFakePayload([
      { id: '1', sourceFileId: '1', targetFileId: '2', targetPath: 'b', kind: 'texture', via: 'path', ambiguous: false },
      { id: '2', sourceFileId: '1', targetFileId: '50', targetPath: 'raw/source.fbx', kind: 'source-import', via: 'path', ambiguous: false },
      { id: '3', sourceFileId: '2', targetFileId: '3', targetPath: 'c', kind: 'texture', via: 'path', ambiguous: false },
      { id: '4', sourceFileId: '3', targetFileId: '4', targetPath: 'd', kind: 'texture', via: 'path', ambiguous: false },
      { id: '5', sourceFileId: '50', targetFileId: '51', targetPath: 'should-not-visit', kind: 'texture', via: 'path', ambiguous: false },
    ])

    const stopped = await traverseReferences(fake, ['1'], { stopOnKinds: ['source-import'] })
    expect(stopped.nodeIds).toEqual(['1', '2', '3', '4'])
    expect(stopped.edges.some((e) => e.kind === 'source-import' && e.targetFileId === '50')).toBe(true)
    expect(stopped.nodeIds).not.toContain('50')
    expect(stopped.nodeIds).not.toContain('51')

    const shallow = await traverseReferences(fake, ['1'], { maxDepth: 1, stopOnKinds: ['source-import'] })
    expect(shallow.nodeIds).toEqual(['1', '2'])
    expect(shallow.truncated).toBe(true)

    const capped = await traverseReferences(fake, ['1'], { maxNodes: 2, stopOnKinds: ['source-import'] })
    expect(capped.nodeIds).toEqual(['1', '2'])
    expect(capped.truncated).toBe(true)
  })
})

tempDb('gg-ref-graph-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

describe('outgoingForMany / incomingForMany / traverseReferences (Payload SQLite)', () => {
  it('batches 1-hop reads and walks transitive references end-to-end', async () => {
    const mk = async (relPath: string) => {
      const name = relPath.split('/').pop()!
      const doc = await mkFile(payload, {
        sourceId: 'src-graph',
        relPath,
        name,
        identityKey: identityKey(relPath, false),
      })
      return String(doc.id)
    }
    const sceneId = await mk('scenes/level.tscn')
    const sidecarId = await mk('scenes/level.tscn.uid')
    const meshId = await mk('meshes/hero.glb')
    const matId = await mk('mats/hero.tres')
    const texId = await mk('tex/albedo.png')

    await replaceReferences(payload, {
      sourceFileId: sceneId,
      analyzer: 'godot',
      refs: [{ kind: 'external-resource', targetPath: 'meshes/hero.glb' }],
    })
    await replaceReferences(payload, {
      sourceFileId: sidecarId,
      analyzer: 'godot',
      refs: [{ kind: 'uid-of', targetPath: 'scenes/level.tscn' }],
    })
    await replaceReferences(payload, {
      sourceFileId: meshId,
      analyzer: 'gltf',
      refs: [{ kind: 'material', targetPath: 'mats/hero.tres' }],
    })
    await replaceReferences(payload, {
      sourceFileId: matId,
      analyzer: 'godot',
      refs: [
        { kind: 'texture', targetPath: 'tex/albedo.png' },
        { kind: 'texture', targetPath: 'tex/missing.png' },
      ],
    })
    for (const id of [sceneId, sidecarId, meshId, matId]) {
      await resolveReferencesOf(payload, id)
    }

    const outMap = await outgoingForMany(payload, [sceneId, meshId])
    expect(outMap.get(sceneId)?.map((e) => e.targetFileId)).toEqual([meshId])
    expect(outMap.get(meshId)?.map((e) => e.targetFileId)).toEqual([matId])

    const inDefault = await incomingForMany(payload, [sceneId], { excludeKinds: SIDECAR_KINDS })
    expect(inDefault.get(sceneId) ?? []).toHaveLength(0)

    const inAll = await incomingForMany(payload, [sceneId])
    expect(inAll.get(sceneId)?.map((e) => e.kind)).toEqual(['uid-of'])

    const graph = await traverseReferences(payload, [sceneId])
    expect(graph.nodeIds).toEqual([sceneId, meshId, matId, texId])
    expect(graph.depthByNode.get(texId)).toBe(3)
    expect(graph.missingEdges.map((e) => e.targetPath)).toEqual(['tex/missing.png'])
  })
})
