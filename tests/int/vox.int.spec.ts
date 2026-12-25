import { describe, expect, it } from 'vitest'

import { voxAnalyzer } from '@/analysis/vox'
import type { FileDoc } from '@/analysis/types'
import { scanVox } from '@/engine/mesh/vox'
import { formatFactsBlock } from '@/model/facts'
import type { FileAccess } from '@/storage/fileAccess'

function chunk(id: string, content: Uint8Array, children: Uint8Array = new Uint8Array(0)): Uint8Array {
  const out = new Uint8Array(12 + content.length + children.length)
  for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i)
  const dv = new DataView(out.buffer)
  dv.setUint32(4, content.length, true)
  dv.setUint32(8, children.length, true)
  out.set(content, 12)
  out.set(children, 12 + content.length)
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

function makeVox(childrenParts: Uint8Array[], version = 150): Uint8Array {
  const header = new Uint8Array(8)
  header[0] = 'V'.charCodeAt(0)
  header[1] = 'O'.charCodeAt(0)
  header[2] = 'X'.charCodeAt(0)
  header[3] = ' '.charCodeAt(0)
  new DataView(header.buffer).setUint32(4, version, true)
  return concat(header, chunk('MAIN', new Uint8Array(0), concat(...childrenParts)))
}

function sizeChunk(x: number, y: number, z: number): Uint8Array {
  const c = new Uint8Array(12)
  const dv = new DataView(c.buffer)
  dv.setUint32(0, x, true)
  dv.setUint32(4, y, true)
  dv.setUint32(8, z, true)
  return chunk('SIZE', c)
}

function xyziChunk(voxels: [number, number, number, number][]): Uint8Array {
  const c = new Uint8Array(4 + voxels.length * 4)
  new DataView(c.buffer).setUint32(0, voxels.length, true)
  voxels.forEach(([x, y, z, color], i) => {
    c[4 + i * 4] = x
    c[4 + i * 4 + 1] = y
    c[4 + i * 4 + 2] = z
    c[4 + i * 4 + 3] = color
  })
  return chunk('XYZI', c)
}

function nTrnChunk(nodeId: number, childNodeId: number): Uint8Array {
  const c = new Uint8Array(24)
  const dv = new DataView(c.buffer)
  dv.setUint32(0, nodeId, true)
  dv.setUint32(4, 0, true) // dict count
  dv.setUint32(8, childNodeId, true)
  dv.setInt32(12, -1, true) // reserved
  dv.setInt32(16, -1, true) // layerId
  dv.setUint32(20, 0, true) // numFrames
  return chunk('nTRN', c)
}

function nGrpChunk(nodeId: number, children: number[]): Uint8Array {
  const c = new Uint8Array(12 + children.length * 4)
  const dv = new DataView(c.buffer)
  dv.setUint32(0, nodeId, true)
  dv.setUint32(4, 0, true)
  dv.setUint32(8, children.length, true)
  children.forEach((cid, i) => dv.setUint32(12 + i * 4, cid, true))
  return chunk('nGRP', c)
}

function nShpChunk(nodeId: number, modelId: number): Uint8Array {
  const c = new Uint8Array(20)
  const dv = new DataView(c.buffer)
  dv.setUint32(0, nodeId, true)
  dv.setUint32(4, 0, true)
  dv.setUint32(8, 1, true)
  dv.setUint32(12, modelId, true)
  dv.setUint32(16, 0, true)
  return chunk('nSHP', c)
}

describe('MagicaVoxel (.vox) scanner, analyzer, and facts', () => {
  it('scans a valid multi-voxel model with custom RGBA palette and scene graph', async () => {
    const bytes = makeVox([
      sizeChunk(4, 5, 6),
      xyziChunk([
        [0, 0, 0, 1],
        [1, 2, 3, 2],
        [2, 2, 2, 1],
      ]),
      chunk('RGBA', new Uint8Array(1024)),
      nTrnChunk(0, 1),
      nGrpChunk(1, [2]),
      nShpChunk(2, 0),
    ])
    const scan = scanVox(bytes)
    expect(scan).toEqual({
      version: 150,
      models: 1,
      voxels: 3,
      dimensions: { x: 4, y: 5, z: 6 },
      customPalette: true,
      paletteColors: 2,
      sceneNodes: 3,
      layers: 0,
    })

    const res = await voxAnalyzer.analyze({
      file: { id: 1, name: 'hero.vox', relPath: 'hero.vox', ext: 'vox', size: bytes.length, sourceId: 's1' } as unknown as FileDoc,
      access: {
        readBytes: async () => bytes,
        resolveSibling: async () => null,
      } as unknown as FileAccess,
    })
    expect(res.tags).toEqual(expect.arrayContaining(['vox', 'voxel', 'custom-palette']))
    const facts = formatFactsBlock('vox', res.metadata)
    expect(facts?.title).toBe('MagicaVoxel model')
    expect(facts?.rows.find((r) => r.label === 'Dimensions')?.value).toBe('4 × 5 × 6')
  })

  it('blocks SIZE dimension OOM bomb before VOXLoader ever sees it', () => {
    const bytes = makeVox([sizeChunk(4096, 4096, 4096), xyziChunk([])])
    expect(() => scanVox(bytes)).toThrow(/SIZE dimensions out of range/i)
  })

  it('blocks cyclic nTRN / nGRP scene graphs', () => {
    const bytes = makeVox([
      sizeChunk(2, 2, 2),
      xyziChunk([[0, 0, 0, 1]]),
      nTrnChunk(0, 1),
      nGrpChunk(1, [0]), // cycle back to 0
    ])
    expect(() => scanVox(bytes)).toThrow(/cycle/i)
  })

  it('blocks nSHP referencing a non-existent model id', () => {
    const bytes = makeVox([
      sizeChunk(2, 2, 2),
      xyziChunk([[0, 0, 0, 1]]),
      nShpChunk(0, 5),
    ])
    expect(() => scanVox(bytes)).toThrow(/missing model 5/i)
  })

  it('blocks trailing bytes after MAIN, trailing SIZE without XYZI, missing root node 0, and diamond DAG blowup', () => {
    const base = makeVox([sizeChunk(2, 2, 2), xyziChunk([[0, 0, 0, 1]])])
    const withTrailing = new Uint8Array(base.length + 4)
    withTrailing.set(base, 0)
    expect(() => scanVox(withTrailing)).toThrow(/trailing bytes/i)

    expect(() => scanVox(makeVox([sizeChunk(2, 2, 2)]))).toThrow(/trailing SIZE/i)
    expect(() => scanVox(makeVox([sizeChunk(2, 2, 2), xyziChunk([[0, 0, 0, 1]]), nShpChunk(5, 0)]))).toThrow(/root node 0/i)

    // 14-level binary diamond DAG => 2^14 = 16,384 expanded instances > VOX_LIMITS.maxNodes (4096).
    const nodes: Uint8Array[] = [sizeChunk(2, 2, 2), xyziChunk([[0, 0, 0, 1]])]
    for (let i = 0; i < 14; i++) nodes.push(nGrpChunk(i, [i + 1, i + 1]))
    nodes.push(nShpChunk(14, 0))
    expect(() => scanVox(makeVox(nodes))).toThrow(/expanded instance count/i)
  })
})
