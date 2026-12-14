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
  const bootRes = await build({
    metafile: true,
    entryPoints: [path.join(root, 'src', 'lib', 'standaloneBoot.ts')],
    outfile: path.join(standalone, 'workers', 'standalone-boot.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    logLevel: 'warning',
  })
  Object.assign(inputs, bootRes.metafile.inputs)
  // Which packages went in, for the third-party notices.
  fs.mkdirSync(bundlesDir(root), { recursive: true })
  fs.writeFileSync(path.join(bundlesDir(root), 'workers.json'), JSON.stringify({ inputs }))
  console.log(`prepare-standalone: bundled ${entries.length} worker(s) + standalone-boot`)
}

// Replace Next's default startServer/router-server bootstrap in standalone/server.js with a
// direct NextNodeServer runner that pre-warms the writer thread, enforces checkRequestGuard,
// applies routes-manifest headers, serves .next/static & public/ directly, and notifies Electron
// main via utilityProcess parentPort as soon as the port listens.
{
  const serverFile = path.join(standalone, 'server.js')
  const serverSrc = fs.readFileSync(serverFile, 'utf8')
  const marker = '// __GG_DIRECT_NEXT_SERVER__'
  if (!serverSrc.includes(marker)) {
    const cfgMatch = serverSrc.match(/^const nextConfig = (\{.*\})\r?$/m)
    if (!cfgMatch) {
      console.error('prepare-standalone: expected "const nextConfig = {...}" line in standalone server.js')
      process.exit(1)
    }
    const nextConfigJson = cfgMatch[1]
    const directServerJs = [
      "import fs from 'node:fs'",
      "import http from 'node:http'",
      "import path from 'node:path'",
      "import { fileURLToPath } from 'node:url'",
      "import module from 'node:module'",
      'const require = module.createRequire(import.meta.url)',
      "const __dirname = fileURLToPath(new URL('.', import.meta.url))",
      marker,
      "const { prewarmFromEnv, checkRequestGuard } = require(path.join(__dirname, 'workers', 'standalone-boot.cjs'))",
      'try {',
      '  prewarmFromEnv()',
      '} catch {}',
      "process.env.NODE_ENV = 'production'",
      'process.chdir(__dirname)',
      'const currentPort = parseInt(process.env.PORT, 10) || 3000',
      "const hostname = process.env.HOSTNAME || '127.0.0.1'",
      'let keepAliveTimeout = parseInt(process.env.KEEP_ALIVE_TIMEOUT, 10)',
      `const nextConfig = ${nextConfigJson}`,
      'process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(nextConfig)',
      '',
      'const MIME = {',
      "  '.js': 'application/javascript; charset=utf-8',",
      "  '.mjs': 'application/javascript; charset=utf-8',",
      "  '.css': 'text/css; charset=utf-8',",
      "  '.svg': 'image/svg+xml',",
      "  '.png': 'image/png',",
      "  '.webp': 'image/webp',",
      "  '.jpg': 'image/jpeg',",
      "  '.jpeg': 'image/jpeg',",
      "  '.gif': 'image/gif',",
      "  '.ico': 'image/x-icon',",
      "  '.woff': 'font/woff',",
      "  '.woff2': 'font/woff2',",
      "  '.ttf': 'font/ttf',",
      "  '.json': 'application/json; charset=utf-8',",
      "  '.txt': 'text/plain; charset=utf-8',",
      "  '.html': 'text/html; charset=utf-8',",
      "  '.hdr': 'image/vnd.radiance',",
      "  '.wasm': 'application/wasm',",
      '}',
      '',
      "const staticDir = path.resolve(__dirname, '.next', 'static')",
      'const staticPrefix = staticDir + path.sep',
      "const publicDir = path.resolve(__dirname, 'public')",
      'const publicPrefix = publicDir + path.sep',
      'let headerRules = []',
      'try {',
      "  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '.next', 'routes-manifest.json'), 'utf8'))",
      '  if (Array.isArray(manifest.headers)) {',
      '    headerRules = manifest.headers.map((r) => ({ re: new RegExp(r.regex), headers: r.headers || [] }))',
      '  }',
      '} catch {}',
      '',
      'async function tryServeFile(rootDir, rootPrefix, relPath, cacheControl, method, res) {',
      "  if (!relPath || relPath.includes('\\0')) return false",
      '  const resolved = path.resolve(rootDir, relPath)',
      '  if (!resolved.startsWith(rootPrefix)) return false',
      "  if (method === 'HEAD') {",
      '    let st',
      '    try {',
      '      st = await fs.promises.stat(resolved)',
      '    } catch {',
      '      return false',
      '    }',
      '    if (!st.isFile()) return false',
      '    const ext = path.extname(resolved).toLowerCase()',
      "    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream')",
      "    res.setHeader('Content-Length', String(st.size))",
      "    res.setHeader('Cache-Control', cacheControl)",
      '    res.statusCode = 200',
      '    res.end()',
      '    return true',
      '  }',
      '  let body',
      '  try {',
      '    body = await fs.promises.readFile(resolved)',
      '  } catch {',
      '    return false',
      '  }',
      '  const ext = path.extname(resolved).toLowerCase()',
      "  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream')",
      "  res.setHeader('Content-Length', String(body.length))",
      "  res.setHeader('Cache-Control', cacheControl)",
      '  res.statusCode = 200',
      '  res.end(body)',
      '  return true',
      '}',
      '',
      "const NextNodeServer = require('next/dist/server/next-server').default",
      'const app = new NextNodeServer({',
      '  hostname,',
      '  port: currentPort,',
      '  dir: __dirname,',
      '  dev: false,',
      '  minimalMode: false,',
      '  conf: nextConfig,',
      '  customServer: false,',
      '})',
      'const handler = app.getRequestHandler()',
      'await app.prepare()',
      '',
      'let prewarmPromise = null',
      'let prewarmConsumed = false',
      'function startHomePrewarm() {',
      '  if (prewarmPromise || prewarmConsumed) return',
      '  prewarmPromise = new Promise((resolve) => {',
      '    const req = http.get(',
      '      {',
      '        host: hostname,',
      '        port: currentPort,',
      "        path: '/',",
      "        headers: { 'x-gg-prewarm-internal': '1', host: hostname + ':' + currentPort },",
      '      },',
      '      (res) => {',
      '        if (res.statusCode !== 200) {',
      '          res.resume()',
      '          resolve(null)',
      '          return',
      '        }',
      '        const chunks = []',
      "        res.on('data', (c) => chunks.push(c))",
      "        res.on('end', () => {",
      '          resolve({ statusCode: 200, headers: res.headers, body: Buffer.concat(chunks), expiresAt: Date.now() + 5000 })',
      '        })',
      "        res.on('error', () => resolve(null))",
      '      },',
      '    )',
      "    req.on('error', () => resolve(null))",
      '  })',
      '  setTimeout(() => {',
      '    prewarmConsumed = true',
      '    prewarmPromise = null',
      '  }, 5000).unref()',
      '}',
      '',
      'const srv = http.createServer(async (req, res) => {',
      '  try {',
      "    const urlObj = new URL(req.url || '/', 'http://127.0.0.1')",
      '    let decodedPath',
      '    try {',
      '      decodedPath = decodeURIComponent(urlObj.pathname)',
      '    } catch {',
      '      res.statusCode = 400',
      "      res.end('Bad Request')",
      '      return',
      '    }',
      "    const method = req.method || 'GET'",
      "    const refused = checkRequestGuard(method, decodedPath, req.headers.host || '', req.headers.origin ?? null)",
      '    if (refused) {',
      '      res.statusCode = refused.status',
      "      res.setHeader('Content-Type', 'application/json')",
      "      res.setHeader('Cache-Control', 'no-store')",
      '      res.end(JSON.stringify({ error: refused.error }))',
      '      return',
      '    }',
      '    for (const rule of headerRules) {',
      '      if (rule.re.test(decodedPath)) {',
      '        for (const h of rule.headers) res.setHeader(h.key, h.value)',
      '      }',
      '    }',
      "    if (method === 'GET' || method === 'HEAD') {",
      "      if (decodedPath.startsWith('/_next/static/')) {",
      "        const rel = decodedPath.slice('/_next/static/'.length)",
      "        if (await tryServeFile(staticDir, staticPrefix, rel, 'public, max-age=31536000, immutable', method, res)) return",
      '        res.statusCode = 404',
      "        res.end('Not Found')",
      '        return',
      '      }',
      "      if (decodedPath !== '/') {",
      "        const rel = decodedPath.replace(/^\\/+/, '')",
      "        if (await tryServeFile(publicDir, publicPrefix, rel, 'public, max-age=3600', method, res)) return",
      '      }',
      '    }',
      "    const isInternalPrewarm = req.headers['x-gg-prewarm-internal'] === '1'",
      "    if (!isInternalPrewarm && !prewarmConsumed && prewarmPromise && method === 'GET' && decodedPath === '/') {",
      '      prewarmConsumed = true',
      "      if (!urlObj.search && !req.headers.cookie && !req.headers.rsc && !req.headers['next-router-state-tree']) {",
      '        const cached = await prewarmPromise',
      '        prewarmPromise = null',
      '        if (cached && Date.now() <= cached.expiresAt) {',
      '          for (const [k, v] of Object.entries(cached.headers)) {',
      "            const lower = k.toLowerCase()",
      "            if (lower === 'transfer-encoding' || lower === 'connection' || lower === 'keep-alive' || lower === 'content-length' || v === undefined) continue",
      '            res.setHeader(k, v)',
      '          }',
      "          res.setHeader('Content-Length', String(cached.body.length))",
      '          res.statusCode = cached.statusCode',
      '          res.end(cached.body)',
      '          return',
      '        }',
      '      } else {',
      '        prewarmPromise = null',
      '      }',
      '    }',
      '    await handler(req, res)',
      '  } catch (err) {',
      '    console.error(err)',
      '    if (!res.headersSent) {',
      '      res.statusCode = 500',
      "      res.end('Internal Server Error')",
      '    } else if (!res.writableEnded) {',
      '      res.end()',
      '    }',
      '  }',
      '})',
      '',
      'if (!Number.isNaN(keepAliveTimeout) && Number.isFinite(keepAliveTimeout) && keepAliveTimeout >= 0) {',
      '  srv.keepAliveTimeout = keepAliveTimeout',
      '}',
      "srv.on('error', (err) => {",
      '  console.error(err)',
      '  process.exit(1)',
      '})',
      'srv.listen(currentPort, hostname, () => {',
      "  const notify = { channel: 'gamegrid-lifecycle', op: 'listening' }",
      '  if (process.parentPort) {',
      '    try {',
      '      process.parentPort.postMessage(notify)',
      '    } catch {}',
      "  } else if (typeof process.send === 'function') {",
      '    try {',
      '      process.send(notify)',
      '    } catch {}',
      '  }',
      "  if (process.env.GG_WARMUP_HOME === '1') {",
      '    setImmediate(startHomePrewarm)',
      '  }',
      '  console.log(`Ready in ${Math.round(performance.now())}ms`)',
      '})',
    ].join('\n')
    fs.writeFileSync(serverFile, directServerJs)
  }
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

// Prune non-runtime build artifacts (source maps, TS declarations, docs, foreign sharp binaries)
// while keeping all LICENSE/NOTICE/COPYING/COPYRIGHT and package.json files for third-party-notices.
const KEEP_FILE = /^(licen[cs]e|copying|notice|copyright|package\.json)/i
const PRUNE_FILE = /(?:\.map|\.d\.[cm]?ts|\.tsbuildinfo|^(?:readme|changelog|history)(?:\.[^/\\]+)?)$/i
const HOST_ARCH = `${process.platform}-${process.arch}`

function pruneNonHostSharp(baseDir) {
  const imgDir = path.join(baseDir, '@img')
  if (!fs.existsSync(imgDir)) return { dirs: 0, bytes: 0 }
  let dirs = 0
  let bytes = 0
  for (const name of fs.readdirSync(imgDir)) {
    if (!/^sharp-(?:libvips-)?/.test(name)) continue
    if (name.endsWith(HOST_ARCH)) continue
    const target = path.join(imgDir, name)
    for (const entry of fs.globSync('**/*', { cwd: target })) {
      try {
        const st = fs.statSync(path.join(target, entry))
        if (st.isFile()) bytes += st.size
      } catch {}
    }
    fs.rmSync(target, { recursive: true, force: true })
    dirs++
  }
  return { dirs, bytes }
}

function pruneTree(dir) {
  if (!fs.existsSync(dir)) return { files: 0, bytes: 0 }
  let files = 0
  let bytes = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      const sub = pruneTree(p)
      files += sub.files
      bytes += sub.bytes
      continue
    }
    if (KEEP_FILE.test(entry.name)) continue
    if (PRUNE_FILE.test(entry.name)) {
      bytes += fs.statSync(p).size
      fs.rmSync(p, { force: true })
      files++
    }
  }
  return { files, bytes }
}

const s1 = pruneNonHostSharp(path.join(standalone, 'node_modules'))
const s2 = pruneNonHostSharp(path.join(standalone, '.next', 'node_modules'))
const t1 = pruneTree(path.join(standalone, 'node_modules'))
const t2 = pruneTree(path.join(standalone, '.next'))
const totalFiles = t1.files + t2.files
const totalMB = ((s1.bytes + s2.bytes + t1.bytes + t2.bytes) / (1024 * 1024)).toFixed(2)
console.log(`prepare-standalone: pruned ${totalFiles} non-runtime file(s) & ${s1.dirs + s2.dirs} foreign sharp dir(s) (-${totalMB} MB)`)
console.log('prepare-standalone: done')
