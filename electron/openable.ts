import path from 'node:path'

/**
 * "Open with the default app" is an ALLOWLIST of asset and document types that do not execute
 * code when opened. A denylist kept missing Windows script hosts (.hta, .wsf, .jse, .reg, .cpl, ...).
 * Anything not listed can still be revealed in its folder. Checked on the real last extension after
 * trimming the trailing dots and spaces Windows ignores; alternate data streams ("a.png:x.exe") and
 * names without an extension are refused.
 */
// SVG is not listed: the default app is usually a browser, which would run its <script> from file://.
const OPENABLE = new Set([
  // images and textures
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tga', 'tif', 'tiff', 'psd', 'psb', 'exr', 'hdr', 'dds', 'ktx2', 'kra', 'ase', 'aseprite',
  // fonts
  'ttf', 'otf', 'woff', 'woff2',
  // 3D and DCC files (opened by the user's modelling tools)
  'glb', 'gltf', 'fbx', 'obj', 'mtl', 'stl', 'ply', 'dae', '3ds', 'blend', 'ma', 'mb', 'max', 'c4d', 'ztl', 'spp', 'usd', 'usda', 'usdc', 'usdz', 'abc',
  // audio and video
  'wav', 'wave', 'ogg', 'opus', 'mp3', 'flac', 'aif', 'aiff', 'aifc', 'm4a', 'mp4', 'mov', 'webm', 'mkv', 'avi',
  // engine asset files (opened by the user's engine/editor association)
  'tscn', 'tres', 'scn', 'res', 'yy', 'yyp', 'uasset', 'umap', 'unity', 'prefab', 'mat', 'asset', 'anim', 'controller',
  // level editor maps (TrenchBroom .map is plain brush text; .qc/.qh QuakeC stays code)
  'map',
  // documents
  'txt', 'md', 'pdf',
])

export function isOpenable(p: string): boolean {
  const name = path.basename(p).replace(/[. ]+$/, '')
  if (!name || name.includes(':')) return false
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return false
  return OPENABLE.has(name.slice(dot + 1).toLowerCase())
}

/**
 * DCC scene files that can carry embedded scripts (Blender auto-run Python, Maya MEL/Python scriptNodes,
 * 3ds Max MAXScript). They stay openable, but the first open from each source asks first.
 */
const SCRIPT_CAPABLE = new Set(['blend', 'ma', 'mb', 'max'])

export function isScriptCapable(p: string): boolean {
  const name = path.basename(p).replace(/[. ]+$/, '')
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return false
  return SCRIPT_CAPABLE.has(name.slice(dot + 1).toLowerCase())
}