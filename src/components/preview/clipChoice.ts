/**
 * What the clip control shows and remembers. The choice (clip by name, loop, speed) is kept for the file
 * while the app is open, in the session's own storage under one key per file; it is never written into
 * the user's folder, and it is dropped when the app closes. Playing or paused is not remembered: a file
 * always opens playing, except that a one-pose clip opens at rest.
 */

export const SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const

export interface ClipChoice {
  /** The clip's name; the index can change when a file is saved again, the name is what the user picked. */
  clip: string
  loop: boolean
  speed: number
}

const KEY = 'gg-clip:'

/** The browser's session storage, or null where it is blocked or missing. */
function session(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

export function readChoice(file: string, storage: Storage | null = session()): ClipChoice | null {
  if (!storage) return null
  try {
    const raw: unknown = JSON.parse(storage.getItem(KEY + file) ?? 'null')
    if (typeof raw !== 'object' || raw === null) return null
    const r = raw as Record<string, unknown>
    if (typeof r.clip !== 'string' || r.clip.length > 200) return null
    const speed = typeof r.speed === 'number' && (SPEEDS as readonly number[]).includes(r.speed) ? r.speed : 1
    return { clip: r.clip, loop: r.loop !== false, speed }
  } catch {
    return null
  }
}

export function saveChoice(file: string, choice: ClipChoice, storage: Storage | null = session()): void {
  try {
    storage?.setItem(KEY + file, JSON.stringify(choice))
  } catch {
    /* storage full or blocked: the choice is simply not kept */
  }
}

/** The index of the remembered clip among `names`, or 0 when there is none or it is gone. */
export function pickClip(names: string[], choice: ClipChoice | null): number {
  const at = choice ? names.indexOf(choice.clip) : -1
  return at < 0 ? 0 : at
}

export const clipName = (name: string, index: number): string => name || `Clip ${index + 1}`

export const formatSeconds = (s: number): string => `${(Number.isFinite(s) ? Math.max(0, s) : 0).toFixed(2)} s`

/** One line of the clip list: its name, its length, and a note when it is a single pose. */
export function clipOptionLabel(name: string, index: number, duration: number, isStatic: boolean): string {
  return `${clipName(name, index)} · ${formatSeconds(duration)}${isStatic ? ' · static pose' : ''}`
}
