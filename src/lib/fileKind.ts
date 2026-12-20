import { isCodeFile } from './codeFiles'
import { fileKindForExt, type FileKind } from './fileFormats'

export type { FileKind }

/**
 * The kind of a file, for the icon beside it in the Files list. Decided from what the index already knows: the
 * asset type it stored and the file's name. It never opens a file. Code files are told apart by `isCodeFile`, the one
 * place code extensions are named, and are one kind.
 */

/** The assetType values the index stores for kinds that are not told by the extension alone. */
const BY_TYPE: Record<string, FileKind> = {
  gltf: 'model3d',
  audio: 'audio',
  video: 'video',
  code: 'code',
  gdshader: 'shader',
  gdshaderinc: 'shader',
  material: 'material',
}

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function fileKind(assetType: string, name = '', hint?: FileKind): FileKind {
  if (assetType === 'code' || isCodeFile(name)) return 'code'
  if (hint) return hint
  const ext = extensionOf(name) || assetType
  const byExt = fileKindForExt(ext)
  if (byExt) return byExt
  return BY_TYPE[assetType] ?? fileKindForExt(assetType) ?? 'other'
}
