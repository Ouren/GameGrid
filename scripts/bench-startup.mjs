/**
 * Repeatable startup benchmark against the packaged app (release/latest.txt) using throwaway
 * temp userData directories. Measures both standalone server.js phases (plus unique files opened)
 * and real Electron GUI startup (launch -> splash -> main window -> Overview visible & FCP),
 * then asserts >= 60% speedup vs the v1.2.0 baseline unless --no-assert is passed.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { _electron as electron } from '@playwright/test'

const BASELINE = {
  warmGuiOverviewMs: 2330,
  warmGuiFcpMs: 2574,
  standaloneWarmHomeMs: 2028,
  uniqueFilesOpened: 1068,
}
const TARGET_RATIO = 0.4 // <= 40% of baseline (>= 60% reduction)
const noAssert = process.argv.includes('--no-assert')

function resolveReleaseDir() {
  const latest = path.resolve('release', 'latest.txt')
  const rel = fs.existsSync(latest) ? fs.readFileSync(latest, 'utf8').trim() : path.resolve('release')
  const exe = {
    win32: () => path.join(rel, 'win-unpacked', 'GameGrid.exe'),
    darwin: () => {
      const dir = fs.readdirSync(rel).find((d) => d.startsWith('mac'))
      return path.join(rel, dir ?? 'mac', 'GameGrid.app', 'Contents', 'MacOS', 'GameGrid')
    },
    linux: () => path.join(rel, 'linux-unpacked', 'gamegrid'),
  }[process.platform]?.()
  const srv =
    process.platform === 'darwin'
      ? path.join(path.dirname(path.dirname(exe)), 'Resources', 'server')
      : path.join(path.dirname(exe), 'resources', 'server')
  if (!exe || !fs.existsSync(exe)) throw new Error(`Packaged app not found at ${exe}. Run "npm run package:dir" first.`)
  if (!fs.existsSync(path.join(srv, 'server.js'))) throw new Error(`Packaged server not found at ${srv}`)
  return { exe, srv }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
    s.on('error', reject)
  })
}

async function benchStandalone(label, srvDir, ud, traceFiles = false) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-bench-srv-'))
  const srvFile = path.join(srvDir, 'server.js')
  let scriptPath = srvFile
  if (traceFiles) {
    const hook = `
import __fs from 'node:fs';
const __opens = new Set();
const __track = (p) => { if (typeof p === 'string') __opens.add(p); };
const __r = __fs.readFileSync; __fs.readFileSync = function(p, ...a) { __track(p); return __r.call(this, p, ...a); };
const __o = __fs.openSync; __fs.openSync = function(p, ...a) { __track(p); return __o.call(this, p, ...a); };
process.on('message', (m) => { if (m === 'dump-opens') process.send({ uniqueFilesOpened: __opens.size }); });
`
    const patched = fs
      .readFileSync(srvFile, 'utf8')
      .replace('const require = module.createRequire(import.meta.url)', `const require = module.createRequire(${JSON.stringify(srvFile)})`)
      .replace("const __dirname = fileURLToPath(new URL('.', import.meta.url))", `const __dirname = ${JSON.stringify(srvDir)}`)
    scriptPath = path.join(tmp, 'srv.mjs')
    fs.writeFileSync(scriptPath, `${hook}\n${patched}`)
  }

  const port = await freePort()
  const dbFile = path.join(ud, 'gamegrid.db').replace(/\\/g, '/')
  const t0 = performance.now()
  const dt = () => Math.round(performance.now() - t0)
  const child = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', scriptPath], {
    cwd: srvDir,
    env: {
      ...process.env,
      PORT: String(port),
      HOSTNAME: '127.0.0.1',
      DATABASE_URL: `file:${dbFile}`,
      GG_USER_DATA_DIR: ud,
      GG_CACHE_DIR: path.join(ud, 'cache'),
      GG_WORKER_DIR: path.join(srvDir, 'workers'),
      GG_AUTOSTART: '1',
      PAYLOAD_SECRET: 'bench-secret-0123456789abcdef',
      NODE_ENV: 'production',
    },
    stdio: ['ignore', 'pipe', 'pipe', ...(traceFiles ? ['ipc'] : [])],
  })
  let tReady = null
  let exited = null
  let stderr = ''
  child.stdout.on('data', (d) => {
    if (tReady === null && d.toString().includes('Ready in')) tReady = dt()
  })
  child.stderr.on('data', (d) => {
    stderr += d.toString()
  })
  child.on('exit', (code, signal) => {
    exited = { code, signal }
  })

  const req = (p) =>
    new Promise((resolve, reject) => {
      const st = performance.now()
      http
        .get({ host: '127.0.0.1', port, path: p, timeout: 30_000 }, (resp) => {
          let body = ''
          resp.on('data', (c) => (body += c))
          resp.on('end', () => resolve({ status: resp.statusCode, ms: Math.round(performance.now() - st), bytes: body.length }))
        })
        .on('error', reject)
    })

  let health = null
  let tHealthDone = null
  while (!health && exited === null && performance.now() - t0 < 30_000) {
    try {
      const h = await req('/health')
      if (h.status === 200) {
        health = h
        tHealthDone = dt()
      } else {
        await new Promise((r) => setTimeout(r, 20))
      }
    } catch {
      await new Promise((r) => setTimeout(r, 15))
    }
  }
  if (!health) {
    child.kill('SIGKILL')
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    throw new Error(`${label}: server exited/timed out (${JSON.stringify(exited)}): ${stderr.slice(0, 800)}`)
  }
  const home1 = await req('/')
  const tHome1Done = dt()
  const home2 = await req('/')
  let uniqueFilesOpened = null
  if (traceFiles) {
    const info = await new Promise((resolve) => {
      const done = (v) => {
        child.off('message', onMsg)
        child.off('exit', onExit)
        resolve(v)
      }
      const onMsg = (m) => {
        if (m && typeof m === 'object' && 'uniqueFilesOpened' in m) done(m)
      }
      const onExit = () => done({ uniqueFilesOpened: null })
      child.on('message', onMsg)
      child.once('exit', onExit)
      child.send('dump-opens')
    })
    uniqueFilesOpened = info.uniqueFilesOpened
  }
  child.kill('SIGKILL')
  await new Promise((r) => child.once('exit', r))
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  return { label, tReady, healthMs: health?.ms ?? null, tHealthDone, home1Ms: home1?.ms ?? null, tHome1Done, home2Ms: home2?.ms ?? null, uniqueFilesOpened }
}

async function benchGui(label, exe, ud) {
  const launchWallEpochMs = Date.now()
  const t0 = performance.now()
  const dt = () => Math.round(performance.now() - t0)
  const app = await electron.launch({
    executablePath: exe,
    args: ['--disable-gpu-shader-disk-cache'],
    env: { ...process.env, GG_USER_DATA: ud, GG_TEST_DISPLAY: 'secondary', GG_SKIP_SETUP_WIZARD: '1' },
    timeout: 60_000,
  })
  try {
    const tLaunched = dt()
    let tSplash = null
    let tMainCreated = null
    let mainPage = null

    const inspect = (p) => {
      const url = p.url()
      if (url.includes('splash.html') && tSplash === null) tSplash = dt()
      if (url.startsWith('http://127.0.0.1:') && !url.includes('/posters/')) {
        if (tMainCreated === null) tMainCreated = dt()
        mainPage = p
      }
    }
    for (const p of app.windows()) inspect(p)
    app.on('window', (p) => {
      inspect(p)
      p.on('framenavigated', () => inspect(p))
    })

    while (!mainPage && performance.now() - t0 < 45_000) {
      for (const p of app.windows()) inspect(p)
      if (!mainPage) await new Promise((r) => setTimeout(r, 20))
    }
    if (!mainPage) {
      throw new Error(`${label}: main window did not appear within 45s`)
    }
    await mainPage.waitForLoadState('domcontentloaded')
    const tMainDcl = dt()
    await mainPage.getByRole('heading', { name: 'Overview' }).waitFor({ state: 'visible', timeout: 30_000 })
    const tMainOverview = dt()
    const nav = await mainPage.evaluate(async () => {
      const n = performance.getEntriesByType('navigation')[0]
      let fcp = performance.getEntriesByType('paint').find((x) => x.name === 'first-contentful-paint')
      if (!fcp) {
        fcp = await new Promise((resolve) => {
          let done = false
          let obs
          const finish = (entry) => {
            if (done) return
            done = true
            clearTimeout(timer)
            obs?.disconnect()
            resolve(entry)
          }
          const timer = setTimeout(() => finish(performance.getEntriesByType('paint').find((x) => x.name === 'first-contentful-paint')), 1500)
          try {
            obs = new PerformanceObserver((list) => {
              const hit = list.getEntries().find((x) => x.name === 'first-contentful-paint')
              if (hit) finish(hit)
            })
            obs.observe({ type: 'paint', buffered: true })
          } catch {
            finish(undefined)
          }
        })
      }
      return {
        ttfb: n ? Math.round(n.responseStart - n.startTime) : null,
        fcpFromNav: fcp ? Math.round(fcp.startTime) : null,
        fcpEpochMs: fcp ? Math.round(performance.timeOrigin + fcp.startTime) : null,
        loadFromNav: n ? Math.round(n.loadEventEnd - n.startTime) : null,
      }
    })
    const totalFcp = nav.fcpEpochMs !== null ? Math.max(0, nav.fcpEpochMs - launchWallEpochMs) : null
    return { label, tLaunched, tSplash, tMainCreated, tMainDcl, tMainOverview, nav, totalFcp }
  } finally {
    await app.close().catch(() => undefined)
  }
}

const pct = (now, base) => `${Math.round(((base - now) / base) * 100)}%`

async function main() {
  const { exe, srv } = resolveReleaseDir()
  const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-bench-'))
  const udSrv = path.join(rootTmp, 'srv')
  const udGui = path.join(rootTmp, 'gui')
  fs.mkdirSync(udSrv, { recursive: true })
  fs.mkdirSync(udGui, { recursive: true })

  try {
    const srvCold = await benchStandalone('STANDALONE_FRESH_DB', srv, udSrv, false)
    const srvWarm = await benchStandalone('STANDALONE_WARM_DB', srv, udSrv, false)
    const srvFiles = await benchStandalone('STANDALONE_WARM_TRACE', srv, udSrv, true)

    const guiFresh = await benchGui('GUI_FRESH_DB', exe, udGui)
    const guiWarm1 = await benchGui('GUI_WARM_DB_1', exe, udGui)
    const guiWarm2 = await benchGui('GUI_WARM_DB_2', exe, udGui)

    const warmOverview = Math.min(guiWarm1.tMainOverview, guiWarm2.tMainOverview)
    const warmFcp = Math.min(guiWarm1.totalFcp ?? Infinity, guiWarm2.totalFcp ?? Infinity)
    const summary = {
      baseline: BASELINE,
      standalone: { srvCold, srvWarm, uniqueFilesOpened: srvFiles.uniqueFilesOpened },
      gui: { guiFresh, guiWarm1, guiWarm2 },
      comparison: {
        warmGuiOverviewMs: `${warmOverview} ms vs ${BASELINE.warmGuiOverviewMs} ms (${pct(warmOverview, BASELINE.warmGuiOverviewMs)} reduction)`,
        warmGuiFcpMs: `${warmFcp} ms vs ${BASELINE.warmGuiFcpMs} ms (${pct(warmFcp, BASELINE.warmGuiFcpMs)} reduction)`,
        standaloneWarmHomeMs: `${srvWarm.tHome1Done} ms vs ${BASELINE.standaloneWarmHomeMs} ms (${pct(srvWarm.tHome1Done, BASELINE.standaloneWarmHomeMs)} reduction)`,
        uniqueFilesOpened: `${srvFiles.uniqueFilesOpened} vs ${BASELINE.uniqueFilesOpened} (${pct(srvFiles.uniqueFilesOpened, BASELINE.uniqueFilesOpened)} reduction)`,
      },
    }
    console.log(JSON.stringify(summary, null, 2))

    if (!noAssert) {
      const checks = {
        'warm GUI Overview >= 60% faster': warmOverview <= BASELINE.warmGuiOverviewMs * TARGET_RATIO,
        'warm GUI FCP >= 60% faster': warmFcp <= BASELINE.warmGuiFcpMs * TARGET_RATIO,
        'standalone warm home >= 60% faster': srvWarm.tHome1Done <= BASELINE.standaloneWarmHomeMs * TARGET_RATIO,
        'unique files opened <= 450': (srvFiles.uniqueFilesOpened ?? Infinity) <= 450,
      }
      for (const [k, ok] of Object.entries(checks)) console.log(`${ok ? 'PASS' : 'FAIL'}  ${k}`)
      if (!Object.values(checks).every(Boolean)) process.exitCode = 1
    }
  } finally {
    try {
      fs.rmSync(rootTmp, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 })
    } catch {
      // Best-effort temp cleanup; never mask benchmark errors on Windows file locks.
    }
  }
}

await main()
