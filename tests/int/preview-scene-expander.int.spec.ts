import { describe, expect, it } from 'vitest'

import { expandSceneGraph, isPreviewableImageExt, type SubSceneSkipReason } from '@/preview/scene3d'
import { unitySceneSource } from '@/preview/unityScene'

interface MockNode {
  name: string
  parent: number
  sub?: string
}

describe('expandSceneGraph & isPreviewableImageExt', () => {
  it('detects browser, decoded, and optional HDR image extensions uniformly', () => {
    expect(isPreviewableImageExt('.PNG')).toBe(true)
    expect(isPreviewableImageExt('tga')).toBe(true)
    expect(isPreviewableImageExt('hdr')).toBe(false)
    expect(isPreviewableImageExt('hdr', { includeHdr: true })).toBe(true)
    expect(isPreviewableImageExt('exr', { includeHdr: true })).toBe(true)
    expect(isPreviewableImageExt('bin')).toBe(false)
  })

  it('enforces cycle detection, depth cap, sub-scene cap, node cap, and parent remapping', async () => {
    const scenes: Record<string, MockNode[]> = {
      root: [
        { name: 'Root', parent: -1 },
        { name: 'ChildA', parent: 0, sub: 'a' },
        { name: 'ChildB', parent: 0, sub: 'b' },
      ],
      a: [
        { name: 'ARoot', parent: -1 },
        { name: 'LoopBack', parent: 0, sub: 'root' },
        { name: 'Deep', parent: 0, sub: 'deep' },
      ],
      deep: [{ name: 'DeepRoot', parent: -1 }],
      b: [{ name: 'BRoot', parent: -1 }],
    }
    const skipped: Array<{ ref: string; reason: SubSceneSkipReason }> = []
    const res = await expandSceneGraph<MockNode[], MockNode, { name: string; parent: number }>({
      rootId: 'root',
      rootPayload: scenes.root!,
      maxNodes: 10,
      maxDepth: 1,
      maxSubScenes: 1,
      getNodes: (p) => p,
      getNodeParent: (n) => n.parent,
      onMissingSubScene: (ref, reason) => skipped.push({ ref, reason }),
      processNode: async ({ node, mappedParent }) => ({
        node: { name: node.name, parent: mappedParent },
        ...(node.sub ? { subScene: { id: node.sub, ref: node.sub, payload: scenes[node.sub]! } } : {}),
      }),
    })

    expect(res.truncated).toBe(true)
    expect(res.subSceneCount).toBe(1)
    expect(res.nodes.map((n) => `${n.name}@${n.parent}`)).toEqual([
      'Root@-1',
      'ChildA@0',
      'ARoot@1',
      'LoopBack@2',
      'Deep@2',
      'ChildB@0',
    ])
    expect(skipped).toEqual([
      { ref: 'root', reason: 'cycle' },
      { ref: 'deep', reason: 'depth' },
      { ref: 'b', reason: 'cap' },
    ])
  })

  it('reports missing and cyclic Unity prefabs in missingAssets via expandSceneGraph', async () => {
    const fakePayload = {
      find: async ({ collection }: { collection: string }) => {
        if (collection === 'file-references') {
          return {
            docs: [
              {
                id: 'r1',
                sourceFileId: '1',
                targetFileId: '1',
                targetKey: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                targetPath: 'Assets/Self.prefab',
                kind: 'unity-guid',
              },
            ],
          }
        }
        if (collection === 'files') {
          return {
            docs: [
              {
                id: '1',
                name: 'Self.prefab',
                relPath: 'Assets/Self.prefab',
                ext: 'prefab',
                class: 'asset',
                status: 'present',
              },
            ],
          }
        }
        return { docs: [] }
      },
    }
    const src = await unitySceneSource(
      fakePayload as never,
      { id: '1', name: 'Self.prefab', relPath: 'Assets/Self.prefab', ext: 'prefab', class: 'asset', status: 'present' },
      {
        scene3d: {
          nodes: [
            { name: 'Mesh', parent: -1, primitive: 'box' },
            { name: 'Missing', parent: 0, prefabGuid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
            { name: 'Cyclic', parent: 0, prefabGuid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
          ],
        },
      },
    )
    expect(src?.kind).toBe('scene-3d')
    if (src?.kind !== 'scene-3d') return
    expect(src.missingAssets).toEqual(
      expect.arrayContaining([
        { path: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', reason: 'prefab file not found' },
        { path: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', reason: 'cyclic prefab instance skipped' },
      ]),
    )
  })
})
