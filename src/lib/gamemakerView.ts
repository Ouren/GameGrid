/**
 * Plain-words labels for what the GameMaker analyzer stored (docs/engines/gamemaker.md). Pure: it only
 * turns stored numbers and names into text; no file is opened. Anything GameGrid cannot say for sure
 * is left out rather than guessed (for example a real frame rate for "frames per game step").
 */

const ORIGINS = ['Top left', 'Top centre', 'Top right', 'Middle left', 'Centre', 'Middle right', 'Bottom left', 'Bottom centre', 'Bottom right', 'Custom']

/** "Centre (32, 32)" for the origin enum and the pixel position the sprite stores. */
export function gmOriginText(origin: unknown, x: unknown, y: unknown): string | null {
  const name = typeof origin === 'number' && Number.isInteger(origin) && origin >= 0 && origin < ORIGINS.length ? ORIGINS[origin]! : null
  const at = typeof x === 'number' && typeof y === 'number' ? `${x}, ${y}` : null
  if (name && at) return `${name} (${at})`
  return name ?? (at ? `(${at})` : null)
}

/**
 * The sprite's playback speed. Type 0 is frames per second. Type 1 is frames per game step: the real
 * rate then depends on the game's own speed setting, which this file does not hold, so none is claimed.
 */
export function gmSpeedText(speed: unknown, type: unknown): string | null {
  if (typeof speed !== 'number' || !Number.isFinite(speed)) return null
  if (type === 0 || type === '0') return `${speed} frames per second`
  if (type === 1 || type === '1') return speed === 1 ? 'One image per game step' : `${speed} images per game step`
  return `${speed}`
}

const EVENT_NAMES: Record<number, string> = { 0: 'Create', 1: 'Destroy', 2: 'Alarm', 3: 'Step', 4: 'Collision', 5: 'Keyboard', 6: 'Mouse', 7: 'Other', 8: 'Draw' }
const STEP_PARTS = ['', 'Begin step', 'End step']

/** "Create", "Alarm 3", "Begin step", "Collision with o_wall". Types GameGrid is not sure of are shown as "Event 12". */
export function gmEventText(e: { type: number; num: number; collision?: string }): string {
  if (e.type === 3 && STEP_PARTS[e.num]) return STEP_PARTS[e.num]!
  const name = EVENT_NAMES[e.type]
  if (!name) return `Event ${e.type}`
  if (e.type === 4) return e.collision ? `Collision with ${e.collision}` : 'Collision'
  return e.type === 2 || e.type === 5 || e.type === 6 || e.type === 7 ? `${name} ${e.num}` : name
}

/**
 * The relPath, in the same source, of a reference ("objects/o_a/o_a.yy") held by the resource at
 * `fileRelPath`. A resource file is always `<type>/<name>/<name>.yy` below the project folder, so the
 * project folder is the path minus its last three parts. Null for anything that is not a plain forward
 * path inside the project.
 */
export function gmResolveProjectPath(fileRelPath: string, ref: unknown): string | null {
  if (typeof ref !== 'string' || !ref || ref.length > 400 || ref.includes('\\') || ref.startsWith('/')) return null
  const parts = ref.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..' || /^[a-zA-Z]:/.test(p))) return null
  const own = fileRelPath.split('/')
  if (own.length < 3) return null
  return [...own.slice(0, -3), ...parts].join('/')
}
