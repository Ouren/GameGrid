import { FONT_EXTS, FONT_HEADER_MAX_BYTES, readFontHeader } from '@/engine/font/header'

import { readRange } from './readRange'
import type { Analyzer, FileDoc } from './types'

const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

/** Bounded header analyzer for font files (`.ttf`, `.otf`, `.woff`, `.woff2`). Reads at most 256 KiB. */
export const fontAnalyzer: Analyzer = {
  id: 'font',
  version: 1,
  accepts: (file) => FONT_EXTS.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const cap = typeof file.size === 'number' && file.size > 0 ? Math.min(file.size, FONT_HEADER_MAX_BYTES) : FONT_HEADER_MAX_BYTES
    const headerBytes =
      typeof access.openRead === 'function'
        ? await readRange(access, file.id, 0, cap, signal)
        : (await access.readBytes(file.id, FONT_HEADER_MAX_BYTES)).subarray(0, FONT_HEADER_MAX_BYTES)
    const info = readFontHeader(headerBytes)

    const metadata: Record<string, unknown> = {
      format: info.format,
      outline: info.outline,
      tables: info.tables,
    }
    if (info.glyphs !== undefined) metadata.glyphs = info.glyphs
    if (info.unitsPerEm !== undefined) metadata.unitsPerEm = info.unitsPerEm
    if (info.weightClass !== undefined) metadata.weightClass = info.weightClass
    if (info.italic) metadata.italic = true
    if (info.bold) metadata.bold = true
    if (info.variable) metadata.variable = true
    if (info.family) metadata.family = info.family
    if (info.subfamily) metadata.subfamily = info.subfamily
    if (info.fullName) metadata.fullName = info.fullName
    if (info.version) metadata.version = info.version
    if (info.uncompressedBytes !== undefined) metadata.uncompressedBytes = info.uncompressedBytes

    const tags = ['font', info.format]
    if (info.variable) tags.push('variable-font')
    if (info.bold) tags.push('bold')
    if (info.italic) tags.push('italic')

    return { tags, metadata }
  },
}
