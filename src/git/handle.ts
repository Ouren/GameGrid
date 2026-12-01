import { gitFs } from '../storage/gitFs'
import type { FolderSource, RelPath, WorktreeRefusal } from '../storage/types'
import type { GitFsHandle, RepoLocation } from './types'

/** The read-only git view of a folder source: isomorphic-git's `fs` and the root's OS path. */
export function gitHandle(source: FolderSource): GitFsHandle {
  const g = gitFs(source)
  return { fs: g.fs, dir: g.dirFor(''), source }
}

/** Checks a worktree's link on a new handle, which alone gets the access it grants. */
export async function linkedHandle(source: FolderSource, rootRelPath: string) {
  const g = gitFs(source)
  const link = await g.linkWorktree(rootRelPath as RelPath)
  const handle: GitFsHandle = { fs: g.fs, dir: g.dirFor(''), source }
  return { link, handle }
}

/**
 * The handle `loc` is read with. For a repository outside the root the link is checked once more: it
 * must still be accepted and still lead where it did.
 */
export async function handleFor(h: GitFsHandle, loc: RepoLocation): Promise<GitFsHandle | { refused: WorktreeRefusal }> {
  if (!loc.outsideRoot) return h
  if (!h.source) return { refused: 'missing' }
  const { link, handle } = await linkedHandle(h.source, loc.rootRelPath)
  if (!link) return { refused: 'missing' }
  if (!link.ok) return { refused: link.refused }
  return link.gitdir === loc.gitdir && link.commondir === loc.commondir ? handle : { refused: 'missing' }
}
