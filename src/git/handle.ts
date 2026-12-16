import { gitFs } from '../storage/gitFs'
import type { FolderSource, RelPath, WorktreeLink, WorktreeRefusal } from '../storage/types'
import type { GitFsHandle, RepoLocation } from './types'

/** The read-only git view of a folder source: isomorphic-git's `fs` and the root's OS path. */
export function gitHandle(source: FolderSource): GitFsHandle {
  const g = gitFs(source)
  return { fs: g.fs, dir: g.dirFor(''), source }
}

/** Git handle whose writes are strictly scoped to `.git/objects/` and `refs/heads/gamegrid-state`. */
export function gitLedgerHandle(source: FolderSource): GitFsHandle {
  const g = gitFs(source, { allowLedgerWrites: true })
  return { fs: g.fs, dir: g.dirFor(''), source }
}

/** A link check that takes longer is given up on: a disk that is slow to answer must not stall detection. */
export const LINK_CHECK_TIMEOUT_MS = 5000

/** Whether an accepted link still leads where detection saw it lead. */
const sameLink = (link: { gitdir: string; commondir: string; repoKey: string }, loc: RepoLocation) =>
  link.gitdir === loc.gitdir && link.commondir === loc.commondir && link.repoKey === loc.repoKey

/** Checks a worktree's link on a new handle, which alone gets the access it grants. */
export async function linkedHandle(
  source: FolderSource,
  rootRelPath: string,
  timeoutMs = LINK_CHECK_TIMEOUT_MS,
  opts?: { allowLedgerWrites?: boolean },
) {
  const g = gitFs(source, opts?.allowLedgerWrites ? { allowLedgerWrites: true } : undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<WorktreeLink>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, refused: 'missing' }), timeoutMs)
  })
  const link = await Promise.race([g.linkWorktree(rootRelPath as RelPath), late]).finally(() => clearTimeout(timer))
  const handle: GitFsHandle = { fs: g.fs, dir: g.dirFor(''), source }
  return { link, handle }
}

/**
 * The handle `loc` is read with. For a repository outside the root the link is checked once more: it
 * must still be accepted and still lead where it did.
 */
export async function handleFor(
  h: GitFsHandle,
  loc: RepoLocation,
  opts?: { allowLedgerWrites?: boolean },
): Promise<GitFsHandle | { refused: WorktreeRefusal }> {
  if (!loc.outsideRoot) return h
  if (!h.source) return { refused: 'missing' }
  const { link, handle } = await linkedHandle(h.source, loc.rootRelPath, LINK_CHECK_TIMEOUT_MS, opts)
  if (!link) return { refused: 'missing' }
  if (!link.ok) return { refused: link.refused }
  return sameLink(link, loc) ? handle : { refused: 'missing' }
}
