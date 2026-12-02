// Child-process entry: reading a repository with isomorphic-git, outside the server. An added
// folder is untrusted: a crafted pack or index can make the reader loop or grow without end. Nothing
// interrupts that on the same thread, and a heap that runs out in a worker thread can take its whole
// process with it, so this is a process of its own (started by src/git/offload.ts), one per read.
// It reads through the read-only, root-confined fs of src/storage/gitFs.ts and has no database, no
// network and none of the server's environment.
// scripts/prepare-standalone.mjs bundles it to a single file.
import { Worker } from 'node:worker_threads'

import { readRefs, readRepo } from '../../git/scan'
import { GitLinkChanged, MEMORY_MARKER } from '../../git/task'
import type { GitReply, GitTask } from '../../git/task'
import { gitFs } from '../../storage/gitFs'
import { PROCESS_WATCHDOG } from '../../storage/processWatchdog'
import type { RelPath } from '../../storage/types'
import { installGitGuard } from './gitGuard'

installGitGuard()

async function run(task: GitTask): Promise<unknown> {
  const g = gitFs(task.source)
  const handle = { fs: g.fs, dir: g.dirFor('') }
  if (task.loc.outsideRoot) {
    // This process has its own fs, so the link is checked here too, and must lead where the server saw.
    const link = await g.linkWorktree(task.loc.rootRelPath as RelPath)
    if (!link?.ok || link.gitdir !== task.loc.gitdir || link.commondir !== task.loc.commondir || link.repoKey !== task.loc.repoKey) throw new GitLinkChanged()
  }
  if (task.kind === 'refs') return readRefs(handle, task.loc)
  const until = performance.now() + task.softTimeMs
  return readRepo(handle, task.loc, { known: task.known, limits: task.limits, refs: task.refs, outOfTime: () => performance.now() >= until })
}

const reply = (m: GitReply) => process.send?.(m)

process.once('message', (task: GitTask) => {
  run(task).then(
    (result) => reply({ ok: true, result }),
    (e: unknown) => reply({ ok: false, name: (e as Error | undefined)?.name ?? 'Error' }),
  )
})
// The server went away: there is no one to answer.
process.once('disconnect', () => process.exit(0))

const limits = JSON.parse(process.argv[2] ?? '{}') as { maxRssBytes: number; lifetimeMs: number }
const watchdog = new Worker(PROCESS_WATCHDOG, { eval: true, workerData: { ...limits, marker: MEMORY_MARKER } })
watchdog.once('online', () => reply({ ready: true }))
