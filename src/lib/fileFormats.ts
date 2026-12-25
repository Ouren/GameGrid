/**
 * Unified File Format Catalog: single pure registry mapping non-code file extensions to their
 * index classification (`assetType` / `engineBinary`), list icon (`kind`), in-app text preview
 * (`textLanguage`), and OS default-app policy (`openPolicy`).
 *
 * Code extensions are intentionally excluded here and stay isolated in `src/lib/codeFiles.ts`
 * (enforced by `scripts/check-no-code-parsing.mjs`). Zero Node built-ins so both Electron main
 * and browser bundles share this module directly.
 */

export type FileKind =
  | 'image'
  | 'model3d'
  | 'audio'
  | 'video'
  | 'font'
  | 'scene'
  | 'material'
  | 'shader'
  | 'animation'
  | 'archive'
  | 'document'
  | 'data'
  | 'engine'
  | 'code'
  | 'other'

export type TextLanguage =
  | 'json'
  | 'xml'
  | 'yaml'
  | 'toml'
  | 'ini'
  | 'csv'
  | 'markdown'
  | 'plain'
  | 'gdscript'
  | 'csharp'
  | 'lua'
  | 'gml'
  | 'python'
  | 'javascript'
  | 'c'
  | 'shader'
  | 'css'
  | 'sql'

export type OpenPolicy = 'blocked' | 'safe' | 'script-capable'

export interface FormatEntry {
  kind: FileKind
  assetType?: string
  engineBinary?: true
  textLanguage?: TextLanguage
  openPolicy: OpenPolicy
}

const f = (
  kind: FileKind,
  openPolicy: OpenPolicy,
  extra?: Pick<FormatEntry, 'assetType' | 'engineBinary' | 'textLanguage'>,
): FormatEntry => ({ kind, openPolicy, ...extra })

/**
 * Single catalog of non-code file formats keyed by lowercase extension without the leading dot.
 *
 * Security invariants:
 * - `.svg`/`.svgz`, `.html`/`.htm`, and `.xml`/`.xsd`/`.xsl`/`.xslt` are `blocked` for OS launch
 *   (browsers and Office handlers can run scripts/macros from `file://`); `.xml`/`.xsd`/`.xsl`/`.xslt`
 *   still preview safely inside GameGrid's bounded text viewer.
 * - `.blend`, `.ma`, `.mb`, `.max`, `.uproject`, `.uplugin`, and `.godot` are `script-capable`
 *   (openable only after the first-open confirmation prompt).
 *
 * Preview invariants:
 * - Formats owned by specialized previewers before text fallback (`yy`, `unity`, `prefab`, `mat`)
 *   intentionally omit `textLanguage` so no dead preview entries exist.
 */
export const FILE_FORMATS: Readonly<Record<string, FormatEntry>> = {
  // 2D images and textures
  png: f('image', 'safe', { assetType: 'png' }),
  jpg: f('image', 'safe', { assetType: 'jpg' }),
  jpeg: f('image', 'safe', { assetType: 'jpg' }),
  webp: f('image', 'safe', { assetType: 'webp' }),
  gif: f('image', 'safe', { assetType: 'gif' }),
  tga: f('image', 'safe', { assetType: 'tga' }),
  targa: f('image', 'blocked', { assetType: 'tga' }),
  bmp: f('image', 'safe', { assetType: 'bmp' }),
  dib: f('image', 'blocked', { assetType: 'bmp' }),
  tif: f('image', 'safe', { assetType: 'tiff' }),
  tiff: f('image', 'safe', { assetType: 'tiff' }),
  dds: f('image', 'safe', { assetType: 'dds' }),
  pcx: f('image', 'blocked', { assetType: 'pcx' }),
  psd: f('image', 'safe', { assetType: 'psd' }),
  psb: f('image', 'safe', { assetType: 'psd' }),
  kra: f('image', 'safe', { assetType: 'kra' }),
  ase: f('image', 'safe', { assetType: 'aseprite' }),
  aseprite: f('image', 'safe', { assetType: 'aseprite' }),
  ktx: f('image', 'blocked'),
  ktx2: f('image', 'safe', { assetType: 'ktx2' }),
  exr: f('image', 'safe', { assetType: 'exr' }),
  hdr: f('image', 'safe', { assetType: 'hdr' }),
  ico: f('image', 'blocked'),
  avif: f('image', 'blocked'),
  // SVG stays blocked from OS open: the default app is usually a browser, which executes <script> from file://.
  svg: f('image', 'blocked', { assetType: 'svg' }),
  svgz: f('image', 'blocked'),

  // Fonts
  ttf: f('font', 'safe', { assetType: 'font' }),
  otf: f('font', 'safe', { assetType: 'font' }),
  woff: f('font', 'safe', { assetType: 'font' }),
  woff2: f('font', 'safe', { assetType: 'font' }),
  ttc: f('font', 'blocked'),
  fnt: f('font', 'safe', { textLanguage: 'xml' }),

  // 3D models and DCC scenes
  glb: f('model3d', 'safe', { assetType: 'gltf' }),
  gltf: f('model3d', 'safe', { assetType: 'gltf' }),
  bin: f('model3d', 'blocked', { assetType: 'bin' }),
  fbx: f('model3d', 'safe', { assetType: 'fbx' }),
  obj: f('model3d', 'safe', { assetType: 'obj' }),
  mtl: f('material', 'safe', { assetType: 'mtl' }),
  stl: f('model3d', 'safe', { assetType: 'stl' }),
  ply: f('model3d', 'safe', { assetType: 'ply' }),
  dae: f('model3d', 'safe', { assetType: 'dae' }),
  vox: f('model3d', 'safe', { assetType: 'vox' }),
  bbmodel: f('model3d', 'safe', { assetType: 'bbmodel' }),
  '3ds': f('model3d', 'safe'),
  usd: f('model3d', 'safe'),
  usda: f('model3d', 'safe', { textLanguage: 'plain' }),
  usdc: f('model3d', 'safe'),
  usdz: f('model3d', 'safe'),
  abc: f('model3d', 'safe'),
  c4d: f('model3d', 'safe'),
  ztl: f('model3d', 'safe'),
  spp: f('model3d', 'safe'),
  // Script-capable DCC scene files: require first-open confirmation prompt.
  blend: f('model3d', 'script-capable', { assetType: 'blend' }),
  ma: f('model3d', 'script-capable'),
  mb: f('model3d', 'script-capable'),
  max: f('model3d', 'script-capable'),

  // Audio
  wav: f('audio', 'safe', { assetType: 'audio' }),
  wave: f('audio', 'safe', { assetType: 'audio' }),
  ogg: f('audio', 'safe', { assetType: 'audio' }),
  opus: f('audio', 'safe', { assetType: 'audio' }),
  mp3: f('audio', 'safe', { assetType: 'audio' }),
  flac: f('audio', 'safe', { assetType: 'audio' }),
  aif: f('audio', 'safe', { assetType: 'audio' }),
  aiff: f('audio', 'safe', { assetType: 'audio' }),
  aifc: f('audio', 'safe', { assetType: 'audio' }),
  m4a: f('audio', 'safe', { assetType: 'audio' }),
  mid: f('audio', 'blocked'),
  midi: f('audio', 'blocked'),
  wem: f('audio', 'blocked'),

  // Video
  mp4: f('video', 'safe', { assetType: 'video' }),
  m4v: f('video', 'blocked', { assetType: 'video' }),
  webm: f('video', 'safe', { assetType: 'video' }),
  mov: f('video', 'safe', { assetType: 'video' }),
  avi: f('video', 'safe'),
  mkv: f('video', 'safe'),

  // Engine assets and scenes
  tscn: f('scene', 'safe', { assetType: 'tscn' }),
  escn: f('scene', 'safe', { assetType: 'escn' }),
  scn: f('scene', 'safe', { assetType: 'scn' }),
  tres: f('engine', 'safe', { assetType: 'tres' }),
  res: f('engine', 'safe'),
  material: f('material', 'safe', { assetType: 'material' }),
  gdshader: f('shader', 'safe', { assetType: 'gdshader' }),
  gdshaderinc: f('shader', 'safe', { assetType: 'gdshaderinc' }),
  // Godot metadata, extension manifests, and ignore markers
  godot: f('engine', 'script-capable', { textLanguage: 'ini' }),
  import: f('engine', 'safe', { textLanguage: 'ini' }),
  uid: f('engine', 'safe', { textLanguage: 'plain' }),
  gdignore: f('engine', 'safe', { textLanguage: 'plain' }),
  gdextension: f('engine', 'safe', { textLanguage: 'ini' }),

  // GameMaker (`.yy` is previewed by the GameMaker card before text fallback)
  yy: f('engine', 'safe', { assetType: 'yy' }),
  yyp: f('engine', 'safe', { assetType: 'yyp', textLanguage: 'json' }),
  yyz: f('engine', 'blocked'),

  // Unreal Engine
  uasset: f('engine', 'safe', { assetType: 'uasset', engineBinary: true }),
  umap: f('scene', 'safe', { assetType: 'umap', engineBinary: true }),
  uproject: f('engine', 'script-capable', { assetType: 'uproject', textLanguage: 'json' }),
  uplugin: f('engine', 'script-capable', { assetType: 'uplugin', textLanguage: 'json' }),

  // Unity (`.unity`, `.prefab`, `.mat` are routed to Unity previewers before text fallback)
  unity: f('scene', 'safe', { assetType: 'unity' }),
  prefab: f('engine', 'safe', { assetType: 'prefab' }),
  mat: f('material', 'safe', { assetType: 'mat' }),
  asset: f('engine', 'safe', { assetType: 'asset', textLanguage: 'yaml' }),
  anim: f('animation', 'safe', { assetType: 'anim', textLanguage: 'yaml' }),
  controller: f('other', 'safe', { assetType: 'controller', textLanguage: 'yaml' }),
  overridecontroller: f('engine', 'safe', { assetType: 'controller', textLanguage: 'yaml' }),
  playable: f('engine', 'safe', { assetType: 'playable', textLanguage: 'yaml' }),
  spriteatlas: f('engine', 'safe', { assetType: 'spriteatlas', textLanguage: 'yaml' }),
  rendertexture: f('engine', 'safe', { assetType: 'rendertexture', textLanguage: 'yaml' }),
  physicmaterial: f('engine', 'safe', { assetType: 'physicmaterial', textLanguage: 'yaml' }),
  meta: f('engine', 'safe', { assetType: 'meta', textLanguage: 'yaml' }),

  // Level editors, Quake, Source, and audio middleware
  map: f('other', 'safe', { assetType: 'map' }),
  wad: f('engine', 'blocked', { assetType: 'wad' }),
  bsp: f('scene', 'blocked'),
  lvl: f('scene', 'blocked'),
  level: f('scene', 'blocked'),
  fgd: f('engine', 'safe', { textLanguage: 'ini' }),
  ent: f('engine', 'blocked', { textLanguage: 'xml' }),
  vmt: f('material', 'safe', { textLanguage: 'ini' }),
  vmf: f('scene', 'safe', { textLanguage: 'ini' }),
  tmx: f('scene', 'safe', { assetType: 'tiled', textLanguage: 'xml' }),
  tx: f('scene', 'safe', { textLanguage: 'xml' }),
  tmj: f('data', 'safe', { assetType: 'tiled', textLanguage: 'json' }),
  tsj: f('data', 'safe', { assetType: 'tiled', textLanguage: 'json' }),
  ldtk: f('scene', 'safe', { assetType: 'ldtk', textLanguage: 'json' }),
  ldtkl: f('scene', 'safe', { assetType: 'ldtk', textLanguage: 'json' }),
  skel: f('animation', 'blocked', { assetType: 'spine' }),
  wwu: f('engine', 'safe', { textLanguage: 'xml' }),
  wproj: f('engine', 'safe', { textLanguage: 'xml' }),
  fspro: f('engine', 'safe', { textLanguage: 'xml' }),
  bnk: f('engine', 'blocked'),
  bank: f('engine', 'blocked'),

  // Other materials and animations
  sbsar: f('material', 'blocked'),
  sbs: f('material', 'blocked'),
  bvh: f('animation', 'blocked'),
  mocap: f('animation', 'blocked'),
  animset: f('animation', 'blocked'),

  // Archives (kept blocked from one-click OS launch)
  zip: f('archive', 'blocked'),
  '7z': f('archive', 'blocked'),
  rar: f('archive', 'blocked'),
  tar: f('archive', 'blocked'),
  gz: f('archive', 'blocked'),
  tgz: f('archive', 'blocked'),
  bz2: f('archive', 'blocked'),
  xz: f('archive', 'blocked'),
  pk3: f('archive', 'blocked'),
  pak: f('archive', 'blocked'),

  // JSON structured data
  json: f('data', 'safe', { textLanguage: 'json' }),
  jsonc: f('data', 'safe', { textLanguage: 'json' }),
  json5: f('data', 'safe', { textLanguage: 'json' }),
  jsonl: f('data', 'safe', { textLanguage: 'json' }),
  ndjson: f('data', 'safe', { textLanguage: 'json' }),
  geojson: f('data', 'blocked', { textLanguage: 'json' }),
  webmanifest: f('data', 'blocked', { textLanguage: 'json' }),
  mcmeta: f('data', 'blocked', { textLanguage: 'json' }),
  arb: f('data', 'safe', { textLanguage: 'json' }),
  hjson: f('data', 'safe', { textLanguage: 'json' }),
  importmap: f('data', 'safe', { textLanguage: 'json' }),
  graphql: f('data', 'safe', { textLanguage: 'json' }),
  gql: f('data', 'safe', { textLanguage: 'json' }),

  // XML markup (blocked from OS open to prevent browser file:// script execution & Office XML handlers)
  xml: f('data', 'blocked', { textLanguage: 'xml' }),
  xsd: f('data', 'blocked', { textLanguage: 'xml' }),
  xsl: f('data', 'blocked', { textLanguage: 'xml' }),
  xslt: f('data', 'blocked', { textLanguage: 'xml' }),
  plist: f('data', 'safe', { textLanguage: 'xml' }),
  xaml: f('data', 'blocked', { textLanguage: 'xml' }),
  axaml: f('data', 'blocked', { textLanguage: 'xml' }),
  uxml: f('engine', 'blocked', { textLanguage: 'xml' }),
  resx: f('data', 'blocked', { textLanguage: 'xml' }),
  xlf: f('data', 'blocked', { textLanguage: 'xml' }),
  xliff: f('data', 'blocked', { textLanguage: 'xml' }),
  dtd: f('data', 'blocked', { textLanguage: 'xml' }),
  rss: f('data', 'blocked', { textLanguage: 'xml' }),
  atom: f('data', 'blocked', { textLanguage: 'xml' }),
  manifest: f('data', 'blocked', { textLanguage: 'xml' }),
  appxmanifest: f('data', 'blocked', { textLanguage: 'xml' }),
  nuspec: f('data', 'blocked', { textLanguage: 'xml' }),
  gpx: f('data', 'blocked', { textLanguage: 'xml' }),
  kml: f('data', 'blocked', { textLanguage: 'xml' }),
  rdf: f('data', 'blocked', { textLanguage: 'xml' }),
  csproj: f('data', 'blocked', { textLanguage: 'xml' }),
  vcxproj: f('data', 'blocked', { textLanguage: 'xml' }),
  props: f('data', 'blocked', { textLanguage: 'xml' }),
  targets: f('data', 'blocked', { textLanguage: 'xml' }),

  // HTML stays blocked from OS open and text preview.
  html: f('document', 'blocked'),
  htm: f('document', 'blocked'),

  // YAML, TOML, INI, configs, stylesheets, narrative, schemas, and tabular data
  yml: f('data', 'safe', { textLanguage: 'yaml' }),
  yaml: f('data', 'safe', { textLanguage: 'yaml' }),
  toml: f('data', 'safe', { textLanguage: 'toml' }),
  ini: f('data', 'safe', { textLanguage: 'ini' }),
  cfg: f('data', 'safe', { textLanguage: 'ini' }),
  conf: f('data', 'safe', { textLanguage: 'ini' }),
  properties: f('data', 'safe', { textLanguage: 'ini' }),
  vdf: f('data', 'safe', { textLanguage: 'ini' }),
  acf: f('data', 'safe', { textLanguage: 'ini' }),
  atlas: f('data', 'safe', { textLanguage: 'ini' }),
  sln: f('data', 'safe', { textLanguage: 'ini' }),
  strings: f('data', 'safe', { textLanguage: 'ini' }),
  editorconfig: f('data', 'safe', { textLanguage: 'ini' }),
  gitignore: f('data', 'safe', { textLanguage: 'ini' }),
  gitattributes: f('data', 'safe', { textLanguage: 'ini' }),
  gitmodules: f('data', 'safe', { textLanguage: 'ini' }),
  env: f('data', 'blocked', { textLanguage: 'ini' }),
  uss: f('engine', 'safe', { textLanguage: 'css' }),
  css: f('document', 'safe', { textLanguage: 'css' }),
  ink: f('data', 'safe', { textLanguage: 'markdown' }),
  yarn: f('data', 'safe', { textLanguage: 'markdown' }),
  dialogue: f('data', 'safe', { textLanguage: 'markdown' }),
  sql: f('data', 'safe', { textLanguage: 'sql' }),
  proto: f('data', 'safe', { textLanguage: 'c' }),
  csv: f('data', 'safe', { textLanguage: 'csv' }),
  tsv: f('data', 'safe', { textLanguage: 'csv' }),
  po: f('data', 'safe', { assetType: 'localization', textLanguage: 'plain' }),
  pot: f('data', 'safe', { assetType: 'localization', textLanguage: 'plain' }),
  locres: f('data', 'blocked', { assetType: 'localization', engineBinary: true }),

  // Documents
  txt: f('document', 'safe', { textLanguage: 'plain' }),
  text: f('document', 'blocked', { textLanguage: 'plain' }),
  md: f('document', 'safe', { textLanguage: 'markdown' }),
  markdown: f('document', 'safe', { textLanguage: 'markdown' }),
  log: f('document', 'safe', { textLanguage: 'plain' }),
  rst: f('document', 'safe', { textLanguage: 'plain' }),
  diff: f('document', 'safe', { textLanguage: 'plain' }),
  patch: f('document', 'safe', { textLanguage: 'plain' }),
  pdf: f('document', 'safe'),
  doc: f('document', 'blocked'),
  docx: f('document', 'blocked'),
  rtf: f('document', 'blocked'),
  odt: f('document', 'blocked'),
}

/** Normalizes an extension (with or without leading dot) to lowercase. */
export function normalizeExt(ext: string): string {
  return ext.trim().replace(/^\./, '').toLowerCase()
}

/** Looks up the catalog entry for an extension, or null if unknown. */
export function formatForExt(ext: string): FormatEntry | null {
  const clean = normalizeExt(ext)
  return clean && Object.hasOwn(FILE_FORMATS, clean) ? FILE_FORMATS[clean] : null
}

/** Returns the OS default-app open policy for an extension (`blocked` when unknown). */
export function openPolicyForExt(ext: string): OpenPolicy {
  return formatForExt(ext)?.openPolicy ?? 'blocked'
}

/** Returns the in-app text preview language for an extension, or null when unsupported. */
export function textLanguageForExt(ext: string): TextLanguage | null {
  return formatForExt(ext)?.textLanguage ?? null
}

/** Returns the Files-list icon kind for an extension, or null when unknown. */
export function fileKindForExt(ext: string): FileKind | null {
  return formatForExt(ext)?.kind ?? null
}

const assetTypes: Record<string, string> = {}
const engineBinaryTypes: Record<string, string> = {}
const textExtToLanguage: Record<string, TextLanguage> = {}

for (const [ext, entry] of Object.entries(FILE_FORMATS)) {
  if (entry.assetType) {
    if (entry.engineBinary) engineBinaryTypes[ext] = entry.assetType
    else assetTypes[ext] = entry.assetType
  }
  if (entry.textLanguage) textExtToLanguage[ext] = entry.textLanguage
}

/** Visual and engine-text asset types derived from `FILE_FORMATS`. */
export const ASSET_TYPES: Readonly<Record<string, string>> = assetTypes

/** Engine binary asset types derived from `FILE_FORMATS`. */
export const ENGINE_BINARY_TYPES: Readonly<Record<string, string>> = engineBinaryTypes

/** Text-previewable extensions mapped to their tokenizer language, derived from `FILE_FORMATS`. */
export const TEXT_EXT_TO_LANGUAGE: Readonly<Record<string, TextLanguage>> = textExtToLanguage
