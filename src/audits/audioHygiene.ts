/**
 * Audio hygiene audit: flags uncompressed long tracks (>= 30s WAV/AIFF/FLAC), oversampled audio
 * (> 48 kHz), high bit-depth (> 16-bit lossless), digital clipping peaks, and stereo short SFX
 * that may break 3D spatialization. DB-only: reads stored `audio` analyzer metadata.
 */
import { z } from 'zod'

import { CHUNK } from '../model/tx'
import type { Audit, Finding } from './types'
import { yieldNow } from './util'

type MetaRow = { fileRecordId?: unknown; analyzer: string; data?: unknown; error?: string | null }

const LONG_UNCOMPRESSED_S = 30
const MAX_SAMPLE_RATE_HZ = 48_000
const SHORT_SFX_MAX_S = 5
const CLIPPING_PEAKS_THRESHOLD = 3
const MUSIC_OR_AMBIENCE_PATH_RE = /(?:^|\/)(?:music|bgm|ost|ambience|ambient|stingers?|ui|menus?)\//i

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** Pure per-file audio hygiene evaluator shared by the audit runner and unit tests. */
export function evaluateAudioHygiene(
  file: { id: number; sourceId: string; relPath: string; assetType?: string; size?: number },
  rows: readonly { analyzer: string; data?: unknown; error?: string | null }[],
): Finding[] {
  const findings: Finding[] = []
  const row = rows.find((r) => !r.error && r.analyzer === 'audio' && r.data && typeof r.data === 'object' && !Array.isArray(r.data))
  if (!row) return findings

  const data = row.data as Record<string, unknown>
  const durationS = num(data.durationS)
  const sampleRate = num(data.sampleRate)
  const bitDepth = num(data.bitDepth)
  const channels = num(data.channels)
  const lossless = data.lossless === true

  if (lossless && durationS !== undefined && durationS >= LONG_UNCOMPRESSED_S) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'warning',
      code: 'uncompressed-long-audio',
      message: `Uncompressed long audio track (${durationS.toFixed(1)} s)`,
      suggestion: 'Compress music or ambience tracks to Ogg Vorbis, Opus, or MP3 (or enable streaming compression in the engine).',
      data: { durationS, lossless: true },
    })
  }

  if (sampleRate !== undefined && sampleRate > MAX_SAMPLE_RATE_HZ) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'warning',
      code: 'oversampled-audio',
      message: `High sample rate (${sampleRate} Hz > ${MAX_SAMPLE_RATE_HZ} Hz)`,
      suggestion: 'Resample runtime assets to 48,000 Hz or 44,100 Hz to save memory and decode bandwidth.',
      data: { sampleRate, maxSampleRateHz: MAX_SAMPLE_RATE_HZ },
    })
  }

  if (lossless && bitDepth !== undefined && bitDepth > 16) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'info',
      code: 'high-bit-depth',
      message: `High bit depth (${bitDepth}-bit lossless PCM)`,
      suggestion: 'Export 16-bit PCM for runtime audio unless 24-bit mastering headroom is needed.',
      data: { bitDepth },
    })
  }

  if (Array.isArray(data.peaks)) {
    const clippedCount = data.peaks.filter((p) => typeof p === 'number' && p >= 255).length
    if (clippedCount >= CLIPPING_PEAKS_THRESHOLD) {
      findings.push({
        fileId: file.id,
        sourceId: file.sourceId,
        path: file.relPath,
        severity: 'warning',
        code: 'clipping-audio',
        message: `Possible digital clipping (${clippedCount} full-scale peak windows)`,
        suggestion: 'Lower master gain or set a true-peak limiter ceiling at or below -1.0 dBFS.',
        data: { clippedCount },
      })
    }
  }

  if (channels !== undefined && channels >= 2 && durationS !== undefined && durationS > 0 && durationS <= SHORT_SFX_MAX_S && !MUSIC_OR_AMBIENCE_PATH_RE.test(file.relPath)) {
    findings.push({
      fileId: file.id,
      sourceId: file.sourceId,
      path: file.relPath,
      severity: 'info',
      code: 'stereo-short-sfx',
      message: `Stereo short sound effect (${channels}ch, ${durationS.toFixed(1)} s)`,
      suggestion: 'Convert positional 3D sound effects to mono (halves memory and preserves engine attenuation panning).',
      data: { channels, durationS },
    })
  }

  return findings
}

export const audioHygieneAudit: Audit<Record<string, never>> = {
  id: 'audio-hygiene',
  title: 'Audio hygiene',
  question: 'Which audio files are uncompressed long tracks, oversampled (> 48 kHz), high bit-depth (> 16-bit), clipping, or stereo short SFX?',
  cheap: true,
  params: z.strictObject({}),
  async *run(ctx) {
    const files = await ctx.files()
    if (!files.length) return

    for (let i = 0; i < files.length; i += CHUNK) {
      await yieldNow(ctx.signal)
      const batch = files.slice(i, i + CHUNK)
      const ids = batch.map((f) => String(f.id))
      const metaRes = await ctx.payload.find({
        collection: 'file-metadata',
        where: { and: [{ fileRecordId: { in: ids } }, { analyzer: { equals: 'audio' } }] },
        select: { fileRecordId: true, analyzer: true, data: true, error: true },
        limit: 0,
        pagination: false,
        depth: 0,
      })

      const byFile = new Map<string, MetaRow[]>()
      for (const row of metaRes.docs as MetaRow[]) {
        const fid = String(row.fileRecordId ?? '')
        const list = byFile.get(fid)
        if (list) list.push(row)
        else byFile.set(fid, [row])
      }

      for (const file of batch) {
        const rows = byFile.get(String(file.id))
        if (!rows?.length) continue
        for (const finding of evaluateAudioHygiene(file, rows)) {
          yield finding
        }
      }
    }
  },
}
