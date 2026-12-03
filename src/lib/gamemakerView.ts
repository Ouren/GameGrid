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

const EVENT_NAMES = new Map<number, string>([[0, 'Create'], [1, 'Destroy'], [2, 'Alarm'], [3, 'Step'], [4, 'Collision'], [5, 'Keyboard'], [6, 'Mouse'], [7, 'Other'], [8, 'Draw']])
const STEP_PARTS = new Map<number, string>([[1, 'Begin step'], [2, 'End step']])
/** Draw events (type 8) by their number. */
const DRAW_PARTS = new Map<number, string>([[0, 'Draw'], [64, 'Draw GUI'], [65, 'Window resize'], [72, 'Draw begin'], [73, 'Draw end'], [74, 'Draw GUI begin'], [75, 'Draw GUI end'], [76, 'Pre-draw'], [77, 'Post-draw']])

/** "Create", "Alarm 3", "Begin step", "Draw GUI", "Collision with o_wall". Numbers GameGrid is not sure of are shown as "Event 12". */
export function gmEventText(e: { type: number; num: number; collision?: string }): string {
  if (e.type === 3) return STEP_PARTS.get(e.num) ?? 'Step'
  if (e.type === 8) return DRAW_PARTS.get(e.num) ?? `Event 8 (${e.num})`
  const name = EVENT_NAMES.get(e.type)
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

const dirName = (rel: string): string => {
  const i = rel.lastIndexOf('/')
  return i < 0 ? '' : rel.slice(0, i)
}

/**
 * Where GameMaker files sit in the IDE's own folder tree. The IDE folder is read from each resource's stored
 * analysis (`folder`; '' for a resource at the IDE root), so nothing is opened here. The resource's `.yy`
 * goes straight into its IDE folder ("<project>/<IDE folder>/<name>.yy"); everything else in the resource's
 * disk folder (sound files, font and tileset images, a sprite's images when engine files are shown) goes
 * under "<project>/<IDE folder>/<name>/<rest>", so the resource and its data are in the same IDE folder.
 * A resource without analysis keeps its disk path.
 */
export function gmIdeTreePaths(rows: { id: number; sourceId: string; relPath: string }[], folders: Map<number, string>): Map<number, string> {
  const out = new Map<number, string>()
  if (folders.size === 0) return out
  // "<source>:<resource folder>" -> its folder in the IDE tree, for each resource's .yy that has a folder
  const dirs = new Map<string, { project: string; folder: string; name: string }>()
  for (const r of rows) {
    const folder = folders.get(r.id)
    if (folder === undefined) continue
    const parts = r.relPath.split('/')
    // <project>/<type>/<name>/<name>.yy: the project folder is everything above the last three parts.
    if (parts.length < 3 || parts[parts.length - 2] + '.yy' !== parts[parts.length - 1]) continue
    dirs.set(`${r.sourceId}:${parts.slice(0, -1).join('/')}`, { project: parts.slice(0, -3).join('/'), folder, name: parts[parts.length - 2]! })
  }
  if (dirs.size === 0) return out
  const join = (...segs: string[]) => segs.filter(Boolean).join('/')
  for (const r of rows) {
    // Walk up from the file's own folder to the first resource folder; a resource folder never sits in another.
    let dir = dirName(r.relPath)
    while (dir) {
      const d = dirs.get(`${r.sourceId}:${dir}`)
      if (d) {
        const rest = r.relPath.slice(dir.length + 1)
        out.set(r.id, rest === `${d.name}.yy` ? join(d.project, d.folder, rest) : join(d.project, d.folder, d.name, rest))
        break
      }
      dir = dirName(dir)
    }
  }
  return out
}
