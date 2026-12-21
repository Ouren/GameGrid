import { createHash } from 'node:crypto'

import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { parseBlenderBuffer } from '@/engine/blender/parse'
import { parseUsdBuffer } from '@/engine/usd/parse'
import {
  eligibleBaseHex,
  isCandidatePosterable,
  isPosterMetaEligible,
  MODEL_PREVIEW_MAX_BYTES,
  POSTER_EXTENSIONS,
  POSTER_MAX_BYTES,
  posterHexForCandidate,
} from '@/preview/posterPolicy'
import {
  clearPosterFailure,
  createPosterRuntimeState,
  handlePosterFailed,
  POSTER_MAX_TRIES,
  POSTER_RENDERER_VERSION,
  POSTER_RETRY_DELAYS_MS,
} from '@/runtime/posters'

const SHA_A = `sha256:${'a'.repeat(64)}`
const SHA_B = `sha256:${'b'.repeat(64)}`

function mockPayload(opts: {
  meta?: Record<string, unknown> | null
  error?: string | null
  depChecksums?: string[]
  depKinds?: string[]
}) {
  const find = vi.fn(async (args: { collection: string }) => {
    if (args.collection === 'file-metadata') {
      return { docs: opts.meta !== undefined ? [{ data: opts.meta, error: opts.error ?? null }] : [] }
    }
    if (args.collection === 'file-references') {
      return {
        docs: (opts.depChecksums ?? []).map((_, idx) => ({
          id: 500 + idx,
          kind: opts.depKinds?.[idx] ?? 'texture',
          targetFileId: String(100 + idx),
          targetKey: null,
          targetPath: `dep_${idx}`,
        })),
      }
    }
    if (args.collection === 'files') {
      return {
        docs: (opts.depChecksums ?? []).map((checksum, idx) => ({
          id: 100 + idx,
          name: `tex_${idx}.png`,
          relPath: `tex_${idx}.png`,
          ext: 'png',
          class: 'asset',
          status: 'present',
          checksum,
        })),
      }
    }
    return { docs: [] }
  })
  return { payload: { find } as unknown as Payload, find }
}

describe('engine-neutral Poster Policy', () => {
  it('exposes unified size caps and includes Godot + Unity + 3D model extensions', () => {
    expect(POSTER_RENDERER_VERSION).toBe(3)
    expect(POSTER_MAX_BYTES.glb).toBe(512 * 1024 * 1024)
    expect(POSTER_MAX_BYTES.fbx).toBe(MODEL_PREVIEW_MAX_BYTES)
    expect(POSTER_MAX_BYTES.gdshader).toBe(256 * 1024)
    for (const ext of ['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply', 'dae', 'tscn', 'escn', 'tres', 'material', 'gdshader', 'unity', 'prefab', 'mat']) {
      expect(POSTER_EXTENSIONS.has(ext)).toBe(true)
    }
    expect(eligibleBaseHex({ id: 1, ext: 'glb', size: 100, checksum: SHA_A })).toBe('a'.repeat(64))
    expect(eligibleBaseHex({ id: 2, ext: 'fbx', size: MODEL_PREVIEW_MAX_BYTES + 1, checksum: SHA_A })).toBeNull()
    expect(eligibleBaseHex({ id: 3, ext: 'png', size: 100, checksum: SHA_A })).toBeNull()
  })

  it('fast-paths standalone 3D models with zero file-metadata DB queries', async () => {
    const { payload, find } = mockPayload({})
    expect(await isCandidatePosterable(payload, { id: 1, ext: 'glb', size: 100, checksum: SHA_A })).toBe(true)
    expect(await isCandidatePosterable(payload, { id: 2, ext: 'fbx', size: 100, checksum: SHA_A })).toBe(true)
    expect(find).not.toHaveBeenCalled()
  })

  it('evaluates Godot and Unity metadata eligibility uniformly', async () => {
    expect(isPosterMetaEligible('gdshader', { compatibility: 'partial' })).toBe(true)
    expect(isPosterMetaEligible('gdshader', { compatibility: 'unsupported' })).toBe(false)
    expect(isPosterMetaEligible('tscn', { scene3d: { nodes: [] } })).toBe(true)
    expect(isPosterMetaEligible('escn', { scene2d: { nodes: [] } })).toBe(false)
    expect(isPosterMetaEligible('tres', { material: { previewSupport: 'full' } })).toBe(true)
    expect(isPosterMetaEligible('tres', { material: { previewSupport: 'unsupported' } })).toBe(false)
    expect(isPosterMetaEligible('unity', { scene3d: { nodes: [] } })).toBe(false)
    expect(isPosterMetaEligible('prefab', { scene3d: { nodes: [{ name: 'Light', parent: -1, light: { kind: 'point' } }] } })).toBe(false)
    expect(isPosterMetaEligible('unity', { scene3d: { nodes: [{ name: 'Cube', parent: -1, primitive: { kind: 'box' } }] } })).toBe(true)
    expect(isPosterMetaEligible('prefab', { scene3d: { nodes: [{ name: 'Mesh', parent: -1, meshGuid: 'abc' }] } })).toBe(true)
    expect(isPosterMetaEligible('prefab', { scene3d: { nodes: [{ name: 'Nested', parent: -1, prefabGuid: 'def' }] } })).toBe(true)
    expect(isPosterMetaEligible('prefab', {})).toBe(false)
    expect(isPosterMetaEligible('mat', { pbrMaterial: { albedo: [1, 1, 1, 1] } })).toBe(true)
    expect(isPosterMetaEligible('mat', {})).toBe(false)

    const { payload, find } = mockPayload({ meta: { pbrMaterial: { albedo: [1, 1, 1, 1] } } })
    expect(await isCandidatePosterable(payload, { id: 9, ext: 'mat', size: 1024, checksum: SHA_A })).toBe(true)
    expect(find).toHaveBeenCalledTimes(1)
  })

  it('folds dependency checksums into the poster hex for engine files only', async () => {
    const { payload: glbPayload, find: glbFind } = mockPayload({ depChecksums: [SHA_B] })
    expect(await posterHexForCandidate(glbPayload, { id: 1, ext: 'glb', size: 100, checksum: SHA_A })).toBe('a'.repeat(64))
    expect(glbFind).not.toHaveBeenCalled()

    const { payload: unityPayload } = mockPayload({ depChecksums: [SHA_B] })
    const expected = createHash('sha256').update('a'.repeat(64)).update('\0').update(SHA_B).digest('hex')
    expect(await posterHexForCandidate(unityPayload, { id: 2, ext: 'mat', size: 100, checksum: SHA_A })).toBe(expected)

    const { payload: meshDepPayload } = mockPayload({ depChecksums: [SHA_B], depKinds: ['mesh'] })
    expect(await posterHexForCandidate(meshDepPayload, { id: 3, ext: 'unity', size: 100, checksum: SHA_A })).toBe(expected)

    const { payload: prefabDepPayload } = mockPayload({ depChecksums: [SHA_B], depKinds: ['prefab'] })
    expect(await posterHexForCandidate(prefabDepPayload, { id: 4, ext: 'prefab', size: 100, checksum: SHA_A })).toBe(expected)
  })

  it('regression: includes mtl, usd*, and blend in poster policy with dependency checksum invalidation', async () => {
    for (const ext of ['mtl', 'usd', 'usda', 'usdc', 'usdz', 'blend']) {
      expect(POSTER_EXTENSIONS.has(ext)).toBe(true)
    }
    expect(isPosterMetaEligible('mtl', { materialDefs: [{ name: 'M' }] })).toBe(true)
    expect(isPosterMetaEligible('mtl', {})).toBe(false)
    expect(isPosterMetaEligible('usda', { materials: [{ name: 'M' }] })).toBe(true)
    expect(isPosterMetaEligible('usda', { textures: ['tex/albedo.png'] })).toBe(true)
    expect(isPosterMetaEligible('usda', { texturePaths: ['tex/albedo.png'] })).toBe(false)
    expect(isPosterMetaEligible('usda', {})).toBe(false)
    expect(isPosterMetaEligible('blend', { externalImages: ['//tex/albedo.png'] })).toBe(true)
    expect(isPosterMetaEligible('blend', { materials: ['M'], externalImages: [] })).toBe(false)
    expect(isPosterMetaEligible('blend', { imageNames: ['albedo.png'] })).toBe(false)
    expect(isPosterMetaEligible('blend', {})).toBe(false)

    // Round-trip real parser output shapes into Poster Policy eligibility.
    const usdaBytes = new TextEncoder().encode('#usda 1.0\ndef Mesh "Crate" { asset inputs:file = @./crate_albedo.png@ }\n')
    const usdMeta = parseUsdBuffer(usdaBytes, 'usda')
    expect(usdMeta.textures).toContain('./crate_albedo.png')
    expect(isPosterMetaEligible('usda', usdMeta as unknown as Record<string, unknown>)).toBe(true)

    const blendEmpty = new TextEncoder().encode('BLENDER-v306ENDB\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00')
    const blendMeta = parseBlenderBuffer(blendEmpty)
    expect(isPosterMetaEligible('blend', blendMeta as unknown as Record<string, unknown>)).toBe(false)

    const expected = createHash('sha256').update('a'.repeat(64)).update('\0').update(SHA_B).digest('hex')
    const { payload: usdPayload } = mockPayload({ depChecksums: [SHA_B], depKinds: ['usd-texture'] })
    expect(await posterHexForCandidate(usdPayload, { id: 5, ext: 'usda', size: 100, checksum: SHA_A })).toBe(expected)
    const { payload: blendPayload } = mockPayload({ depChecksums: [SHA_B], depKinds: ['external-texture'] })
    expect(await posterHexForCandidate(blendPayload, { id: 6, ext: 'blend', size: 100, checksum: SHA_A })).toBe(expected)
  })

  it('tracks deterministic retry backoff, nosniff headers, and body size caps with injected clock', async () => {
    let clock = 1_000
    const state = createPosterRuntimeState({ now: () => clock })
    const findByID = vi.fn(async () => ({ id: 42, ext: 'glb', size: 100, checksum: SHA_A }))
    const payload = { findByID } as unknown as Payload

    const postFailed = (body: string) =>
      handlePosterFailed(
        payload,
        new Request('http://localhost/runtime/posters/failed', {
          method: 'POST',
          headers: { origin: 'http://localhost', host: 'localhost', 'content-type': 'application/json' },
          body,
        }),
        state,
      )

    const tooBig = await postFailed(JSON.stringify({ fileRecordId: 42, reason: `poster:failed:${'x'.repeat(2100)}` }))
    expect(tooBig.status).toBe(413)
    expect(tooBig.headers.get('X-Content-Type-Options')).toBe('nosniff')

    const r1 = await postFailed(JSON.stringify({ fileRecordId: 42, reason: 'poster:failed:timeout' }))
    expect(r1.status).toBe(204)
    expect(r1.headers.get('X-Content-Type-Options')).toBe('nosniff')
    const key = `${'a'.repeat(64)}:${POSTER_RENDERER_VERSION}`
    expect(state.failures.get(key)).toEqual({ tries: 1, retryAt: 1_000 + POSTER_RETRY_DELAYS_MS[0] })

    clock += 10
    await postFailed(JSON.stringify({ fileRecordId: 42, reason: 'poster:failed:webgl' }))
    expect(state.failures.get(key)?.tries).toBe(2)

    await postFailed(JSON.stringify({ fileRecordId: 42, reason: 'poster:failed:crash' }))
    expect(state.failures.get(key)?.tries).toBe(POSTER_MAX_TRIES)

    clearPosterFailure('a'.repeat(64), state)
    expect(state.failures.has(key)).toBe(false)
  })
})
