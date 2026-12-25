/**
 * Clean-room bounded MagicaVoxel (`.vox`) header & scene-graph scanner.
 * Blocks `VOXLoader`'s unbounded `SIZE` volume allocations and cyclic `nTRN`/`nGRP` graphs
 * before any bytes reach Three.js. Zero external dependencies; browser-safe and Node-safe.
 */
import { MeshParseError } from './errors'

export const VOX_LIMITS = {
  maxBytes: 64 * 1024 * 1024,
  maxChunks: 4096,
  maxModelDim: 256,
  maxModelVolume: 16_777_216, // 256^3
  maxTotalVolume: 64_000_000,
  maxVoxels: 2_000_000,
  maxNodes: 4096,
  maxDepth: 64,
  maxDictEntries: 256,
  maxStringBytes: 4096,
  maxFrames: 1024,
  maxChildren: 4096,
} as const

const VOX_MAGIC = 0x20584f56 // 'VOX '

export interface VoxScan {
  version: number
  models: number
  voxels: number
  dimensions: { x: number; y: number; z: number }
  customPalette: boolean
  paletteColors: number
  sceneNodes: number
  layers: number
}

function fail(reason: string, offset?: number): never {
  throw new MeshParseError('vox', reason, offset)
}

function readChunkId(b: Uint8Array, offset: number): string {
  return String.fromCharCode(b[offset]!, b[offset + 1]!, b[offset + 2]!, b[offset + 3]!)
}

function skipString(dv: DataView, pos: number, end: number): number {
  if (pos + 4 > end) fail('truncated string header', pos)
  const len = dv.getUint32(pos, true)
  if (len > VOX_LIMITS.maxStringBytes || pos + 4 + len > end) fail('string exceeds bounds', pos)
  return pos + 4 + len
}

function skipDict(dv: DataView, pos: number, end: number): number {
  if (pos + 4 > end) fail('truncated dict header', pos)
  const count = dv.getUint32(pos, true)
  if (count > VOX_LIMITS.maxDictEntries) fail('dict has too many entries', pos)
  let p = pos + 4
  for (let i = 0; i < count; i++) {
    p = skipString(dv, p, end)
    p = skipString(dv, p, end)
  }
  return p
}

/**
 * Validates a MagicaVoxel `.vox` binary (magic, version, chunk bounds, model dimensions/volume,
 * voxel count, palette/layers, and acyclic `nTRN`/`nGRP`/`nSHP` scene graph).
 */
export function scanVox(bytes: Uint8Array): VoxScan {
  if (bytes.byteLength > VOX_LIMITS.maxBytes) fail('file exceeds the 64 MiB cap')
  if (bytes.byteLength < 20) fail('file is truncated')

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== VOX_MAGIC) fail('not a MagicaVoxel .vox file', 0)
  const version = dv.getUint32(4, true)
  if (version !== 150 && version !== 200) fail(`unsupported .vox version (${version})`, 4)

  const mainId = readChunkId(bytes, 8)
  if (mainId !== 'MAIN') fail('missing MAIN chunk', 8)
  const mainContentSize = dv.getUint32(12, true)
  const mainChildrenSize = dv.getUint32(16, true)
  const mainStart = 20
  if (mainContentSize > bytes.byteLength - mainStart) fail('MAIN content runs past end of file', 12)
  const childrenStart = mainStart + mainContentSize
  if (mainChildrenSize > bytes.byteLength - childrenStart) fail('MAIN children run past end of file', 16)
  const childrenEnd = childrenStart + mainChildrenSize
  if (childrenEnd !== bytes.byteLength) fail('unexpected trailing bytes after MAIN chunk', childrenEnd)

  let offset = childrenStart
  let chunks = 0
  let models = 0
  let totalVolume = 0
  let totalVoxels = 0
  let maxX = 0
  let maxY = 0
  let maxZ = 0
  let customPalette = false
  let layers = 0
  const usedColors = new Uint8Array(256)
  let awaitingXyzi = false
  const modelVolumes: number[] = []

  const nodeIds = new Set<number>()
  const nodeEdges = new Map<number, number[]>()
  const nodeModelRefs = new Map<number, number[]>()
  const shapeModelRefs: number[] = []

  while (offset < childrenEnd) {
    if (++chunks > VOX_LIMITS.maxChunks) fail('too many chunks', offset)
    if (offset + 12 > childrenEnd) fail('truncated chunk header', offset)
    const id = readChunkId(bytes, offset)
    const contentSize = dv.getUint32(offset + 4, true)
    const childSize = dv.getUint32(offset + 8, true)
    if (childSize !== 0) fail(`${id} chunk must not have child chunks`, offset + 8)
    const contentStart = offset + 12
    if (contentSize > childrenEnd - contentStart) fail(`${id} chunk content runs past MAIN`, offset)
    const contentEnd = contentStart + contentSize

    if (id === 'SIZE') {
      if (awaitingXyzi) fail('SIZE chunk missing preceding XYZI', contentStart)
      if (contentSize !== 12) fail('SIZE chunk must be 12 bytes', contentStart)
      const x = dv.getUint32(contentStart, true)
      const y = dv.getUint32(contentStart + 4, true)
      const z = dv.getUint32(contentStart + 8, true)
      if (x === 0 || y === 0 || z === 0 || x > VOX_LIMITS.maxModelDim || y > VOX_LIMITS.maxModelDim || z > VOX_LIMITS.maxModelDim) {
        fail(`SIZE dimensions out of range (${x}x${y}x${z})`, contentStart)
      }
      const vol = x * y * z
      if (vol > VOX_LIMITS.maxModelVolume) fail('model volume exceeds cap', contentStart)
      totalVolume += vol
      if (totalVolume > VOX_LIMITS.maxTotalVolume) fail('total model volume exceeds cap', contentStart)
      modelVolumes.push(vol)
      models++
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
      awaitingXyzi = true
    } else if (id === 'XYZI') {
      if (!awaitingXyzi || models === 0) fail('XYZI chunk without preceding SIZE', contentStart)
      if (contentSize < 4) fail('XYZI chunk is truncated', contentStart)
      const numVoxels = dv.getUint32(contentStart, true)
      if (numVoxels > VOX_LIMITS.maxVoxels || contentSize !== 4 + numVoxels * 4) {
        fail('XYZI voxel count exceeds bounds', contentStart)
      }
      totalVoxels += numVoxels
      if (totalVoxels > VOX_LIMITS.maxVoxels) fail('total voxel count exceeds cap', contentStart)
      for (let v = 0; v < numVoxels; v++) {
        usedColors[bytes[contentStart + 4 + v * 4 + 3]!] = 1
      }
      awaitingXyzi = false
    } else if (id === 'RGBA') {
      if (contentSize !== 1024) fail('RGBA palette chunk must be 1024 bytes', contentStart)
      customPalette = true
    } else if (id === 'LAYR') {
      layers++
    } else if (id === 'nTRN') {
      if (contentSize < 4) fail('nTRN chunk is truncated', contentStart)
      const nodeId = dv.getUint32(contentStart, true)
      if (nodeIds.has(nodeId)) fail(`duplicate scene node id ${nodeId}`, contentStart)
      if (nodeIds.size >= VOX_LIMITS.maxNodes) fail('too many scene nodes', contentStart)
      let p = skipDict(dv, contentStart + 4, contentEnd)
      if (p + 16 > contentEnd) fail('nTRN node fields are truncated', p)
      const childNodeId = dv.getUint32(p, true)
      p += 12 // childNodeId + reservedId + layerId
      const numFrames = dv.getUint32(p, true)
      p += 4
      if (numFrames > VOX_LIMITS.maxFrames) fail('nTRN has too many frames', p)
      for (let f = 0; f < numFrames; f++) p = skipDict(dv, p, contentEnd)
      if (p !== contentEnd) fail('nTRN chunk has unexpected trailing bytes', p)
      nodeIds.add(nodeId)
      nodeEdges.set(nodeId, [childNodeId])
    } else if (id === 'nGRP') {
      if (contentSize < 4) fail('nGRP chunk is truncated', contentStart)
      const nodeId = dv.getUint32(contentStart, true)
      if (nodeIds.has(nodeId)) fail(`duplicate scene node id ${nodeId}`, contentStart)
      if (nodeIds.size >= VOX_LIMITS.maxNodes) fail('too many scene nodes', contentStart)
      const p = skipDict(dv, contentStart + 4, contentEnd)
      if (p + 4 > contentEnd) fail('nGRP child count is truncated', p)
      const numChildren = dv.getUint32(p, true)
      const listStart = p + 4
      if (numChildren > VOX_LIMITS.maxChildren || listStart + numChildren * 4 !== contentEnd) {
        fail('nGRP child list exceeds bounds', listStart)
      }
      const children: number[] = []
      for (let c = 0; c < numChildren; c++) {
        children.push(dv.getUint32(listStart + c * 4, true))
      }
      nodeIds.add(nodeId)
      nodeEdges.set(nodeId, children)
    } else if (id === 'nSHP') {
      if (contentSize < 4) fail('nSHP chunk is truncated', contentStart)
      const nodeId = dv.getUint32(contentStart, true)
      if (nodeIds.has(nodeId)) fail(`duplicate scene node id ${nodeId}`, contentStart)
      if (nodeIds.size >= VOX_LIMITS.maxNodes) fail('too many scene nodes', contentStart)
      let p = skipDict(dv, contentStart + 4, contentEnd)
      if (p + 4 > contentEnd) fail('nSHP model count is truncated', p)
      const numModels = dv.getUint32(p, true)
      p += 4
      if (numModels > VOX_LIMITS.maxChunks) fail('nSHP has too many models', p)
      const refs: number[] = []
      for (let m = 0; m < numModels; m++) {
        if (p + 4 > contentEnd) fail('nSHP model entry is truncated', p)
        const modelId = dv.getUint32(p, true)
        refs.push(modelId)
        shapeModelRefs.push(modelId)
        p = skipDict(dv, p + 4, contentEnd)
      }
      if (p !== contentEnd) fail('nSHP chunk has unexpected trailing bytes', p)
      nodeIds.add(nodeId)
      nodeEdges.set(nodeId, [])
      nodeModelRefs.set(nodeId, refs)
    }

    offset = contentEnd
  }

  if (awaitingXyzi) fail('trailing SIZE chunk missing XYZI')
  if (models === 0) fail('file contains no voxel models')
  if (nodeIds.size > 0 && !nodeIds.has(0)) fail('scene graph is missing root node 0')
  for (const modelId of shapeModelRefs) {
    if (modelId >= models) fail(`nSHP references missing model ${modelId}`)
  }

  // Validate scene graph has no cycles, dangling node refs, excessive nesting depth, or diamond DAG blowup.
  const state = new Map<number, 1 | 2>() // 1 = visiting, 2 = done
  const expanded = new Map<number, { instances: number; volume: number }>()
  const visit = (id: number, depth: number): { instances: number; volume: number } => {
    if (depth > VOX_LIMITS.maxDepth) fail('scene graph nesting exceeds depth cap')
    const st = state.get(id)
    if (st === 1) fail(`scene graph contains a cycle at node ${id}`)
    if (st === 2) return expanded.get(id)!
    const edges = nodeEdges.get(id)
    if (!edges) fail(`scene graph references missing node ${id}`)
    state.set(id, 1)
    let instances = 1
    let volume = 0
    for (const modelId of nodeModelRefs.get(id) ?? []) {
      volume += modelVolumes[modelId] ?? 0
    }
    for (const child of edges) {
      const sub = visit(child, depth + 1)
      instances += sub.instances
      volume += sub.volume
      if (instances > VOX_LIMITS.maxNodes) fail('scene graph expanded instance count exceeds cap')
      if (volume > VOX_LIMITS.maxTotalVolume) fail('scene graph expanded volume exceeds cap')
    }
    const result = { instances, volume }
    expanded.set(id, result)
    state.set(id, 2)
    return result
  }
  for (const id of nodeIds) {
    if (!state.has(id)) visit(id, 0)
  }

  let paletteColors = 0
  for (let i = 0; i < 256; i++) paletteColors += usedColors[i]!

  return {
    version,
    models,
    voxels: totalVoxels,
    dimensions: { x: maxX, y: maxY, z: maxZ },
    customPalette,
    paletteColors,
    sceneNodes: nodeIds.size,
    layers,
  }
}
