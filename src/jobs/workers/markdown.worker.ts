// Worker-thread entry: GitHub Markdown → a safe note document (contract §6), off the server's event
// loop. The parser is synchronous and can be slow on hostile text, so it never runs on the server
// thread: the server waits a short time for this worker and terminates it past that (see
// src/tasks/markdownBody.ts). Pure CPU: no file access, no network. Bundled to a single .cjs by
// scripts/prepare-standalone.mjs.
import { parentPort } from 'node:worker_threads'

import { markdownToDocWith } from '../../tasks/markdown'
import { parseMarkdown } from '../../tasks/markdownParse'

/**
 * A short body with every common shape, parsed before the worker says it is ready. A fresh worker's
 * first parse otherwise runs on cold code (the parser's lazy set-up and unoptimised functions): about
 * twice as slow, and on a slow or busy PC enough to miss the server's time limit, so a person would
 * see plain text where formatting belongs, and the body would be remembered as too slow. The server
 * starts its clock only once the worker is ready, so this costs nobody a parse.
 */
const WARM_UP = [
  '# Heading',
  '',
  'Some *emphasis*, **strong**, ~~struck~~, `code`, a [link](https://example.test/a) and https://example.test/b.',
  '',
  ...Array.from({ length: 40 }, (_, i) => `- item ${i} with *a* [b](https://example.test/${i})`),
  '- [ ] a task',
  '- [x] done',
  '1. one',
  '2. two',
  '',
  '> a quote',
  '> - in a list',
  '',
  '| a | b |',
  '| - | - |',
  ...Array.from({ length: 10 }, (_, i) => `| ${i} | **${i}** |`),
  '',
  '```js',
  'const x = 1',
  '```',
  '',
  '<b>html</b>',
].join('\n')
const WARM_UP_ROUNDS = 4

parentPort?.on('message', (m: { id: number; payload: { markdown: string } }) => {
  try {
    const doc = markdownToDocWith(parseMarkdown, String(m.payload?.markdown ?? ''))
    parentPort?.postMessage({ id: m.id, ok: true, result: doc })
  } catch (e) {
    const err = e as { name?: string; message?: string }
    parentPort?.postMessage({ id: m.id, ok: false, error: { name: err?.name ?? 'Error', message: String(err?.message ?? 'parse failed').slice(0, 500) } })
  }
})
let warmed = true
try {
  for (let i = 0; i < WARM_UP_ROUNDS; i++) markdownToDocWith(parseMarkdown, `${WARM_UP}\n\n${i}`)
} catch {
  // A warm-up that fails changes nothing: real parses report their own errors.
  warmed = false
}
parentPort?.postMessage({ ready: true, warmed })
