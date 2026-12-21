import type { TextLanguage } from './fileFormats'

/**
 * Code files GameGrid never analyzes, parses as structured data, serves via `/raw`, publishes to
 * the vault, or exposes over the Local Agent Interface. This is the ONE place these extensions may
 * appear in the source; scripts/check-no-code-parsing.mjs fails the gate if they show up anywhere else.
 *
 * Viewer-only bounded text preview (`/files/:id/text-preview`) uses `SCRIPT_PREVIEW_LANGUAGES` below.
 */
export const CODE_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  // scripts
  '.gd', '.gml', '.lua', '.py', '.cs', '.js', '.ts',
  // QuakeC (Quake game logic)
  '.qc', '.qh',
  // C and C++
  '.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp', '.hxx', '.inl',
  // shader source (Godot 4 .gdshader/.gdshaderinc are visual shader assets; see docs/decisions.md 2026-12-04)
  '.glsl', '.vert', '.frag', '.vsh', '.fsh', '.hlsl', '.hlsli', '.usf', '.ush', '.shader', '.cginc', '.wgsl', '.metal', '.comp', '.fx', '.shadergraph', '.shadersubgraph',
  // Unity: compute shaders, VFX Graph (shader/effect source) and assembly definition files (build config for code)
  '.compute', '.vfx', '.asmdef', '.asmref',
])

/** Maps excluded code/script extensions to their clean-room tokenizer language for viewer-only read-only preview. */
export const SCRIPT_PREVIEW_LANGUAGES: Readonly<Record<string, TextLanguage>> = {
  '.gd': 'gdscript',
  '.cs': 'csharp',
  '.lua': 'lua',
  '.gml': 'gml',
  '.py': 'python',
  '.js': 'javascript',
  '.ts': 'javascript',
  '.qc': 'c',
  '.qh': 'c',
  '.c': 'c',
  '.cc': 'c',
  '.cpp': 'c',
  '.cxx': 'c',
  '.h': 'c',
  '.hh': 'c',
  '.hpp': 'c',
  '.hxx': 'c',
  '.inl': 'c',
  '.glsl': 'shader',
  '.vert': 'shader',
  '.frag': 'shader',
  '.vsh': 'shader',
  '.fsh': 'shader',
  '.hlsl': 'shader',
  '.hlsli': 'shader',
  '.usf': 'shader',
  '.ush': 'shader',
  '.shader': 'shader',
  '.cginc': 'shader',
  '.wgsl': 'shader',
  '.metal': 'shader',
  '.comp': 'shader',
  '.fx': 'shader',
  '.compute': 'shader',
  '.asmdef': 'json',
  '.asmref': 'json',
  '.shadergraph': 'json',
  '.shadersubgraph': 'json',
  '.vfx': 'yaml',
}

export function isCodeFile(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.')
  return dot >= 0 && CODE_FILE_EXTENSIONS.has(fileName.slice(dot).toLowerCase())
}

/** Returns the viewer-only syntax language for a code/script extension, or null if not listed. */
export function scriptPreviewLanguageForExt(ext: string): TextLanguage | null {
  const clean = ext.trim().replace(/^\./, '').toLowerCase()
  if (!clean) return null
  const key = `.${clean}`
  return Object.hasOwn(SCRIPT_PREVIEW_LANGUAGES, key) ? SCRIPT_PREVIEW_LANGUAGES[key]! : null
}
