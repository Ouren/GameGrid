/**
 * Pure-JS audio container header dispatch (zero `sharp`, `audioPeaks`, `payload`, or `fs`).
 * Shared by the desktop `audioAnalyzer` and headless `gamegrid-cli`.
 */
import { bytesAre, type Parsed, type Source } from './audioBytes'
import { parseFlac } from './audioFlac'
import { parseM4a } from './audioM4a'
import { id3v2Length, parseMp3 } from './audioMp3'
import { parseOgg } from './audioOgg'
import { parseAiff, parseWav } from './audioRiff'

export const AUDIO_EXTS: ReadonlySet<string> = new Set([
  'wav',
  'wave',
  'ogg',
  'opus',
  'mp3',
  'flac',
  'aif',
  'aiff',
  'aifc',
  'm4a',
])

/** Dispatches to the container parser matching `head`'s magic bytes (content decides, not extension). */
export async function parseAudioHeader(head: Uint8Array, size: number, src: Source): Promise<Parsed> {
  if (bytesAre(head, 0, 'RIFF') || bytesAre(head, 0, 'RF64') || bytesAre(head, 0, 'BW64')) {
    return parseWav(src)
  }
  if (bytesAre(head, 0, 'FORM')) {
    return parseAiff(src)
  }
  if (bytesAre(head, 0, 'OggS')) {
    return parseOgg(src)
  }
  if (bytesAre(head, 0, 'fLaC')) {
    return parseFlac(src, 0)
  }
  if (bytesAre(head, 4, 'ftyp')) {
    return parseM4a(src)
  }
  const start = id3v2Length(head, size)
  if (start > 0 && bytesAre(await src.read(start, Math.min(4, size - start)), 0, 'fLaC')) {
    return parseFlac(src, start)
  }
  return parseMp3(src, start)
}
