/**
 * Files a game engine writes by itself (import records, uid sidecars, editor caches). The Files list,
 * its counts and search, the Overview, Recent changes and audits leave them out by default; a profile
 * switch ("Show engine files") brings them back. Hidden, not dropped: they stay indexed and tracked.
 *
 * This is the ONE place the rules live. Pure: names and locations only, no file is opened or parsed.
 * A rule applies only to files inside an engine's project folder, found by that engine's marker file
 * above them, so an unrelated `.meta` or `Library/` folder elsewhere is never touched.
 *
 * Already out of the index by default (src/storage/ignore.ts DEFAULT_IGNORE), so not repeated here:
 * `.godot/`, `.import/`, and Unreal's `Intermediate/`, `Saved/`, `DerivedDataCache/`, `Binaries/`.
 * GameMaker writes no generated folder inside its project folder (the IDE builds in its own cache), so
 * its rules are about leftovers (editor swap files, `.resource_order` files, `.old.yy`/`.gms1.yy` copies,
 * merge leftovers) and about folding: the frame and layer images of a sprite are shown inside the sprite.
 * Content files (scenes, resources, assets, prefabs, the sprite's `.yy`) are never listed here.
 */

export type EngineName = 'godot' | 'unity' | 'gamemaker' | 'unreal'

export interface EngineFileRule {
  id: string
  engine: EngineName
  /** One line for the docs and the tooltip: why this file is not the user's content. */
  why: string
  /** `rel` is the path inside the project folder, forward slashes, original case. */
  test(rel: string): boolean
}

const GM_LEFTOVER = /\.(?:resource_order|swp)$|\.(?:old|gms1)\.yy$/i
const GUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
/** sprites/<name>/<frame>.png and sprites/<name>/layers/<frame>/<layer>.png: GameMaker names both by GUID. */
const GM_SPRITE_IMAGE = new RegExp(`^sprites/[^/]+/(?:layers/${GUID}/)?${GUID}\\.png$`, 'i')
/** Godot middleware/integration GUID-named resource proxies (e.g. Wwise-for-Godot `{GUID}.tres` events/banks). */
const GODOT_GUID_TRES = new RegExp(`^\\{${GUID}\\}\\.tres$`, 'i')
/** UE5 World Partition One File Per Actor (OFPA) folders under Content/ or Plugins/<P>/Content/. */
const UE_OFPA = /^(?:plugins\/[^/]+\/)?content\/(?:__externalactors__|__externalobjects__)\//i
/** UE cooked split-storage companion payloads (not self-describing user assets). */
const UE_COOKED_COMPANION = new Set(['.uexp', '.ubulk', '.uptnl', '.upayload'])

const lastDot = (name: string) => name.slice(name.lastIndexOf('.')).toLowerCase()
const baseName = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1)
const firstSegment = (rel: string) => {
  const i = rel.indexOf('/')
  return i < 0 ? '' : rel.slice(0, i).toLowerCase()
}

export const ENGINE_FILE_RULES: readonly EngineFileRule[] = [
  { id: 'godot-import', engine: 'godot', why: 'Godot writes a .import record beside every imported file', test: (rel) => lastDot(baseName(rel)) === '.import' },
  { id: 'godot-uid', engine: 'godot', why: 'Godot writes a .uid sidecar that holds a resource id', test: (rel) => lastDot(baseName(rel)) === '.uid' },
  { id: 'godot-gdignore', engine: 'godot', why: 'Godot uses .gdignore markers to skip scanning a folder', test: (rel) => baseName(rel).toLowerCase() === '.gdignore' },
  { id: 'godot-dotfile', engine: 'godot', why: 'Godot hides dotfiles such as .editorconfig, .gitignore, .gitattributes and placeholder files', test: (rel) => { const n = baseName(rel); return n.length > 1 && n.startsWith('.') } },
  { id: 'godot-guid-resource', engine: 'godot', why: 'Godot middleware integrations (such as Wwise) generate {GUID}.tres proxy resources', test: (rel) => GODOT_GUID_TRES.test(baseName(rel)) },
  { id: 'unity-meta', engine: 'unity', why: 'Unity writes a .meta file (guid and import settings) beside every asset', test: (rel) => lastDot(baseName(rel)) === '.meta' && ['assets', 'packages'].includes(firstSegment(rel)) },
  { id: 'unity-library', engine: 'unity', why: 'Unity Library/ is the import cache', test: (rel) => firstSegment(rel) === 'library' },
  { id: 'unity-temp', engine: 'unity', why: 'Unity Temp/ is a scratch folder', test: (rel) => firstSegment(rel) === 'temp' },
  { id: 'gm-leftover', engine: 'gamemaker', why: 'GameMaker leaves .resource_order files, editor swap files, .old.yy / .gms1.yy copies and merge leftovers beside a project', test: (rel) => GM_LEFTOVER.test(baseName(rel)) },
  { id: 'gm-sprite-image', engine: 'gamemaker', why: 'A sprite shows its frame and layer images inside the sprite', test: (rel) => GM_SPRITE_IMAGE.test(rel) },
  { id: 'unity-obj', engine: 'unity', why: 'Unity obj/ is C# build output', test: (rel) => firstSegment(rel) === 'obj' },
  { id: 'ue-ofpa', engine: 'unreal', why: 'Unreal Engine 5 stores World Partition external actors and objects under __ExternalActors__ and __ExternalObjects__', test: (rel) => UE_OFPA.test(rel) },
  { id: 'ue-cooked-companion', engine: 'unreal', why: 'Unreal stores cooked export and bulk payloads in companion .uexp, .ubulk, .uptnl and .upayload files', test: (rel) => UE_COOKED_COMPANION.has(lastDot(baseName(rel))) },
]

const UNITY_MARKER = 'projectsettings/projectversion.txt'

/** Lower-case marker file names, for a query that finds the markers without reading every row. */
export const MARKER_NAMES = ['project.godot', 'projectversion.txt', '.yyp', '.uproject', '.uplugin'] as const

export interface ProjectRootMatch {
  engine: EngineName
  /** Project root folder relative to the source root (`''` when the marker sits at the source root). */
  root: string
}

const suffixRoot = (norm: string, lower: string, marker: string): string | null => {
  if (lower === marker) return ''
  if (lower.endsWith(`/${marker}`)) return norm.slice(0, norm.length - marker.length - 1)
  return null
}

const extRoot = (norm: string, lower: string, ext: string): string | null => {
  const slash = lower.lastIndexOf('/')
  const name = slash < 0 ? lower : lower.slice(slash + 1)
  if (!name.endsWith(ext) || name.length <= ext.length) return null
  return slash < 0 ? '' : norm.slice(0, slash)
}

export const PROJECT_ROOT_RULES: readonly { engine: EngineName; rootOf: (norm: string, lower: string) => string | null }[] = [
  { engine: 'godot', rootOf: (norm, lower) => suffixRoot(norm, lower, 'project.godot') },
  { engine: 'unity', rootOf: (norm, lower) => suffixRoot(norm, lower, UNITY_MARKER) },
  { engine: 'gamemaker', rootOf: (norm, lower) => extRoot(norm, lower, '.yyp') },
  { engine: 'unreal', rootOf: (norm, lower) => extRoot(norm, lower, '.uproject') },
  { engine: 'unreal', rootOf: (norm, lower) => extRoot(norm, lower, '.uplugin') },
]

/** Declarative project-root marker matcher: returns the engine and project root folder for a marker path, or null. */
export function matchProjectRoot(relPath: string): ProjectRootMatch | null {
  const norm = relPath.replace(/\\/g, '/')
  const lower = norm.toLowerCase()
  for (const rule of PROJECT_ROOT_RULES) {
    const root = rule.rootOf(norm, lower)
    if (root !== null) return { engine: rule.engine, root }
  }
  return null
}

/** The project folder a marker file stands in, or null when the file is not a marker. */
export function engineMarker(relPath: string): { engine: EngineName; dir: string } | null {
  const m = matchProjectRoot(relPath)
  return m ? { engine: m.engine, dir: m.root } : null
}

export interface EngineFileReason {
  engine: EngineName
  rule: string
  why: string
}

export interface EngineClassifier {
  /** Why the file is an engine file, or null (user content, or no engine project above it). */
  reasonFor(sourceId: string, relPath: string): EngineFileReason | null
  /** False when no source has an engine project folder: then nothing needs classifying. */
  readonly any: boolean
}

/**
 * The same classifier without the folding rules (a sprite's images are hidden from the Files list because the sprite
 * shows them, but a change to one is still a change: lists of changes keep it).
 */
export function withoutFolding(c: EngineClassifier): EngineClassifier {
  return {
    any: c.any,
    reasonFor(sourceId, relPath) {
      const r = c.reasonFor(sourceId, relPath)
      return r && r.rule === 'gm-sprite-image' ? null : r
    },
  }
}

/** The files given must include the marker files; every other file in the list is ignored here. */
export function createEngineClassifier(files: Iterable<{ sourceId: string; relPath: string }>): EngineClassifier {
  // sourceId -> project folder (lower case; '' = the source root) -> engines
  const roots = new Map<string, Map<string, Set<EngineName>>>()
  for (const f of files) {
    const m = engineMarker(f.relPath)
    if (!m) continue
    let dirs = roots.get(f.sourceId)
    if (!dirs) roots.set(f.sourceId, (dirs = new Map()))
    const key = m.dir.toLowerCase()
    const engines = dirs.get(key)
    if (engines) engines.add(m.engine)
    else dirs.set(key, new Set([m.engine]))
  }
  return {
    any: roots.size > 0,
    reasonFor(sourceId, relPath) {
      const dirs = roots.get(sourceId)
      if (!dirs) return null
      const lower = relPath.toLowerCase()
      // Walk up from the file's own folder to the source root; every project folder on the way counts.
      let end = lower.lastIndexOf('/')
      for (;;) {
        const dir = end < 0 ? '' : lower.slice(0, end)
        const engines = dirs.get(dir)
        if (engines) {
          const rel = dir ? relPath.slice(dir.length + 1) : relPath
          for (const rule of ENGINE_FILE_RULES) if (engines.has(rule.engine) && rule.test(rel)) return { engine: rule.engine, rule: rule.id, why: rule.why }
        }
        if (end < 0) return null
        end = end === 0 ? -1 : lower.lastIndexOf('/', end - 1)
      }
    },
  }
}
