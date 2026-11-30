// Worker-thread entry: reading a repository with isomorphic-git (WorkerPool protocol), off the
// server's event loop. An added folder is untrusted: a crafted pack can make the reader loop or
// grow without end, which nothing can interrupt on the same thread, so the server stops this
// worker past its time or memory limit (src/git/offload.ts). It reads through the read-only,
// root-confined fs of src/storage/gitFs.ts and has no database and no network.
// scripts/prepare-standalone.mjs bundles it to a single file.
import { parentPort } from 'node:worker_threads'

import { readRefs, readRepo } from '../../git/scan'
import type { GitTask } from '../../git/task'
import { gitFs } from '../../storage/gitFs'
import { installGitGuard } from './gitGuard'

installGitGuard()

async function run(task: GitTask): Promise<unknown> {
  const g = gitFs(task.source)
  const handle = { fs: g.fs, dir: g.dirFor('') }
  if (task.kind === 'refs') return readRefs(handle, task.loc)
  const until = performance.now() + task.softTimeMs
  return readRepo(handle, task.loc, { known: task.known, limits: task.limits, refs: task.refs, outOfTime: () => performance.now() >= until })
}

parentPort?.on('message', (m: { id: number; payload: GitTask }) => {
  run(m.payload).then(
    (result) => parentPort?.postMessage({ id: m.id, ok: true, result }),
    (e: unknown) => {
      const err = e as { name?: string; message?: string }
      parentPort?.postMessage({ id: m.id, ok: false, error: { name: err?.name ?? 'Error', message: String(err?.message ?? 'git read failed').slice(0, 500) } })
    },
  )
})
