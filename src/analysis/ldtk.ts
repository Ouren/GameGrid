/** Clean-room LDtk (`.ldtk`, `.ldtkl`) bounded metadata analyzer. Never touches `fs`. */
import { MAX_LDTK_BYTES, parseLdtk } from '@/engine/ldtk/parse'

import { resolveRelativeTargetPath } from './relativePath'
import type { Analyzer, ReferenceOut } from './types'

const LDTK_EXTS = new Set(['ldtk', 'ldtkl'])
const extOf = (ext?: string | null) => (ext ?? '').toLowerCase().replace(/^\./, '')

export const ldtkAnalyzer: Analyzer = {
  id: 'ldtk',
  version: 1,
  exts: ['ldtk', 'ldtkl'],
  accepts: (file) => LDTK_EXTS.has(extOf(file.ext)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const ext = extOf(file.ext)
    const bytes = await access.readBytes(file.id, MAX_LDTK_BYTES)
    signal?.throwIfAborted()
    const parsed = parseLdtk(bytes, ext)

    const references: ReferenceOut[] = []
    const seen = new Set<string>()
    const addRef = async (kind: string, rawPath: string) => {
      signal?.throwIfAborted()
      const sibling = await access.resolveSibling(file.id, rawPath).catch(() => null)
      const targetPath = sibling?.relPath ?? resolveRelativeTargetPath(file.relPath, rawPath)
      const key = `${kind}:${targetPath ?? ''}`
      if (targetPath && !seen.has(key)) {
        seen.add(key)
        references.push({ kind, targetPath })
      }
    }

    for (const relTex of parsed.tilesetPaths) await addRef('texture', relTex)
    for (const relLvl of parsed.externalLevelPaths) await addRef('level', relLvl)

    const tags = ['ldtk', 'tilemap']
    if (parsed.kind === 'level') tags.push('level')

    return {
      tags,
      metadata: {
        kind: parsed.kind,
        ...(parsed.jsonVersion ? { jsonVersion: parsed.jsonVersion } : {}),
        ...(parsed.worldLayout ? { worldLayout: parsed.worldLayout } : {}),
        defaultGridSize: parsed.defaultGridSize,
        levelCount: parsed.levels.length,
        tilesetCount: parsed.tilesets.length,
        entityDefCount: parsed.entityDefs.length,
        enumCount: parsed.enumCount,
        levelNames: parsed.levels.map((l) => l.identifier).slice(0, 64),
        tilesetNames: parsed.tilesets.map((t) => t.identifier).slice(0, 64),
      },
      ...(references.length ? { references } : {}),
    }
  },
}
