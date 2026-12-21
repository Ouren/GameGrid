import { promisify } from 'node:util'
import zlib from 'node:zlib'

import { isBlenderMagic, MAX_BLEND_BYTES, parseBlenderBuffer } from '@/engine/blender/parse'

import { notApplicable } from './quakeRead'
import { resolveRelativeTargetPath } from './relativePath'
import type { Analyzer, FileDoc, ReferenceOut } from './types'

const gunzipAsync = promisify(zlib.gunzip)
const rawZstdDecompress = (zlib as unknown as {
  zstdDecompress?: (buf: Uint8Array, opts: { maxOutputLength: number }, cb: (err: Error | null, res: Buffer) => void) => void
}).zstdDecompress
const zstdDecompressAsync = rawZstdDecompress ? promisify(rawZstdDecompress) : null

const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

function resolveBlendRef(baseRelPath: string | null | undefined, raw: string): string | null {
  const cleaned = raw.trim().replace(/\\/g, '/')
  if (!cleaned) return null
  // Blender prefixes project-relative paths with `//`.
  if (cleaned.startsWith('//')) return resolveRelativeTargetPath(baseRelPath, cleaned.slice(2))
  return resolveRelativeTargetPath(baseRelPath, cleaned)
}

async function tryDecompressBlend(bytes: Uint8Array): Promise<{ data: Uint8Array; compressed: boolean; unsupportedCompression?: string }> {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      const data = await gunzipAsync(bytes, { maxOutputLength: MAX_BLEND_BYTES })
      return { data, compressed: true }
    } catch {
      return { data: bytes, compressed: true, unsupportedCompression: 'gzip' }
    }
  }
  if (bytes.length >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd) {
    if (zstdDecompressAsync) {
      try {
        const data = await zstdDecompressAsync(bytes, { maxOutputLength: MAX_BLEND_BYTES })
        return { data, compressed: true }
      } catch {
        return { data: bytes, compressed: true, unsupportedCompression: 'zstd' }
      }
    }
    return { data: bytes, compressed: true, unsupportedCompression: 'zstd' }
  }
  return { data: bytes, compressed: false }
}

/** Clean-room Blender `.blend` header + DNA BHead analyzer (`src/engine/blender/parse.ts`). */
export const blenderAnalyzer: Analyzer = {
  id: 'blender',
  version: 2,
  exts: ['blend'],
  accepts: (file) => extOf(file) === 'blend',
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    if (typeof file.size === 'number' && file.size > MAX_BLEND_BYTES) {
      return {
        tags: ['blender', 'blend-oversized'],
        metadata: {
          format: 'blend',
          version: 'unknown',
          pointerSize: 8,
          endian: 'little',
          blockCount: 0,
          counts: { scenes: 0, objects: 0, meshes: 0, materials: 0, images: 0, armatures: 0, actions: 0, cameras: 0, lights: 0, collections: 0, libraries: 0, nodeTrees: 0 },
          scenes: [],
          materials: [],
          libraries: [],
          externalImages: [],
          packedImages: 0,
          truncated: true,
        },
      }
    }

    const rawBytes = await access.readBytes(file.id, MAX_BLEND_BYTES)
    const { data, compressed, unsupportedCompression } = await tryDecompressBlend(rawBytes)

    if (unsupportedCompression) {
      return {
        tags: ['blender', `blend-${unsupportedCompression}`],
        metadata: {
          format: 'blend',
          version: 'unknown',
          pointerSize: 8,
          endian: 'little',
          compressed: true,
          compression: unsupportedCompression,
          blockCount: 0,
          counts: { scenes: 0, objects: 0, meshes: 0, materials: 0, images: 0, armatures: 0, actions: 0, cameras: 0, lights: 0, collections: 0, libraries: 0, nodeTrees: 0 },
          scenes: [],
          materials: [],
          libraries: [],
          externalImages: [],
          packedImages: 0,
          truncated: true,
        },
      }
    }

    if (!isBlenderMagic(data)) return notApplicable()

    const meta = parseBlenderBuffer(data, compressed)
    const references: ReferenceOut[] = []
    const seen = new Set<string>()
    for (const lib of meta.libraries) {
      const targetPath = resolveBlendRef(file.relPath, lib)
      if (targetPath && !seen.has(`lib:${targetPath}`)) {
        seen.add(`lib:${targetPath}`)
        references.push({ kind: 'linked-library', targetPath })
      }
    }
    for (const img of meta.externalImages) {
      const targetPath = resolveBlendRef(file.relPath, img)
      if (targetPath && !seen.has(`img:${targetPath}`)) {
        seen.add(`img:${targetPath}`)
        references.push({ kind: 'external-texture', targetPath })
      }
    }

    const tags = ['blender']
    if (compressed) tags.push('blend-compressed')
    if (meta.counts.armatures > 0 || meta.counts.actions > 0) tags.push('rigged')
    if (meta.counts.libraries > 0) tags.push('linked')

    return {
      tags,
      metadata: meta as unknown as Record<string, unknown>,
      references,
    }
  },
}
