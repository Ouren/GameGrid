/**
 * The main window's remembered size and place (userData/window-bounds.json). Pure helpers: main.ts reads and
 * writes the file and asks Electron for the displays. A saved place is only used when enough of it is still on
 * a display; otherwise the window opens at the default size, centred.
 */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface SavedBounds extends Rect {
  maximized: boolean
}

export interface WindowPlacement {
  width: number
  height: number
  /** Absent: let the system centre the window. */
  x?: number
  y?: number
  maximized: boolean
}

export const DEFAULT_WIDTH = 1280
export const DEFAULT_HEIGHT = 800
export const MIN_WIDTH = 768
export const MIN_HEIGHT = 600
/** At least this much of the saved window must lie on a display (so its title bar can be reached). */
const MIN_VISIBLE_WIDTH = 160
const MIN_VISIBLE_HEIGHT = 80
const LIMIT = 100_000

const whole = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= LIMIT

/** The file's content, checked. Null when it is not a usable record. */
export function parseSavedBounds(raw: unknown): SavedBounds | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (!whole(r.x) || !whole(r.y) || !whole(r.width) || !whole(r.height)) return null
  if (r.width <= 0 || r.height <= 0) return null
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), maximized: r.maximized === true }
}

function overlap(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null
}

/**
 * Where to open the window. `workAreas` are the displays' work areas (screen.getAllDisplays()), taskbars excluded.
 * The size is kept between the minimum and the display it lands on; the position is moved to lie wholly inside it.
 */
export function placeWindow(saved: SavedBounds | null, workAreas: Rect[]): WindowPlacement {
  const fallback: WindowPlacement = { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT, maximized: false }
  if (!saved || workAreas.length === 0) return fallback

  let best: Rect | null = null
  let bestArea = 0
  for (const area of workAreas) {
    const o = overlap(saved, area)
    if (!o) continue
    const size = o.width * o.height
    if (size > bestArea) {
      best = area
      bestArea = size
    }
  }
  if (!best) return fallback
  const seen = overlap(saved, best)
  if (!seen || seen.width < Math.min(MIN_VISIBLE_WIDTH, saved.width) || seen.height < Math.min(MIN_VISIBLE_HEIGHT, saved.height)) return fallback

  const width = Math.max(MIN_WIDTH, Math.min(saved.width, Math.max(best.width, MIN_WIDTH)))
  const height = Math.max(MIN_HEIGHT, Math.min(saved.height, Math.max(best.height, MIN_HEIGHT)))
  const x = Math.min(Math.max(saved.x, best.x), best.x + Math.max(0, best.width - width))
  const y = Math.min(Math.max(saved.y, best.y), best.y + Math.max(0, best.height - height))
  return { x, y, width, height, maximized: saved.maximized }
}
