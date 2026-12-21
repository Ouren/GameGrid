/** The audio player's arithmetic (docs/areas/audio.md §5). Pure, so it can be unit tested. */
import { DEFAULT_AUDIO_VOLUME } from '@/prefs/constants'

export const ARROW_STEP_S = 1
export const PAGE_STEP_S = 10

const finite = (n: number) => Number.isFinite(n) && n >= 0

/** Where a key on the scrubber moves the position, or undefined for any other key. */
export function keySeek(key: string, time: number, duration: number): number | undefined {
  if (!finite(duration)) return undefined
  const clamp = (t: number) => Math.min(duration, Math.max(0, t))
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return clamp(time + ARROW_STEP_S)
    case 'ArrowLeft':
    case 'ArrowDown':
      return clamp(time - ARROW_STEP_S)
    case 'PageUp':
      return clamp(time + PAGE_STEP_S)
    case 'PageDown':
      return clamp(time - PAGE_STEP_S)
    case 'Home':
      return 0
    case 'End':
      return duration
    default:
      return undefined
  }
}

/** `m:ss`, or `h:mm:ss`: whole seconds, for a screen reader. */
function spoken(seconds: number): string {
  const s = Math.floor(finite(seconds) ? seconds : 0)
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`
}

/** The scrubber's aria-valuetext: "0:12 of 1:30". */
export const spokenPosition = (time: number, duration: number) => (finite(duration) && duration > 0 ? `${spoken(time)} of ${spoken(duration)}` : spoken(time))

/** With the loop region on, the position to jump back to once playback reaches the loop's end. */
export function loopJump(time: number, loop: { startS: number; endS: number } | undefined, on: boolean): number | undefined {
  return on && loop && time >= loop.endS ? loop.startS : undefined
}

/** A volume from the preferences or the slider: 0 to 1, and anything else is the quiet default, never full volume. */
export const clampVolume = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : DEFAULT_AUDIO_VOLUME)
