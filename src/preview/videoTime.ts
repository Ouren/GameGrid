/** Frame and time arithmetic for the video player. Pure, so it can be unit tested. */
export const DEFAULT_VIDEO_FPS = 30

export const usableFps = (fps: unknown): number => (typeof fps === 'number' && Number.isFinite(fps) && fps > 0 && fps <= 1000 ? fps : DEFAULT_VIDEO_FPS)

const finite = (n: number): number => (Number.isFinite(n) && n > 0 ? n : 0)

/** The frame shown at `time` seconds (0-based). The small bias absorbs floating point error at frame edges. */
export function frameAt(time: number, fps: number): number {
  return Math.floor(finite(time) * fps + 1e-3)
}

/**
 * The time to seek to for a step of `delta` frames. It aims at the middle of the target frame, so the
 * browser cannot round down into the previous one, and stays inside the clip.
 */
export function stepTime(time: number, fps: number, delta: number, duration: number): number {
  const end = finite(duration)
  const last = end > 0 ? Math.max(0, Math.ceil(end * fps - 1e-3) - 1) : Number.MAX_SAFE_INTEGER
  const target = Math.min(last, Math.max(0, frameAt(time, fps) + delta))
  const middle = (target + 0.5) / fps
  return end > 0 ? Math.min(middle, end) : middle
}

/** `m:ss.mmm`, with hours only when needed. */
export function formatTime(seconds: number): string {
  const ms = Math.round(finite(seconds) * 1000)
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor(ms / 60_000) % 60
  const s = Math.floor(ms / 1000) % 60
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${h ? `${h}:${pad(m)}` : m}:${pad(s)}.${pad(ms % 1000, 3)}`
}
