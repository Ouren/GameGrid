/** Clean-room Tiled (`.tmx`, `.tmj`, `.tsj`) bounded metadata analyzer. Never touches `fs`. */
import { inflateSync } from 'node:zlib'

import { MAX_TILED_BYTES, parseTiled } from '@/engine/tiled/parse'

import { resolveRelativeTargetPath } from './relativePath'
import type { Analyzer, ReferenceOut } from './types'

const TILED_EXTS = new Set(['tmx', 'tmj', 'tsj'])
const extOf = (ext?: string | null) => (ext ?? '').toLowerCase().replace(/^\./, '')

export const tiledAnalyzer: Analyzer = {
  id: 'tiled',
  version: 1,
  exts: ['tmx', 'tmj', 'tsj'],
  accepts: (file) => TILED_EXTS.has(extOf(file.ext)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const ext = extOf(file.ext)
    const bytes = await access.readBytes(file.id, MAX_TILED_BYTES)
    signal?.throwIfAborted()
    const parsed = parseTiled(bytes, ext, (comp, maxOut) => new Uint8Array(inflateSync(comp, { maxOutputLength: maxOut })))
    if (!parsed) return { tags: [], metadata: {}, notApplicable: true }

    const references: ReferenceOut[] = []
    const seen = new Set<string>()
    const addRef = async (kind: string, rawPath?: string) => {
      if (!rawPath) return
      signal?.throwIfAborted()
      const sibling = await access.resolveSibling(file.id, rawPath).catch(() => null)
      const targetPath = sibling?.relPath ?? resolveRelativeTargetPath(file.relPath, rawPath)
      const key = `${kind}:${targetPath ?? ''}`
      if (targetPath && !seen.has(key)) {
        seen.add(key)
        references.push({ kind, targetPath })
      }
    }

    for (const ts of parsed.tilesets) {
      if (ts.source) await addRef('tileset', ts.source)
      if (ts.image) await addRef('texture', ts.image)
    }

    const tags = ['tiled', parsed.kind === 'map' ? 'tilemap' : 'tileset']
    if (parsed.objectCount > 0) tags.push('objects')

    return {
      tags,
      metadata: {
        kind: parsed.kind,
        format: parsed.format,
        ...(parsed.orientation ? { orientation: parsed.orientation } : {}),
        width: parsed.width,
        height: parsed.height,
        tileWidth: parsed.tileWidth,
        tileHeight: parsed.tileHeight,
        tileLayerCount: parsed.tileLayerCount,
        layerCount: parsed.layers.length,
        tilesetCount: parsed.tilesets.length,
        objectCount: parsed.objectCount,
        layerNames: parsed.layers.map((l) => l.name).slice(0, 64),
        tilesetNames: parsed.tilesets
          .map((t) => t.name ?? t.source ?? t.image)
          .filter((n): n is string => Boolean(n))
          .slice(0, 64),
      },
      ...(references.length ? { references } : {}),
    }
  },
}
