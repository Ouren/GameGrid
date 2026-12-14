/**
 * Code files GameGrid never parses or previews (context package §9). They may be tracked as
 * opaque files (path, size, checksum) only. This is the ONE place these extensions may appear in
 * the source; scripts/check-no-code-parsing.mjs fails the gate if they show up anywhere else.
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

export function isCodeFile(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.')
  return dot >= 0 && CODE_FILE_EXTENSIONS.has(fileName.slice(dot).toLowerCase())
}
