// Next's standalone output leaves out static assets and public/. Copy them in so the
// standalone server.js can serve everything on its own (Next.js documents this step).
import fs from 'node:fs'
import path from 'node:path'

import { bundlesDir } from './third-party-notices.mjs'

const root = process.cwd()
const standalone = path.join(root, '.next', 'standalone')
if (!fs.existsSync(path.join(standalone, 'server.js'))) {
  console.error('prepare-standalone: .next/standalone/server.js not found. Is output: "standalone" set?')
  process.exit(1)
}

const copy = (from, to) => {
  if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true })
}
copy(path.join(root, '.next', 'static'), path.join(standalone, '.next', 'static'))
copy(path.join(root, 'public'), path.join(standalone, 'public'))

// Worker-thread bundles (src/jobs/workers/*.worker.ts) are not part of the Next build. Bundle each
// to a single .cjs in standalone/workers; Electron points GG_WORKER_DIR there. Pure CPU code only.
{
  const { build } = await import('esbuild')
  const workerSrc = path.join(root, 'src', 'jobs', 'workers')
  const entries = fs.existsSync(workerSrc) ? fs.readdirSync(workerSrc).filter((f) => f.endsWith('.worker.ts')) : []
  const inputs = {}
  for (const f of entries) {
    const { metafile } = await build({
      metafile: true,
      entryPoints: [path.join(workerSrc, f)],
      outfile: path.join(standalone, 'workers', f.replace(/\.ts$/, '.cjs')),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      logLevel: 'warning',
    })
    Object.assign(inputs, metafile.inputs)
  }
  // Which packages went in, for the third-party notices.
  fs.mkdirSync(bundlesDir(root), { recursive: true })
  fs.writeFileSync(path.join(bundlesDir(root), 'workers.json'), JSON.stringify({ inputs }))
  console.log(`prepare-standalone: bundled ${entries.length} worker(s)`)
}

// The database writer thread is plain JavaScript that runs as it is; it uses the server's own packages.
fs.mkdirSync(path.join(standalone, 'workers'), { recursive: true })
for (const file of ['writerWorker.mjs', 'mayPoison.mjs']) {
  fs.copyFileSync(path.join(root, 'src', 'lib', file), path.join(standalone, 'workers', file))
}

// Next's image generator for next/og, which GameGrid does not use. It is under the MPL, and Next's
// tracer copies it into every server. check:licenses fails if a copy ships anywhere else.
fs.rmSync(path.join(standalone, 'node_modules', 'next', 'dist', 'compiled', '@vercel', 'og'), { recursive: true, force: true })

// Never ship a local dev database or env file inside the app.
for (const f of fs.readdirSync(standalone)) {
  if (/^\.env/.test(f) || /\.db(-wal|-shm)?$/.test(f)) fs.rmSync(path.join(standalone, f), { force: true })
}
console.log('prepare-standalone: done')
