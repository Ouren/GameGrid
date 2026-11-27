/**
 * WAD2 / WAD3 analyzer (docs/engines/quake.md §1.2, §5). A `.wad` with any other magic (Doom's IWAD
 * and PWAD) is "not applicable". Up to QUAKE_WAD_WHOLE_BYTES the file is read whole; a larger one by
 * exact ranges: header, directory and a bounded number of miptex headers. No pixels are decoded.
 */
import { describeQuakeWad, parseMiptexHeader, parseWadDirectory, parseWadHeader, QUAKE_STORE_LIMITS, sniffWad } from '@/engine/quake'
import type { MiptexResult } from '@/engine/quake/types'

import { extOf, notApplicable, readHeadToJudge, readRange, withoutPaths } from './quakeRead'
import type { AnalysisResult, Analyzer } from './types'

export const QUAKE_WAD_WHOLE_BYTES = 64 * 1024 * 1024

const HEADER_BYTES = 12
const MIPTEX_HEADER_BYTES = 40

export const quakeWadAnalyzer: Analyzer = {
  id: 'quake-wad',
  // 2: a path behind an unseen character is cut to its last part too.
  version: 2,
  accepts: (file) => extOf(file) === 'wad',

  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    signal?.throwIfAborted()
    const size = file.size ?? 0
    if (size < HEADER_BYTES) return notApplicable()
    const head = await readHeadToJudge(access, file.id, HEADER_BYTES)
    signal?.throwIfAborted()
    if (sniffWad(head) === null) return notApplicable()

    const whole = size <= QUAKE_WAD_WHOLE_BYTES ? await withoutPaths(() => access.readBytes(file.id, QUAKE_WAD_WHOLE_BYTES)) : undefined
    signal?.throwIfAborted()
    const fileSize = whole ? whole.byteLength : size
    const slice = async (start: number, length: number): Promise<Uint8Array> => {
      if (whole) return whole.subarray(start, start + length)
      if (length === 0) return new Uint8Array(0)
      const bytes = await withoutPaths(() => readRange(access, file.id, start, length))
      signal?.throwIfAborted()
      return bytes
    }

    const header = parseWadHeader(whole ? whole.subarray(0, HEADER_BYTES) : head, fileSize)
    const entries = parseWadDirectory(await slice(header.directoryOffset, header.directoryBytes), header, fileSize)
    const miptex: (MiptexResult | undefined)[] = new Array(entries.length)
    let reads = 0
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!
      if (entry.kind !== 'miptex') continue
      if (!whole && reads >= QUAKE_STORE_LIMITS.rangedMiptexHeaders) break
      // A lump too short for a header is judged without a read.
      const length = entry.diskSize >= MIPTEX_HEADER_BYTES ? MIPTEX_HEADER_BYTES : 0
      if (length > 0) reads++
      miptex[i] = parseMiptexHeader(await slice(entry.offset, length), entry, fileSize, header.kind)
    }
    const { tags, metadata } = describeQuakeWad(header, entries, miptex, !whole)
    return { tags, metadata: { ...metadata } }
  },
}
