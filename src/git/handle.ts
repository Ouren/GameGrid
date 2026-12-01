import { gitFs } from '../storage'
import type { FolderSource } from '../storage'
import type { GitFsHandle } from './types'

/** The read-only git view of a folder source: isomorphic-git's `fs` and the root's OS path. */
export function gitHandle(source: FolderSource): GitFsHandle {
  const g = gitFs(source)
  return { fs: g.fs, dir: g.dirFor(''), source }
}
