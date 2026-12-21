import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { layoutDependencyGraph } from '@/components/app/dependencyGraphLayout'
import { loadDependencyGraph, loadWorkspaceGraphIndex, parseGraphQuery } from '@/model/dependencyGraph'

interface FakeFile {
  id: number
  name: string
  relPath: string
  assetType: string
  status: 'present' | 'missing'
}

interface FakeRef {
  id: string
  sourceFileId: string
  targetFileId: string | null
  targetPath: string | null
  kind: string
  via: 'path' | 'key' | null
  ambiguous: boolean
}

function matchCond<T extends Record<string, unknown>>(row: T, cond: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(cond)) {
    if (k === 'and' && Array.isArray(v)) {
      if (!v.every((c) => matchCond(row, c as Record<string, unknown>))) return false
      continue
    }
    const val = row[k]
    const op = v as Record<string, unknown>
    if ('equals' in op && val !== op.equals) return false
    if ('in' in op && Array.isArray(op.in) && !op.in.includes(val)) return false
    if ('not_in' in op && Array.isArray(op.not_in) && op.not_in.includes(val)) return false
  }
  return true
}

function makeFakePayload(files: FakeFile[], refs: FakeRef[]): Payload {
  return {
    async find(args: { collection: string; where?: Record<string, unknown> }) {
      const where = args.where ?? {}
      if (args.collection === 'files') {
        const docs = files.filter((f) => matchCond(f as unknown as Record<string, unknown>, where))
        return { docs, totalDocs: docs.length, hasNextPage: false }
      }

      if (args.collection === 'file-references') {
        const docs = refs.filter((r) => matchCond(r as unknown as Record<string, unknown>, where))
        return { docs, totalDocs: docs.length, hasNextPage: false }
      }

      return { docs: [], totalDocs: 0, hasNextPage: false }
    },
  } as unknown as Payload
}

describe('loadDependencyGraph & layoutDependencyGraph', () => {
  const sampleFiles: FakeFile[] = [
    { id: 1, name: 'Level.unity', relPath: 'Assets/Scenes/Level.unity', assetType: 'scene', status: 'present' },
    { id: 2, name: 'Hero.prefab', relPath: 'Assets/Prefabs/Hero.prefab', assetType: 'prefab', status: 'present' },
    { id: 3, name: 'Hero.mat', relPath: 'Assets/Materials/Hero.mat', assetType: 'material', status: 'present' },
    { id: 4, name: 'Albedo.png', relPath: 'Assets/Textures/Albedo.png', assetType: 'image', status: 'present' },
    { id: 5, name: 'Albedo.png.meta', relPath: 'Assets/Textures/Albedo.png.meta', assetType: 'other', status: 'present' },
  ]

  const sampleRefs: FakeRef[] = [
    // Level -> Hero.prefab -> Hero.mat -> Albedo.png + missing Bump.png
    { id: '10', sourceFileId: '1', targetFileId: '2', targetPath: 'Assets/Prefabs/Hero.prefab', kind: 'prefab', via: 'key', ambiguous: false },
    { id: '11', sourceFileId: '2', targetFileId: '3', targetPath: 'Assets/Materials/Hero.mat', kind: 'material', via: 'key', ambiguous: false },
    { id: '12', sourceFileId: '3', targetFileId: '4', targetPath: 'Assets/Textures/Albedo.png', kind: 'texture', via: 'key', ambiguous: false },
    { id: '13', sourceFileId: '3', targetFileId: null, targetPath: 'Assets/Textures/Bump.png', kind: 'texture', via: null, ambiguous: false },
    // Sidecar link that must be excluded
    { id: '14', sourceFileId: '5', targetFileId: '4', targetPath: 'Assets/Textures/Albedo.png', kind: 'meta-of', via: 'path', ambiguous: false },
  ]

  it('traverses upstream and downstream hops, excludes sidecar meta-of links, and adds missing synthetic nodes', async () => {
    const payload = makeFakePayload(sampleFiles, sampleRefs)
    const graph = await loadDependencyGraph(payload, '3', { direction: 'both', maxDepth: 2 })
    expect(graph).not.toBeNull()
    expect(graph?.rootId).toBe('3')
    expect(graph?.upstreamCount).toBe(2) // Hero.prefab (-1), Level.unity (-2)
    expect(graph?.downstreamCount).toBe(2) // Albedo.png (+1), missing Bump.png (+1)
    expect(graph?.missingCount).toBe(1)

    const ids = new Set(graph?.nodes.map((n) => n.id))
    expect(ids.has('5')).toBe(false)
    expect(ids.has('missing:Assets/Textures/Bump.png')).toBe(true)

    const layout = layoutDependencyGraph(graph!)
    expect(layout.columns.map((c) => c.depth)).toEqual([-2, -1, 0, 1])
    expect(layout.edges.length).toBe(4)
  })

  it('respects direction filter and terminates cleanly on cycles', async () => {
    const cyclicRefs: FakeRef[] = [
      { id: '1', sourceFileId: '2', targetFileId: '3', targetPath: 'Assets/Materials/Hero.mat', kind: 'material', via: 'path', ambiguous: false },
      { id: '2', sourceFileId: '3', targetFileId: '2', targetPath: 'Assets/Prefabs/Hero.prefab', kind: 'prefab', via: 'path', ambiguous: false },
    ]
    const payload = makeFakePayload(sampleFiles, cyclicRefs)

    const usesOnly = await loadDependencyGraph(payload, '2', { direction: 'uses', maxDepth: 3 })
    expect(usesOnly?.upstreamCount).toBe(0)
    expect(usesOnly?.downstreamCount).toBe(1) // Hero.mat at +1, cycle back to 2 does not duplicate node 2
    expect(usesOnly?.edges.length).toBe(2) // 2->3 and 3->2 back-edge
  })

  it('caps nodes cleanly and sets truncated=true when maxNodes is reached', async () => {
    const payload = makeFakePayload(sampleFiles, sampleRefs)
    const capped = await loadDependencyGraph(payload, '3', { direction: 'both', maxDepth: 3, maxNodes: 3 })
    expect(capped?.nodes.length).toBeLessThanOrEqual(3)
    expect(capped?.truncated).toBe(true)
  })

  it('drops non-present upstream referrers and marks non-present downstream targets missing', async () => {
    const filesWithMissing: FakeFile[] = [
      { id: 1, name: 'DeletedScene.unity', relPath: 'Assets/Scenes/Deleted.unity', assetType: 'scene', status: 'missing' },
      { id: 2, name: 'Hero.prefab', relPath: 'Assets/Prefabs/Hero.prefab', assetType: 'prefab', status: 'present' },
      { id: 3, name: 'GoneTex.png', relPath: 'Assets/Textures/GoneTex.png', assetType: 'image', status: 'missing' },
    ]
    const refsWithMissing: FakeRef[] = [
      { id: '1', sourceFileId: '1', targetFileId: '2', targetPath: 'Assets/Prefabs/Hero.prefab', kind: 'prefab', via: 'key', ambiguous: false },
      { id: '2', sourceFileId: '2', targetFileId: '3', targetPath: 'Assets/Textures/GoneTex.png', kind: 'texture', via: 'key', ambiguous: false },
    ]
    const payload = makeFakePayload(filesWithMissing, refsWithMissing)
    const graph = await loadDependencyGraph(payload, '2', { direction: 'both', maxDepth: 2 })
    expect(graph?.upstreamCount).toBe(0)
    expect(graph?.downstreamCount).toBe(1)
    expect(graph?.missingCount).toBe(1)
    const gone = graph?.nodes.find((n) => n.id === '3')
    expect(gone?.missing).toBe(true)
    expect(gone?.fileId).toBeNull()
    expect(graph?.edges.map((e) => `${e.from}->${e.to}`)).toEqual(['2->3'])
  })

  it('validates shared graph query params cleanly', () => {
    expect(parseGraphQuery(new URLSearchParams())).toEqual({ ok: true, direction: 'both', maxDepth: 2 })
    expect(parseGraphQuery(new URLSearchParams('dir=usedBy&depth=3'))).toEqual({ ok: true, direction: 'usedBy', maxDepth: 3 })
    expect(parseGraphQuery(new URLSearchParams('dir=sideways')).ok).toBe(false)
    expect(parseGraphQuery(new URLSearchParams('depth=9')).ok).toBe(false)
  })

  it('scopes loadWorkspaceGraphIndex strictly to the active project via SQL counts', async () => {
    const queries: { sql: string; args: unknown[] }[] = []
    const projFiles: FakeFile[] = [
      { id: 10, name: 'Scene.tscn', relPath: 'scenes/Scene.tscn', assetType: 'scene', status: 'present' },
      { id: 11, name: 'Crate.glb', relPath: 'models/Crate.glb', assetType: 'model', status: 'present' },
    ]
    const fakePayload = {
      db: {
        client: {
          async execute(q: { sql: string; args: unknown[] }) {
            queries.push(q)
            if (q.sql.includes('r.source_file_id')) return { rows: [{ fid: 10, n: 2 }] }
            return { rows: [{ fid: 11, n: 1 }] }
          },
        },
      },
      async find(args: { collection: string }) {
        if (args.collection === 'projects') return { docs: [{ id: 1, name: 'Demo' }], totalDocs: 1, hasNextPage: false }
        if (args.collection === 'folder-sources') return { docs: [{ id: 42, project: 1, name: 'Main' }], totalDocs: 1, hasNextPage: false }
        if (args.collection === 'files') return { docs: projFiles, totalDocs: projFiles.length, hasNextPage: false }
        return { docs: [], totalDocs: 0, hasNextPage: false }
      },
    } as unknown as Payload

    const index = await loadWorkspaceGraphIndex(fakePayload, 1, { requestedFileId: '11' })
    expect(index.hasFolders).toBe(true)
    expect(index.initialFileId).toBe('11')
    expect(index.files.map((f) => [f.id, f.outgoingCount, f.incomingCount])).toEqual([
      ['10', 2, 0],
      ['11', 0, 1],
    ])
    expect(queries.length).toBe(2)
    for (const q of queries) {
      expect(q.sql).toContain('f.source_id IN (?)')
      expect(q.args[0]).toBe('42')
    }
  })

  it('excludes upstream ancestors behind absent intermediates and traverses cycles downstream in both mode', async () => {
    // Bug #7a: Present(1) -> Missing(2) -> Root(3): upstreamCount must be 0 with no orphan node 1
    const chainPayload = makeFakePayload(
      [
        { id: 1, name: 'A.tscn', relPath: 'A.tscn', assetType: 'scene', status: 'present' },
        { id: 2, name: 'B.tscn', relPath: 'B.tscn', assetType: 'scene', status: 'missing' },
        { id: 3, name: 'Root.png', relPath: 'Root.png', assetType: 'image', status: 'present' },
      ],
      [
        { id: '1', sourceFileId: '1', targetFileId: '2', targetPath: 'B.tscn', kind: 'scene', via: 'path', ambiguous: false },
        { id: '2', sourceFileId: '2', targetFileId: '3', targetPath: 'Root.png', kind: 'texture', via: 'path', ambiguous: false },
      ],
    )
    const noOrphans = await loadDependencyGraph(chainPayload, '3', { direction: 'both', maxDepth: 2 })
    expect(noOrphans?.upstreamCount).toBe(0)
    expect(noOrphans?.nodes.map((n) => n.id)).toEqual(['3'])
    expect(noOrphans?.edges).toEqual([])

    // Bug #7b: cycle 1 <-> 2 with 2 -> 3: direction 'both' must still reach node 3 downstream
    const cyclePayload = makeFakePayload(
      [
        { id: 1, name: 'One.tscn', relPath: 'One.tscn', assetType: 'scene', status: 'present' },
        { id: 2, name: 'Two.tscn', relPath: 'Two.tscn', assetType: 'scene', status: 'present' },
        { id: 3, name: 'Tex.png', relPath: 'Tex.png', assetType: 'image', status: 'present' },
      ],
      [
        { id: '1', sourceFileId: '1', targetFileId: '2', targetPath: 'Two.tscn', kind: 'scene', via: 'path', ambiguous: false },
        { id: '2', sourceFileId: '2', targetFileId: '1', targetPath: 'One.tscn', kind: 'scene', via: 'path', ambiguous: false },
        { id: '3', sourceFileId: '2', targetFileId: '3', targetPath: 'Tex.png', kind: 'texture', via: 'path', ambiguous: false },
      ],
    )
    const cycled = await loadDependencyGraph(cyclePayload, '1', { direction: 'both', maxDepth: 2 })
    expect(cycled?.nodes.map((n) => n.id)).toContain('3')
  })
})
