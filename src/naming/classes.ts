/**
 * The kinds of file a naming rule's scope and the large-files audit talk about. Decided from the
 * extension and the indexer's class alone; no file is opened. Browser-safe.
 */
import type { ScopeClass } from './schema'

const TEXTURE = ['png', 'jpg', 'jpeg', 'tga', 'dds', 'ktx2', 'exr', 'hdr', 'webp', 'bmp', 'tif', 'tiff', 'pcx']
const IMAGE = [...TEXTURE, 'gif', 'svg', 'psd', 'psb', 'kra', 'ase', 'aseprite', 'xcf']
const MESH = ['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply', 'dae', 'blend']
const VIDEO = ['mp4', 'm4v', 'webm', 'mov']
const AUDIO = ['wav', 'wave', 'ogg', 'opus', 'mp3', 'flac', 'aif', 'aiff', 'aifc', 'm4a']

export const extensionOf = (path: string): string => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** Every class a file belongs to. A png is both an image and a texture. */
export function classesOf(path: string, fileClass: string | null | undefined): Set<ScopeClass> {
  const out = new Set<ScopeClass>()
  if (fileClass === 'asset' || fileClass === 'engine-binary' || fileClass === 'code') out.add(fileClass)
  if (fileClass === 'code') return out
  const ext = extensionOf(path)
  if (TEXTURE.includes(ext)) out.add('texture')
  if (IMAGE.includes(ext)) out.add('image')
  if (MESH.includes(ext)) out.add('mesh')
  if (VIDEO.includes(ext)) out.add('video')
  if (AUDIO.includes(ext)) out.add('audio')
  if (!['image', 'mesh', 'video', 'audio'].some((c) => out.has(c as ScopeClass))) out.add('other')
  return out
}
