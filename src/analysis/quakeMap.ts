/**
 * Quake-family `.map` analyzer (docs/engines/quake.md §1.0, §5). The extension is shared with source
 * maps and linker maps, so a file is first judged by its name and a bounded head; anything else is
 * "not applicable" and leaves no row, tag or error. Only the map itself is ever opened: no WAD,
 * shader script or texture it names. Parsing and geometry run through offloadQuakeMap. No thumbnail.
 */
import { EngineParseError } from '@/engine/errors'
import { QUAKE_LIMITS, sniffMap } from '@/engine/quake'
import { offloadQuakeMap, QuakeMemoryError, type QuakeOffloadOptions } from '@/jobs/offload'
import { WorkerTimeoutError } from '@/jobs/workerPool'
import { isCodeFile } from '@/lib/codeFiles'

import { extOf, notApplicable, readHeadToJudge, withoutPaths } from './quakeRead'
import type { AnalysisResult, Analyzer } from './types'

const SUFFIX = '.map'
const VERSION = 1

/** `options` are the worker limits; only tests change them. */
export const createQuakeMapAnalyzer = (options: QuakeOffloadOptions = {}): Analyzer => ({
  id: 'quake-map',
  version: VERSION,
  accepts: (file) => extOf(file) === 'map',

  async analyze({ file, access, signal, previousError }): Promise<AnalysisResult> {
    signal?.throwIfAborted()
    // The map of a code file (a source map) can hold its source: it is never opened.
    const stem = file.name.toLowerCase().endsWith(SUFFIX) ? file.name.slice(0, -SUFFIX.length) : file.name
    if (isCodeFile(stem)) return notApplicable()
    const size = file.size ?? 0
    if (size <= 0) return notApplicable()
    const head = await readHeadToJudge(access, file.id, Math.min(size, QUAKE_LIMITS.sniffBytes))
    signal?.throwIfAborted()
    const kind = sniffMap(head)
    if (kind === 'not-map') return notApplicable()
    // Size limits and errors only from here: the file is a map.
    if (kind === 'doom3-map') throw new EngineParseError('quake', 'unsupported map dialect')
    if (size > QUAKE_LIMITS.mapBytes) return { tags: ['quake', 'quake-map'], metadata: { kind: 'quake-map', tooLarge: true } }

    const bytes = await withoutPaths(() => access.readBytes(file.id, QUAKE_LIMITS.mapBytes))
    signal?.throwIfAborted()
    // A note names the kind of stop, these bytes and this analyzer version, so no other stop counts.
    const note = (what: string): string => `quake: the map worker ${what} (${file.checksum}, version ${VERSION})`
    const notes = { time: note('was stopped at its time limit'), memory: note('ran out of memory') }
    const stoppedBefore = (['time', 'memory'] as const).find((kind) => previousError === notes[kind])
    try {
      const { tags, metadata } = await offloadQuakeMap(bytes, signal, { ...options, stoppedBefore })
      signal?.throwIfAborted()
      return { tags, metadata: { ...metadata } }
    } catch (e) {
      // Stored on the row as the error: if a later run is stopped the same way, it is tooComplex.
      if (e instanceof WorkerTimeoutError) throw new Error(notes.time)
      if (e instanceof QuakeMemoryError) throw new Error(notes.memory)
      throw e
    }
  },
})

export const quakeMapAnalyzer: Analyzer = createQuakeMapAnalyzer()
