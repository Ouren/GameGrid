/**
 * Pure Godot `res://` resource path normalization shared by `src/analysis/godot.ts`
 * and headless `gamegrid-cli`.
 */

/**
 * Normalizes `res://a/b.glb` -> `a/b.glb`; returns `null` when not `res://`, contains percent
 * encoding, NUL/backslashes, or escapes the project root via `..`.
 */
export function resRemainder(refPath: string): string | null {
  if (!refPath.startsWith('res://') || refPath.includes('%') || refPath.includes('\u0000') || refPath.includes('\\')) {
    return null
  }
  const out: string[] = []
  for (const seg of refPath.slice(6).split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (out.pop() === undefined) return null
    } else {
      out.push(seg)
    }
  }
  return out.length ? out.join('/') : null
}
