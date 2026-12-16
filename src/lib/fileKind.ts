import { isCodeFile } from './codeFiles'

/**
 * The kind of a file, for the icon beside it in the Files list. Decided from what the index already knows: the
 * asset type it stored and the file's name. It never opens a file. Code files are told apart by `isCodeFile`, the one
 * place code extensions are named, and are one kind.
 */
export type FileKind = 'image' | 'model3d' | 'audio' | 'video' | 'font' | 'scene' | 'material' | 'shader' | 'animation' | 'archive' | 'document' | 'data' | 'engine' | 'code' | 'other'

const set = (words: string) => new Set(words.split(' '))

// Extensions are lowercase, without the dot.
const IMAGE = set('png jpg jpeg webp gif tga targa bmp dib pcx psd kra aseprite exr hdr svg dds ktx ktx2 tif tiff ico avif')
const MODEL_3D = set('gltf glb fbx obj stl ply blend bin dae 3ds usd usda usdc usdz abc')
const AUDIO = set('wav wave ogg opus mp3 flac aif aiff aifc m4a mid midi wem')
const VIDEO = set('mp4 m4v webm mov avi mkv')
const FONT = set('ttf otf woff woff2 ttc fnt')
const SCENE = set('tscn scn unity umap bsp lvl level tmx ldtk')
const MATERIAL = set('mtl mat material sbsar sbs')
const SHADER = set('gdshader gdshaderinc')
const ANIMATION = set('anim bvh mocap animset')
const ARCHIVE = set('zip 7z rar tar gz tgz bz2 xz pk3 pak')
const DOCUMENT = set('txt md markdown pdf doc docx rtf odt')
const DATA = set('json yaml yml xml toml ini cfg conf csv tsv plist')
const ENGINE = set('yy yyp yyz uasset uproject uplugin tres godot import meta prefab asset wad wwu bnk fspro bank')

/** The assetType values the index stores for kinds that are not told by the extension alone. */
const BY_TYPE: Record<string, FileKind> = { gltf: 'model3d', audio: 'audio', video: 'video', code: 'code', gdshader: 'shader', gdshaderinc: 'shader', material: 'material' }

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function fileKind(assetType: string, name = '', hint?: FileKind): FileKind {
  if (assetType === 'code' || isCodeFile(name)) return 'code'
  if (hint) return hint
  const ext = extensionOf(name) || assetType
  // Shaders and scenes before general engine files so Godot shaders and scenes get specific icons.
  if (SHADER.has(ext)) return 'shader'
  if (SCENE.has(ext)) return 'scene'
  if (MATERIAL.has(ext)) return 'material'
  if (ENGINE.has(ext)) return 'engine'
  if (MODEL_3D.has(ext)) return 'model3d'
  if (IMAGE.has(ext)) return 'image'
  if (AUDIO.has(ext)) return 'audio'
  if (VIDEO.has(ext)) return 'video'
  if (FONT.has(ext)) return 'font'
  if (ANIMATION.has(ext)) return 'animation'
  if (ARCHIVE.has(ext)) return 'archive'
  if (DOCUMENT.has(ext)) return 'document'
  if (DATA.has(ext)) return 'data'
  return BY_TYPE[assetType] ?? (SHADER.has(assetType) ? 'shader' : SCENE.has(assetType) ? 'scene' : MATERIAL.has(assetType) ? 'material' : ENGINE.has(assetType) ? 'engine' : 'other')
}
