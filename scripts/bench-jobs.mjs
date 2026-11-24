// Benchmark (not a gate): does moving FBX analysis off the server's event loop keep requests fast?
//
// Serves a stand-in for GET /files (a small JSON reply) from this process, fires a request every
// 20 ms, and reports latency while the biggest sample FBX is analysed in four ways:
//   idle           nothing running (baseline)
//   in-thread      scanFbx on the server's thread (what runs today)
//   worker_threads scan in a worker, bytes transferred (zero copy)
//   child-process  scan in a forked Node process, bytes sent over IPC (stand-in for Electron's
//                  utilityProcess, which is also a separate Node process; Electron is not installed
//                  here so the real thing cannot be run. A utilityProcess cannot transfer an
//                  ArrayBuffer either, so the bytes are copied, as here.)
//
// Usage: node scripts/bench-jobs.mjs [path-to.fbx] [--json]
import { fork } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const asJson = args.includes('--json')
const fbxPath = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(root, 'samples/Meshes/alien_HP.fbx'))
if (!fs.existsSync(fbxPath)) {
  console.error(`bench-jobs: sample not found: ${fbxPath}`)
  process.exit(1)
}

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-bench-jobs-'))
const bundle = async (entry, name, format) => {
  const file = path.join(out, name)
  await build({ entryPoints: [entry], outfile: file, bundle: true, platform: 'node', format, target: 'node22', logLevel: 'silent' })
  return file
}
const workerFile = await bundle(path.join(root, 'src/jobs/workers/fbxScan.worker.ts'), 'fbx-worker.cjs', 'cjs')
const scanEsm = await bundle(path.join(root, 'src/engine/fbx/scan.ts'), 'fbx-scan.mjs', 'esm')
const scanCjs = await bundle(path.join(root, 'src/engine/fbx/scan.ts'), 'fbx-scan.cjs', 'cjs')
const { scanFbx } = await import(pathToFileURL(scanEsm).href)
const childFile = path.join(out, 'fbx-child.cjs')
fs.writeFileSync(
  childFile,
  `const { scanFbx } = require(${JSON.stringify(scanCjs)});
process.on('message', (m) => { try { const r = scanFbx(new Uint8Array(m.bytes.buffer, m.bytes.byteOffset, m.bytes.byteLength)); process.send({ ok: true, r: r.triangles ?? 0 }) } catch (e) { process.send({ ok: false }) } })`,
)

// ---- the stand-in server and the probe ----
const payload = JSON.stringify({ docs: Array.from({ length: 200 }, (_, i) => ({ id: i, name: `file-${i}.png`, size: i * 10 })) })
const server = http.createServer((_, res) => {
  res.setHeader('content-type', 'application/json')
  res.end(payload)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const agent = new http.Agent({ keepAlive: true })

const probeOnce = () =>
  new Promise((resolve) => {
    const t = performance.now()
    const req = http.get({ host: '127.0.0.1', port, path: '/files', agent }, (res) => {
      res.resume()
      res.on('end', () => resolve(performance.now() - t))
    })
    req.on('error', () => resolve(Infinity))
  })

async function measure(label, work) {
  const samples = []
  let done = false
  const t0 = performance.now()
  const running = work().finally(() => (done = true))
  running.catch(() => undefined)
  while (!done) {
    // A timer that fires late is the same stall a real request would see, so count that too.
    const due = performance.now() + 20
    await new Promise((r) => setTimeout(r, 20))
    const late = Math.max(0, performance.now() - due)
    samples.push((await probeOnce()) + late)
  }
  const result = await running
  const wall = performance.now() - t0
  samples.sort((a, b) => a - b)
  const q = (p) => samples[Math.min(samples.length - 1, Math.floor(samples.length * p))]
  return { label, wallMs: Math.round(wall), requests: samples.length, p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +samples[samples.length - 1].toFixed(1), result }
}

const readBytes = () => fs.promises.readFile(fbxPath)
const results = []

results.push(await measure('idle (1.5 s)', () => new Promise((r) => setTimeout(r, 1500))))

results.push(
  await measure('in-thread', async () => {
    const buf = await readBytes()
    return scanFbx(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)).triangles
  }),
)

results.push(
  await measure('worker_threads', async () => {
    const buf = await readBytes()
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    const w = new Worker(workerFile)
    try {
      return await new Promise((resolve, reject) => {
        w.once('message', (m) => (m.ok ? resolve(m.result.triangles) : reject(new Error(m.error?.message))))
        w.once('error', reject)
        w.postMessage({ id: 1, payload: { bytes: ab } }, [ab])
      })
    } finally {
      await w.terminate()
    }
  }),
)

results.push(
  await measure('child-process (utilityProcess stand-in)', async () => {
    const buf = await readBytes()
    const child = fork(childFile, { serialization: 'advanced' })
    try {
      return await new Promise((resolve, reject) => {
        child.once('message', (m) => (m.ok ? resolve(m.r) : reject(new Error('scan failed'))))
        child.once('error', reject)
        child.send({ bytes: buf })
      })
    } finally {
      child.kill()
    }
  }),
)

server.close()
agent.destroy()
fs.rmSync(out, { recursive: true, force: true })

const env = { node: process.version, cpus: os.cpus().length, platform: process.platform, fileMiB: Math.round(fs.statSync(fbxPath).size / 1048576), sample: path.basename(fbxPath) }
if (asJson) console.log(JSON.stringify({ env, results }, null, 2))
else {
  console.log(`bench-jobs  ${env.sample} (${env.fileMiB} MiB)  node ${env.node}  ${env.cpus} cpus  ${env.platform}`)
  console.log('mode'.padEnd(42), 'wall ms'.padStart(8), 'reqs'.padStart(6), 'p50'.padStart(8), 'p95'.padStart(8), 'max'.padStart(9))
  for (const r of results) console.log(r.label.padEnd(42), String(r.wallMs).padStart(8), String(r.requests).padStart(6), `${r.p50}`.padStart(8), `${r.p95}`.padStart(8), `${r.max}`.padStart(9))
  console.log('latencies in ms; probe = GET /files stand-in every 20 ms, timer lateness included')
}
