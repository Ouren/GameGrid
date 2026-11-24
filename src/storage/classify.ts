import { isCodeFile } from '../lib/codeFiles'
import { ASSET_TYPES, ENGINE_BINARY_TYPES } from './classify-table'

export type FileClass = 'asset' | 'engine-binary' | 'code'

export interface Classification {
  class: FileClass
  /** 'gltf', 'png', 'uasset', ..., 'code' for code files, 'other' for unknown extensions. */
  assetType: string
}

/**
 * Sorts a file by its name alone. Pure: it never opens the file, so code files are never read to
 * be told apart. Ignored files are not classified; they never get a record.
 */
export function classify(rel: string): Classification {
  const name = rel.slice(rel.lastIndexOf('/') + 1)
  if (isCodeFile(name)) return { class: 'code', assetType: 'code' }
  const dot = name.lastIndexOf('.')
  // No extension, or a dotfile such as ".gamegridignore": nothing to go on.
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  if (ext && Object.hasOwn(ENGINE_BINARY_TYPES, ext)) return { class: 'engine-binary', assetType: ENGINE_BINARY_TYPES[ext] }
  if (ext && Object.hasOwn(ASSET_TYPES, ext)) return { class: 'asset', assetType: ASSET_TYPES[ext] }
  return { class: 'asset', assetType: 'other' }
}
