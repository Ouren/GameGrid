// Audio headers only (docs/areas/audio.md): WAV/RF64/BWF, AIFF/AIFC, Ogg Vorbis/Opus, FLAC, MP3 and
// M4A. No compressed audio is decoded; uncompressed PCM is read for the waveform. All bytes come through
// FileAccess as bounded ranges; the input is untrusted, so anything unexpected throws AudioParseError.
// The content decides the parser, not the extension.
import { AUDIO_HEAD_BYTES, fail, makeSource, type AudioInfo } from './audioBytes'
import { AUDIO_EXTS, parseAudioHeader } from './audioHeader'
import { peaksOf, waveformThumbnail } from './audioPeaks'
import { readRange } from './readRange'
import { UnjudgedFileError, type AnalysisResult, type Analyzer, type FileDoc } from './types'

export { AUDIO_HEAD_BYTES, AUDIO_MAX_READ_BYTES, AudioParseError, PEAKS_STREAM_MAX_BYTES } from './audioBytes'
export type { AudioInfo, AudioLoop } from './audioBytes'
export { AUDIO_EXTS }
/** Tag thresholds, in seconds. */
export const SHORT_S = 2
export const LONG_S = 60

const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

export function audioTags(info: AudioInfo): string[] {
  const tags = ['audio']
  if (info.channels === 1) tags.push('mono')
  else if (info.channels === 2) tags.push('stereo')
  else if (info.channels !== undefined) tags.push('multichannel')
  tags.push(info.lossless ? 'lossless' : 'lossy')
  if (info.loop) tags.push('looping')
  if (info.cueCount) tags.push('has-cues')
  if (info.durationS !== undefined && info.durationS < SHORT_S) tags.push('short')
  if (info.durationS !== undefined && info.durationS >= LONG_S) tags.push('long')
  return tags
}

export const audioAnalyzer: Analyzer = {
  id: 'audio',
  version: 1,
  accepts: (file) => AUDIO_EXTS.has(extOf(file)),
  async analyze({ file, access, signal }): Promise<AnalysisResult> {
    signal?.throwIfAborted()
    const size = file.size
    if (!Number.isSafeInteger(size) || size < 12) throw fail('file is too small')
    let head: Uint8Array
    try {
      head = await readRange(access, file.id, 0, Math.min(size, AUDIO_HEAD_BYTES), signal)
    } catch (e) {
      if (signal?.aborted) throw e
      throw new UnjudgedFileError()
    }
    const src = makeSource(access, file.id, head, size, signal)

    const parsed = await parseAudioHeader(head, size, src)
    signal?.throwIfAborted()

    const metadata: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(parsed.info)) if (v !== undefined) metadata[k] = v
    const result: AnalysisResult = { tags: audioTags(parsed.info), metadata }
    if (parsed.pcm) {
      const peaks = await peaksOf(parsed.pcm, src)
      if (peaks) {
        metadata.peaks = peaks.peaks
        if (peaks.sampled) metadata.peaksSampled = true
        try {
          result.thumbnail = await waveformThumbnail(peaks.peaks)
        } catch {
          result.thumbnailFailed = true
        }
      }
    }
    return result
  },
}
