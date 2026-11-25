// Unreal 5 .uasset analyzer (runbook step 6, contract docs/contracts/step-6-engine.md section 4).
// Reads at most LIMITS.unrealHeaderBytes from the start of the file through FileAccess. .umap files
// are not accepted (metadata only, from the file index). Parse failures throw EngineParseError.

import { LIMITS } from '@/engine/limits'
import { readUassetSummary, unrealClassTag } from '@/engine/unreal'

import type { AnalysisResult, Analyzer } from './types'

/** Reads up to `max` bytes from a ranged stream, then cancels it. */
async function readHead(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < max) {
      const { done, value } = await reader.read()
      if (done) break
      const take = Math.min(value.byteLength, max - total)
      chunks.push(take === value.byteLength ? value : value.subarray(0, take))
      total += take
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}

export const unrealAnalyzer: Analyzer = {
  id: 'unreal',
  version: 1,

  accepts(file) {
    return (file.ext ?? '').toLowerCase().replace(/^\./, '') === 'uasset'
  },

  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    // Almost every .uasset fits in the header cap: read those whole (no stream). Only a file known to be
    // larger, or of unknown size, is read as a ranged stream and cut at the cap.
    const small = typeof file.size === 'number' && file.size <= LIMITS.unrealHeaderBytes
    const bytes = small
      ? await access.readBytes(file.id, LIMITS.unrealHeaderBytes)
      : await readHead(await access.openRead(file.id, { start: 0, end: LIMITS.unrealHeaderBytes - 1 }), LIMITS.unrealHeaderBytes)
    if (signal?.aborted) throw new Error('Unreal analysis aborted')
    const s = readUassetSummary(bytes)
    if (!s.supported) {
      return {
        tags: ['unreal', 'unreal-unsupported-version'],
        metadata: { supported: false, legacyVersion: s.legacyVersion, fileVersionUE4: s.fileVersionUE4, fileVersionUE5: s.fileVersionUE5 },
      }
    }
    return {
      tags: ['unreal', unrealClassTag(s.assetClass)],
      metadata: {
        supported: true,
        legacyVersion: s.legacyVersion,
        fileVersionUE4: s.fileVersionUE4,
        fileVersionUE5: s.fileVersionUE5,
        packageName: s.packageName,
        packageFlags: s.packageFlags,
        names: s.names,
        imports: s.imports,
        exports: s.exports,
        assetClass: s.assetClass,
        importClasses: s.importClasses,
        // Package paths of imported textures, as written in the file. They are not resolved to file
        // records: a package path is not a file path (docs/areas/materials.md).
        textureRefs: s.textureRefs,
      },
    }
  },
}
