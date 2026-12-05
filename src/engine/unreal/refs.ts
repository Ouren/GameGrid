/**
 * Pure Unreal package-path resolution for GameGrid's engine-neutral reference store
 * (docs/architecture/references.md). Maps `/Game/...` and `/<Plugin>/...` package paths to
 * source-relative file paths without touching the disk or querying the database.
 */
import type { UnrealPackageRef } from './summary'

const BAD_PATH_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\\:]/
const IGNORED_MOUNTS = new Set(['script', 'engine', 'memory', 'temp', 'transient', 'extraroot'])

export type UnrealRefKind = 'material' | 'texture' | 'mesh' | 'animation' | 'audio' | 'blueprint' | 'level' | 'soft-ref' | 'uses'

export interface UnrealReferenceOut {
  kind: UnrealRefKind
  targetPath: string
}

export interface UnrealRoots {
  /** Project folder relative to the source root ('' = source root, null = unknown / Content-only mount). */
  projectRoot: string | null
  /** `/Game/` content folder relative to the source root ('' = source root, null = cannot determine). */
  gameContentRoot: string | null
}

/**
 * Derives the `/Game/` content root and enclosing project root from a file's source-relative path
 * and its own `PackageName` (e.g. `/Game/Characters/Hero`):
 * - `MyGame/Plugins/MyPlugin/Content/Props/Crate.uasset` -> projectRoot=`MyGame`, gameContentRoot=`MyGame/Content`
 * - `MyGame/Content/Characters/Hero.uasset` -> projectRoot=`MyGame`, gameContentRoot=`MyGame/Content`
 * - `Characters/Hero.uasset` + `/Game/Characters/Hero` (Content-only mount) -> projectRoot=null, gameContentRoot=''
 */
export function deriveUnrealRoots(fileRelPath: string, ownPackageName: string): UnrealRoots {
  const norm = fileRelPath.replace(/\\/g, '/')
  // Case 1: Plugin content folder `.../Plugins/<PluginName>/Content/...`
  const pluginMatch = /^(?:(.*)\/)?plugins\/[^/]+\/content\/.+$/i.exec(norm)
  if (pluginMatch) {
    const projectRoot = pluginMatch[1] ?? ''
    return { projectRoot, gameContentRoot: projectRoot ? `${projectRoot}/Content` : 'Content' }
  }
  // Case 2: Standard project `.../Content/...`
  const contentMatch = /^(?:(.*)\/)?content\/.+$/i.exec(norm)
  if (contentMatch) {
    const projectRoot = contentMatch[1] ?? ''
    return { projectRoot, gameContentRoot: projectRoot ? `${projectRoot}/Content` : 'Content' }
  }
  // Case 3: User mounted `Content/` directly as the source root; align with ownPackageName `/Game/<rest>`.
  if (/^\/game\//i.test(ownPackageName)) {
    const pkgRest = ownPackageName.slice(6).replace(/^\/+|\/+$/g, '')
    const dot = norm.lastIndexOf('.')
    const noExt = dot > norm.lastIndexOf('/') ? norm.slice(0, dot) : norm
    if (pkgRest) {
      const lowerNoExt = noExt.toLowerCase()
      const lowerRest = pkgRest.toLowerCase()
      if (lowerNoExt === lowerRest) return { projectRoot: null, gameContentRoot: '' }
      if (lowerNoExt.endsWith(`/${lowerRest}`)) {
        const prefix = noExt.slice(0, noExt.length - pkgRest.length - 1)
        return { projectRoot: null, gameContentRoot: prefix }
      }
    }
  }
  return { projectRoot: null, gameContentRoot: null }
}

export function unrealRefKind(ref: UnrealPackageRef): UnrealRefKind {
  if (ref.soft) return 'soft-ref'
  const cls = ref.className
  if (!cls) return 'uses'
  if (cls === 'World') return 'level'
  if (cls.startsWith('Material')) return 'material'
  if (cls.startsWith('Texture')) return 'texture'
  if (cls === 'StaticMesh' || cls === 'SkeletalMesh' || cls === 'Skeleton' || cls === 'PhysicsAsset') return 'mesh'
  if (cls.startsWith('Anim') || cls.startsWith('BlendSpace') || cls.startsWith('AimOffset') || cls === 'PoseAsset' || cls.startsWith('ControlRig')) {
    return 'animation'
  }
  if (cls.startsWith('Sound') || cls.startsWith('MetaSound')) return 'audio'
  if (
    cls === 'Blueprint' ||
    cls === 'WidgetBlueprint' ||
    cls === 'AnimBlueprint' ||
    cls === 'LevelScriptBlueprint' ||
    cls === 'BlueprintGeneratedClass' ||
    (cls.endsWith('_C') && cls.length > 2)
  ) {
    return 'blueprint'
  }
  return 'uses'
}

const REJECTED = Symbol('rejected')

function resolvePackagePath(roots: UnrealRoots, ref: UnrealPackageRef, maxPathLen: number): string | null | typeof REJECTED {
  const pkg = ref.packagePath
  if (!pkg.startsWith('/')) return REJECTED
  if (BAD_PATH_CHARS.test(pkg)) return REJECTED
  const rawSegs = pkg.slice(1).split('/')
  if (rawSegs.length < 2) return null
  for (const s of rawSegs) {
    if (s === '' || s === '.' || s === '..') return REJECTED
  }
  const mount = rawSegs[0]!
  if (IGNORED_MOUNTS.has(mount.toLowerCase())) return null
  const rest = rawSegs.slice(1).join('/')
  const ext = ref.className === 'World' ? '.umap' : '.uasset'
  let full: string
  if (mount.toLowerCase() === 'game') {
    if (roots.gameContentRoot === null) return null
    full = roots.gameContentRoot ? `${roots.gameContentRoot}/${rest}${ext}` : `${rest}${ext}`
  } else {
    if (roots.projectRoot === null) return null
    full = roots.projectRoot ? `${roots.projectRoot}/Plugins/${mount}/Content/${rest}${ext}` : `Plugins/${mount}/Content/${rest}${ext}`
  }
  return full.length > maxPathLen ? REJECTED : full
}

/**
 * Converts package references extracted from a `.uasset` or `.umap` header into deduplicated,
 * bounded, source-relative `ReferenceOut[]` entries. Self-references and engine mounts are skipped;
 * unsafe/escaping paths are counted in `rejected`.
 */
export function buildUnrealReferences(
  fileRelPath: string,
  ownPackageName: string,
  packageRefs: readonly UnrealPackageRef[],
  opts: { maxRefs?: number; maxPathLen?: number } = {},
): { references: UnrealReferenceOut[]; rejected: number; truncated: boolean } {
  const maxRefs = opts.maxRefs ?? 5000
  const maxPathLen = opts.maxPathLen ?? 1024
  const roots = deriveUnrealRoots(fileRelPath, ownPackageName)
  const selfLower = fileRelPath.replace(/\\/g, '/').toLowerCase()
  const seen = new Set<string>()
  const references: UnrealReferenceOut[] = []
  let rejected = 0
  let truncated = false

  for (const ref of packageRefs) {
    const resolved = resolvePackagePath(roots, ref, maxPathLen)
    if (resolved === REJECTED) {
      rejected++
      continue
    }
    if (resolved === null) continue
    if (resolved.toLowerCase() === selfLower) continue
    const kind = unrealRefKind(ref)
    const key = `${kind}\0${resolved}`
    if (seen.has(key)) continue
    if (references.length >= maxRefs) {
      truncated = true
      break
    }
    seen.add(key)
    references.push({ kind, targetPath: resolved })
  }
  return { references, rejected, truncated }
}
