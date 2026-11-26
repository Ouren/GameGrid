/**
 * Builds the real Markdown worker (src/jobs/workers/markdown.worker.ts) the way the packaged app's
 * build does (scripts/prepare-standalone.mjs), and points GG_WORKER_DIR at it, so tests parse remote
 * Markdown exactly as the app does: in a worker thread with the time limit. Call in beforeAll; the
 * returned function stops the worker and restores the environment.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { build } from 'esbuild'

import { closeMarkdownWorker } from '@/tasks/markdownBody'

export async function useMarkdownWorker(): Promise<() => Promise<void>> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-md-worker-'))
  await build({
    entryPoints: [path.join(process.cwd(), 'src/jobs/workers/markdown.worker.ts')],
    outfile: path.join(dir, 'markdown.worker.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    logLevel: 'silent',
  })
  const prev = process.env.GG_WORKER_DIR
  process.env.GG_WORKER_DIR = dir
  return async () => {
    await closeMarkdownWorker()
    if (prev === undefined) delete process.env.GG_WORKER_DIR
    else process.env.GG_WORKER_DIR = prev
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
