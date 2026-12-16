import { MAX_USD_BYTES, parseUsdBuffer } from '@/engine/usd/parse'

import { resolveRelativeTargetPath } from './3dKinds'
import { notApplicable } from './quakeRead'
import type { Analyzer, FileDoc, ReferenceOut } from './types'
import './usdKinds'

const USD_EXTS = ['usd', 'usda', 'usdc', 'usdz'] as const
const USD_EXT_SET = new Set<string>(USD_EXTS)
const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

/** Clean-room OpenUSD analyzer for `.usd`, `.usda`, `.usdc` (Crate header), and `.usdz` (ZIP). */
export const usdAnalyzer: Analyzer = {
  id: 'usd',
  version: 1,
  exts: USD_EXTS,
  accepts: (file) => USD_EXT_SET.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const ext = extOf(file)
    if (typeof file.size === 'number' && file.size > MAX_USD_BYTES) {
      return {
        tags: ['usd', `usd-${ext}`],
        metadata: {
          format: ext === 'usdz' ? 'usdz' : ext === 'usdc' ? 'usdc' : 'usda',
          primCount: 0,
          primCounts: { mesh: 0, xform: 0, material: 0, shader: 0, camera: 0, skeleton: 0, light: 0 },
          variantSets: [],
          subLayers: [],
          payloads: [],
          references: [],
          textures: [],
          truncated: true,
        },
      }
    }

    const bytes = await access.readBytes(file.id, MAX_USD_BYTES)
    let meta
    try {
      meta = parseUsdBuffer(bytes, ext)
    } catch {
      return notApplicable()
    }

    const references: ReferenceOut[] = []
    const seen = new Set<string>()
    const pushRefs = (kind: string, items: string[]) => {
      for (const raw of items) {
        const targetPath = resolveRelativeTargetPath(file.relPath, raw)
        if (targetPath && !seen.has(`${kind}:${targetPath}`)) {
          seen.add(`${kind}:${targetPath}`)
          references.push({ kind, targetPath })
        }
      }
    }

    pushRefs('sublayer', meta.subLayers)
    pushRefs('payload', meta.payloads)
    pushRefs('usd-reference', meta.references)
    pushRefs('usd-texture', meta.textures)

    const tags = ['usd', `usd-${meta.format}`]
    if (meta.primCounts.skeleton > 0) tags.push('rigged')
    if (meta.variantSets.length > 0) tags.push('variants')

    return {
      tags,
      metadata: meta as unknown as Record<string, unknown>,
      references,
    }
  },
}
