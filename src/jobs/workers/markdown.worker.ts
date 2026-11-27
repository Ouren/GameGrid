// Worker-thread entry: GitHub Markdown → a safe note document (contract §6), off the server's event
// loop. The parser is synchronous and can be slow on hostile text, so it never runs on the server
// thread: the server waits a short time for this worker and terminates it past that (see
// src/tasks/markdownBody.ts). Pure CPU: no file access, no network. Bundled to a single .cjs by
// scripts/prepare-standalone.mjs.
import { parentPort } from 'node:worker_threads'

import { markdownToDocWith } from '../../tasks/markdown'
import { parseMarkdown } from '../../tasks/markdownParse'

parentPort?.on('message', (m: { id: number; payload: { markdown: string } }) => {
  try {
    const doc = markdownToDocWith(parseMarkdown, String(m.payload?.markdown ?? ''))
    parentPort?.postMessage({ id: m.id, ok: true, result: doc })
  } catch (e) {
    const err = e as { name?: string; message?: string }
    parentPort?.postMessage({ id: m.id, ok: false, error: { name: err?.name ?? 'Error', message: String(err?.message ?? 'parse failed').slice(0, 500) } })
  }
})
parentPort?.postMessage({ ready: true })
