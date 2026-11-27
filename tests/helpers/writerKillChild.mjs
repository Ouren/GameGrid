// Commits batches through the writer thread for ever, printing "ack <batch>" only after its COMMIT
// succeeded. writer-thread.int.spec.ts kills this process in the middle of one.
import { Worker } from 'node:worker_threads'

const [workerFile, url, first, rows] = process.argv.slice(2)
const worker = new Worker(workerFile, { workerData: { url, busyTimeoutMs: 5000, testHooks: false } })
const waiting = new Map()
let next = 0
await new Promise((resolve, reject) => {
  worker.on('error', reject)
  worker.on('message', (m) => {
    if (m.ready !== undefined) return m.ready ? resolve() : reject(new Error(m.error?.message))
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (m.error) w.reject(new Error(m.error.message))
    else w.resolve(m.result)
  })
})
const send = (op, stmt) =>
  new Promise((resolve, reject) => {
    const id = ++next
    waiting.set(id, { resolve, reject })
    worker.postMessage({ id, op, stmt })
  })

for (let batch = Number(first); ; batch++) {
  await send('begin', 'BEGIN IMMEDIATE')
  await send('execute', {
    sql: `WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < ?)
      INSERT INTO batches (batch, n, body) SELECT ?, i, 'crate ' || hex(randomblob(60)) FROM c`,
    args: [Number(rows), batch],
  })
  process.stdout.write(`committing ${batch}\n`)
  await send('commit')
  process.stdout.write(`ack ${batch}\n`)
}
