/**
 * Shared 3D mesh/material/texture reference kinds and source-relative path normalization
 * (docs/architecture/references.md). Registered on import by 3D analyzers (`mtl`, `obj`, `dae`,
 * `gltf`, `fbx`) and file detail views.
 */
import { cleanPath, registerReferenceKind } from '../model/references'

export const MESH_3D_KINDS = {
  'material-lib': { uses: 'Material libraries', usedBy: 'Used by models' },
  buffer: { uses: 'Buffers', usedBy: 'Used by models' },
  texture: { uses: 'Textures', usedBy: 'Used as texture by' },
  material: { uses: 'Materials', usedBy: 'Used as material by' },
} as const

for (const [kind, labels] of Object.entries(MESH_3D_KINDS)) registerReferenceKind(kind, labels)

const SCHEME_OR_DRIVE = /^[a-z][a-z0-9+.-]*:/i

/**
 * Resolves a relative reference written inside `baseFileRelPath` into a normalized source-relative
 * path, returning null for scheme URIs, absolute paths, invalid characters, or `..` escapes.
 */
export function resolveRelativeTargetPath(baseFileRelPath: string | null | undefined, rawRef: string): string | null {
  if (typeof rawRef !== 'string') return null
  const trimmed = rawRef.trim().replace(/\\/g, '/')
  if (!trimmed || SCHEME_OR_DRIVE.test(trimmed) || trimmed.startsWith('/')) return null

  const baseNorm = (baseFileRelPath ?? '').replace(/\\/g, '/')
  const slash = baseNorm.lastIndexOf('/')
  const stack = slash >= 0 ? baseNorm.slice(0, slash).split('/').filter(Boolean) : []

  for (const seg of trimmed.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (stack.length === 0) return null
      stack.pop()
    } else {
      stack.push(seg)
    }
  }
  return cleanPath(stack.join('/'))
}
