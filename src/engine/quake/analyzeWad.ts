/**
 * A parsed WAD to the stored `quake-wad` result (docs/engines/quake.md §1.2, §5). Pure: the caller
 * does the reading, whole or by ranges. A texture is listed under its directory name, the one lumps
 * are looked up by; the miptex header name is used only when the directory name is empty.
 */
import { QUAKE_STORE_LIMITS } from './analyze'
import { storedName } from './storedText'
import type { MiptexResult, WadEntry, WadHeader, WadKind } from './types'

export type WadUnsupportedReason = 'compression' | 'out-of-bounds' | Extract<MiptexResult, { ok: false }>['reason']

export interface QuakeWadMetadata {
  kind: 'quake-wad'
  flavour: WadKind
  entries: number
  textures: { name: string; width: number; height: number }[]
  texturesTruncated: boolean
  byType: { type: number; count: number }[]
  unsupported: { reason: WadUnsupportedReason; count: number }[]
  /** True when something was left out: a cut list, or headers that were not read. */
  truncated: boolean
}

export interface QuakeWadAnalysis {
  tags: string[]
  metadata: QuakeWadMetadata
}

/**
 * `miptex[i]` is the checked header of `entries[i]` when it is a miptex whose header was read, else
 * undefined. `partialRead` says the caller read the file by ranges.
 */
export function describeQuakeWad(header: WadHeader, entries: readonly WadEntry[], miptex: readonly (MiptexResult | undefined)[], partialRead: boolean): QuakeWadAnalysis {
  const textures: QuakeWadMetadata['textures'] = []
  const byType = new Map<number, number>()
  const unsupported = new Map<WadUnsupportedReason, number>()
  const reject = (reason: WadUnsupportedReason) => unsupported.set(reason, (unsupported.get(reason) ?? 0) + 1)
  let texturesTruncated = false

  entries.forEach((entry, i) => {
    byType.set(entry.type, (byType.get(entry.type) ?? 0) + 1)
    if (entry.kind === 'unsupported-compression') reject('compression')
    else if (entry.kind === 'out-of-bounds') reject('out-of-bounds')
    if (entry.kind !== 'miptex') return
    const result = miptex[i]
    if (result && !result.ok) reject(result.reason)
    else if (!result || textures.length >= QUAKE_STORE_LIMITS.wadTextures) texturesTruncated = true
    else textures.push({ name: storedName(entry.name || result.name).text, width: result.width, height: result.height })
  })

  return {
    tags: ['quake', 'quake-wad', header.kind.toLowerCase()],
    metadata: {
      kind: 'quake-wad',
      flavour: header.kind,
      entries: entries.length,
      textures,
      texturesTruncated,
      byType: [...byType].map(([type, count]) => ({ type, count })).sort((a, b) => a.type - b.type),
      unsupported: [...unsupported].map(([reason, count]) => ({ reason, count })).sort((a, b) => (a.reason < b.reason ? -1 : 1)),
      truncated: partialRead || texturesTruncated,
    },
  }
}
