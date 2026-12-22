/**
 * Electron main process. Runs the Next.js standalone server (Payload inside) in a utilityProcess,
 * bound to 127.0.0.1 on a free port, then opens a window on it.
 *
 * Smoke mode (GG_SMOKE_OUT=<file>): no window; does a Payload write/read round trip over HTTP,
 * writes the result as JSON to that file, and quits. Used by scripts/smoke-packaged.mjs.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, safeStorage, screen, shell, type Rectangle } from 'electron'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

import { ISSUE_FIELD_WRITES_ENV, issueFieldWritesOn } from '../src/desktop/fieldWrites'
import type { MainGithubBroker } from '../src/desktop/githubBroker'
import type { GithubWriter } from '../src/desktop/githubWrites'
import { createInputRecency } from '../src/desktop/inputRecency'
import type { BrokerMessage } from '../src/desktop/ipcBroker'
import { isBrokerMessage } from '../src/desktop/ipcBrokerGuard'
import { isServerListeningMessage, SERVER_STOP_MS } from '../src/desktop/lifecycle'
import { singleWriterEnabled } from '../src/lib/writerMode'
import type * as GithubBridgeModule from './githubBridge'
import { classifyExternalUrl } from './externalUrl'
import { readAgentAccess, removeAgentEndpoint, writeAgentAccess, writeAgentEndpoint } from '../src/storage/agentEndpoint'
import { createRotatingLog, rotateIfLarge } from '../src/storage/logRotate'
import { buildLaunchArgs, detectInstalledTools, readTools, writeTools } from './toolsStore'
import { isOpenable, isScriptCapable } from './openable'
import { isAppOrigin, mayArmSend } from './origin'
import { plainText } from './plainLog'
import { buildServerEnv } from './serverEnv'
import { stopServer, type StoppableServer } from './shutdown'
import { healthOrExit, ServerStoppedError, startupFailure } from './startup'
import { resolveInitialRoute } from './setupTrigger'
import {
  DEFAULT_APPEARANCE,
  appearanceInitScript,
  parseAppearance,
  skinBackgroundColor,
  type Appearance,
} from '../src/prefs/appearance'
import { MIN_HEIGHT, MIN_WIDTH, parseSavedBounds, placeWindow, type WindowPlacement } from '../src/desktop/windowBounds'
import { windowKeyAction, ZOOM_STEP } from './windowKeys'

const HOST = '127.0.0.1'
const smokeOut = process.env.GG_SMOKE_OUT

if (process.env.GG_USER_DATA) app.setPath('userData', path.resolve(process.env.GG_USER_DATA))

let server: StoppableServer | null = null
/** Resolves with the exit code when the current server process ends. */
let serverExited: Promise<number> = new Promise(() => undefined)
/** Resolves when standalone server.js notifies via IPC that its HTTP server is listening. */
let serverListeningIpc: Promise<void> = new Promise(() => undefined)
/** Pre-reserved localhost port started before app.whenReady() completes. */
let earlyPort: Promise<number> | null = null
const serverLogFile = () => path.join(app.getPath('userData'), 'logs', 'server.log')
/** Written at once: used while quitting, when a stream would not be flushed in time. */
function noteInServerLog(line: string): void {
  try {
    fs.appendFileSync(serverLogFile(), `${line}
`)
  } catch {
    // The log is for diagnosis only: quitting goes on.
  }
}
let serverBase = ''

/** Per-launch secret: only this process can ask the server for a file's OS path (/files/:id/os-path). */
const MAIN_TOKEN = crypto.randomBytes(32).toString('hex')
/** Per-launch secret for the opt-in read-only local agent API (/agent/v1/*). */
const AGENT_TOKEN = crypto.randomBytes(32).toString('hex')

function mcpScriptPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'cli', 'gamegrid-mcp.cjs')
    : path.join(app.getAppPath(), 'dist-cli', 'gamegrid-mcp.cjs')
}

function agentStatusPayload(base: string): { enabled: boolean; allowWrites: boolean; url: string | null; mcpScriptPath: string } {
  const { enabled, allowWrites } = readAgentAccess(app.getPath('userData'))
  return {
    enabled,
    allowWrites: Boolean(enabled && allowWrites),
    url: enabled && base ? base : null,
    mcpScriptPath: mcpScriptPath(),
  }
}

function syncAgentEndpointFile(base: string): void {
  const userData = app.getPath('userData')
  const { enabled } = readAgentAccess(userData)
  if (enabled && base) {
    writeAgentEndpoint(
      {
        version: 1,
        url: base,
        token: AGENT_TOKEN,
        pid: process.pid,
        startedAt: new Date().toISOString(),
      },
      userData,
    )
  } else {
    removeAgentEndpoint(userData)
  }
}



/**
 * GitHub (plan §7.1): sign-in, tokens and authenticated calls stay in this process. Tokens are
 * encrypted with safeStorage (OS keychain-backed) and never go to SQLite, logs or plain files.
 * The server asks over IPC and gets answers, never a token.
 */
let github: MainGithubBroker | null = null
let bridgeMod: typeof GithubBridgeModule | null = null
function githubBridge(): typeof GithubBridgeModule {
  if (!bridgeMod) {
    // Loaded lazily from a sibling bundle so main.cjs avoids eagerly parsing zod/GitHub modules at launch.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    bridgeMod = require(path.join(__dirname, 'github-bridge.cjs')) as typeof GithubBridgeModule
  }
  return bridgeMod
}
function githubBroker(): MainGithubBroker {
  if (github) return github
  const { broker, writer } = githubBridge().createGithubBridge({
    userData: app.getPath('userData'),
    tempDir: app.getPath('temp'),
    env: process.env,
    safeStorage,
    e2e: process.env.GG_E2E === '1',
    fieldWrites: issueFieldWrites,
    appWindow: () => appWindow,
    inputRecently: input.recent,
    takeInput: input.take,
    icon: APP_ICON,
    devTools: !app.isPackaged,
  })
  github = broker
  githubWriter = writer
  return github
}
let githubWriter: GithubWriter | undefined
/** Whether GitHub Issue Field values are sent: main's own environment, read once (src/desktop/fieldWrites.ts). */
const issueFieldWrites = issueFieldWritesOn(process.env)
/** The GameGrid window: GitHub's confirmation windows belong to it, and only input in it counts. */
let appWindow: BrowserWindow | undefined
let splashWindow: BrowserWindow | undefined
const input = createInputRecency()

function serverDir(): string {
  // Packaged: resources/server (extraResources). Unpackaged dev run: .next/standalone.
  return app.isPackaged
    ? path.join(process.resourcesPath, 'server')
    : path.join(app.getAppPath(), '.next', 'standalone')
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, HOST, () => {
      const { port } = srv.address() as net.AddressInfo
      srv.close(() => resolve(port))
    })
  })
}

/** A per-install random secret for Payload, kept in userData, never in the repo or the app bundle. */
function payloadSecret(userData: string): string {
  const file = path.join(userData, 'payload-secret')
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim()
  const secret = crypto.randomBytes(32).toString('hex')
  fs.writeFileSync(file, secret, { mode: 0o600 })
  return secret
}

async function waitForHealth(base: string, timeoutMs = 90_000, pollMs = 50): Promise<Record<string, unknown>> {
  const end = Date.now() + timeoutMs
  let last: unknown
  while (Date.now() < end) {
    try {
      const res = await fetch(`${base}/health`)
      if (res.ok) return (await res.json()) as Record<string, unknown>
      last = `HTTP ${res.status}`
    } catch (e) {
      last = e
    }
    await new Promise((r) => setTimeout(r, pollMs))
  }
  throw new Error(`server did not become healthy: ${String(last)}`)
}

/** Races IPC listening notification from server.js against a 30 ms TCP connect probe. */
async function waitForServerListening(base: string, timeoutMs = 90_000): Promise<void> {
  const { hostname, port } = new URL(base)
  const portNum = Number(port)
  let stopped = false
  const probeTcp = () =>
    new Promise<boolean>((resolve) => {
      const sock = net.createConnection({ host: hostname, port: portNum })
      sock.once('connect', () => {
        sock.destroy()
        resolve(true)
      })
      sock.once('error', () => {
        sock.destroy()
        resolve(false)
      })
    })
  const tcpFallback = (async () => {
    const end = Date.now() + timeoutMs
    while (!stopped && Date.now() < end) {
      if (await probeTcp()) return
      await new Promise((r) => setTimeout(r, 30))
    }
    if (!stopped) throw new Error(`server did not start listening on ${base}`)
  })()
  try {
    await Promise.race([serverListeningIpc, tcpFallback])
  } finally {
    stopped = true
  }
}

async function startServer(): Promise<string> {
  // The server inherits this process's environment. A switch it must refuse is refused here, where
  // the user can be told: the server would only fail every request until the health wait ran out.
  singleWriterEnabled({ NODE_ENV: 'production', GG_SINGLE_WRITER: process.env.GG_SINGLE_WRITER })

  const userData = app.getPath('userData')
  const logDir = path.join(userData, 'logs')
  const portPromise = earlyPort ?? freePort()
  earlyPort = null
  fs.mkdirSync(logDir, { recursive: true })
  // server.log stays near 5 MB, with two older generations (server.log.1, .2): rotated now if it is already big, and
  // by the stream itself if it grows past the limit while the app runs.
  rotateIfLarge(path.join(logDir, 'server.log'))
  const log = createRotatingLog(path.join(logDir, 'server.log'))

  const port = await portPromise
  const dir = serverDir()
  const dbFile = path.join(userData, 'gamegrid.db').replace(/\\/g, '/')

  let resolveServerListening = () => undefined
  let resolvedListening = false
  serverListeningIpc = new Promise<void>((resolve) => {
    resolveServerListening = () => {
      if (resolvedListening) return
      resolvedListening = true
      resolve()
    }
  })

  const child = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', path.join(dir, 'server.js')], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
    env: buildServerEnv(process.env, {
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE || '8',
      NODE_PRESERVE_SYMLINKS: '1',
      NODE_PRESERVE_SYMLINKS_MAIN: '1',
      PORT: String(port),
      HOSTNAME: HOST,
      DATABASE_URL: `file:${dbFile}`,
      PAYLOAD_SECRET: payloadSecret(userData),
      // Thumbnails and other derived files live here, never inside a user's folders.
      GG_CACHE_DIR: path.join(userData, 'cache'),
      NODE_COMPILE_CACHE: path.join(userData, 'cache', 'v8-compile-cache'),
      // The indexer never watches the app's own data (DB, cache, logs), even inside a watched folder.
      GG_USER_DATA_DIR: userData,
      GG_MAIN_TOKEN: MAIN_TOKEN,
      GG_AGENT_TOKEN: AGENT_TOKEN,
      // Start indexing and analysis jobs in the server (src/runtime). Tests leave it unset.
      GG_AUTOSTART: '1',
      GG_WARMUP_HOME: smokeOut ? '0' : '1',
      // Worker-thread bundles (FBX scan) built by scripts/prepare-standalone.mjs.
      GG_WORKER_DIR: path.join(dir, 'workers'),
      // Main's decision, always set: whatever the shell held, the server follows main.
      [ISSUE_FIELD_WRITES_ENV]: issueFieldWrites ? '1' : '0',
      NEXT_TELEMETRY_DISABLED: '1',
    }),
  })
  server = {
    postMessage: (m: unknown) => {
      if (child.connected) child.send(m as never)
    },
    kill: () => child.kill(),
  }
  // end: false, because both feed one file: the first to finish must not close it under the other's last lines (or
  // under the exit line written below).
  child.stdout?.pipe(plainText()).pipe(log, { end: false })
  child.stderr?.pipe(plainText()).pipe(log, { end: false })
  // This server's calls that wait for the person, so it can give one up, plus startup readiness IPC.
  const waiting = new Map<number, AbortController>()
  child.on('message', (msg: unknown) => {
    if (isServerListeningMessage(msg)) {
      resolveServerListening()
      return
    }
    if (!isBrokerMessage(msg)) return
    const broker = githubBroker()
    void githubBridge()
      .handleBrokerMessage(broker, msg as BrokerMessage, githubWriter, waiting)
      .then((reply) => server?.postMessage(reply))
  })
  serverExited = new Promise((resolve) => child.once('exit', (code) => resolve(code ?? 1)))
  child.on('exit', (code) => {
    log.write(`[main] server exited with code ${code}\n`)
    server = null
    // Nothing it asked for that isn't being sent yet is sent.
    githubWriter?.abandonPending()
  })
  serverBase = `http://${HOST}:${port}`
  return serverBase
}

/**
 * The packaged Markdown worker (src/jobs/workers/markdown.worker.ts) loads from the folder the
 * server is given as GG_WORKER_DIR, and formats: issue bodies are only ever parsed there.
 */
async function checkMarkdownWorker(): Promise<{ ok: boolean; error?: string }> {
  const { Worker } = await import('node:worker_threads')
  const script = path.join(serverDir(), 'workers', 'markdown.worker.cjs')
  if (!fs.existsSync(script)) return { ok: false, error: 'markdown.worker.cjs is missing' }
  const worker = new Worker(script)
  try {
    return await new Promise((resolve) => {
      const t = setTimeout(() => resolve({ ok: false, error: 'no answer in 20 s' }), 20_000)
      worker.on('error', (e) => (clearTimeout(t), resolve({ ok: false, error: String(e) })))
      worker.on('message', (m: { ready?: boolean; id?: number; ok?: boolean; result?: unknown }) => {
        if (m.ready) return worker.postMessage({ id: 1, payload: { markdown: 'Some **bold** text' } })
        clearTimeout(t)
        resolve(m.ok && JSON.stringify(m.result).includes('"bold"') ? { ok: true } : { ok: false, error: JSON.stringify(m).slice(0, 300) })
      })
    })
  } finally {
    await worker.terminate()
  }
}

async function smoke(base: string): Promise<void> {
  const health = await healthOrExit(waitForHealth(base), serverExited)
  const markdownWorker = await checkMarkdownWorker()
  const name = `smoke-${Date.now()}`
  const created = await fetch(`${base}/api/projects`, {
    method: 'POST',
    // src/proxy.ts refuses /api writes without a matching Origin.
    headers: { 'Content-Type': 'application/json', origin: base },
    body: JSON.stringify({ name }),
  }).then((r) => r.json() as Promise<{ doc?: { id: number | string; name: string } }>)
  const id = created.doc?.id
  const read = id
    ? await fetch(`${base}/api/projects/${id}`).then((r) => r.json() as Promise<{ name?: string }>)
    : {}
  // Read again after the write: which writer saved it.
  const { writer } = (await fetch(`${base}/health`).then((r) => r.json())) as { writer?: { thread: boolean; transactions: number } }
  const homeRes = await fetch(`${base}/`)
  const page = await homeRes.text()
  const homeStatus = homeRes.status
  // A real Next page: 200, an HTML document, and Next's own static assets (wording-independent).
  const homeServed = homeStatus === 200 && page.startsWith('<!DOCTYPE html>') && page.includes('/_next/static/')
  const result = {
    ok: Boolean(id) && read.name === name && homeServed,
    health,
    writer,
    roundTrip: { wrote: name, read: read.name ?? null },
    homePageServed: homeServed,
    markdownWorker,
    homeStatus,
    homeHead: page.slice(0, 300),
    boundTo: base,
    versions: { electron: process.versions.electron, node: process.versions.node },
    packaged: app.isPackaged,
  }
  const quitWrites = await writeAndLeave(base, Number(process.env.GG_SMOKE_QUIT_WRITES ?? 0))
  fs.writeFileSync(smokeOut!, JSON.stringify({ ...result, quitWrites }, null, 2))
}

/**
 * Smoke only: sends many writes at once and returns at the first answer, so that the app then quits
 * with most of them waiting for the writer. Says how many had been answered by then.
 */
async function writeAndLeave(base: string, count: number): Promise<{ sent: number; answeredAtQuit: number } | undefined> {
  if (!count) return undefined
  let answered = 0
  const sends = Array.from({ length: count }, (_, i) =>
    fetch(`${base}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin: base },
      // Large enough that the writes cannot all be done at once.
      body: JSON.stringify({ name: `quit-write-${i}`, description: 'x'.repeat(200_000) }),
    }).then(
      (r) => void (r.ok && answered++),
      () => undefined,
    ),
  )
  await Promise.race(sends)
  return { sent: count, answeredAtQuit: answered }
}

/**
 * Background 3D posters (backlog B5). One hidden window renders one model at a time on
 * /posters/<id>; that page uploads the WebP to the server and sets document.title to
 * "poster:done" or "poster:failed:<reason>". The server decides what is pending and returns
 * paused: true while the user is busy, so this loop never competes with the user.
 */
function startPosterLoop(base: string): void {
  const STARTUP_DELAY_MS = 4_000
  const IDLE_MS = 10_000
  const BETWEEN_POSTERS_MS = 350
  const PAUSED_BACKOFF_MS = 1_500
  const PER_POSTER_MS = 60_000
  const IDLE_WINDOW_CLOSE_TICKS = 3
  let win: BrowserWindow | null = null
  let idleTicks = 0
  let stopped = false
  app.on('before-quit', () => {
    stopped = true
    // This runs twice when the main window holds a quit to save: the second time the window is gone.
    if (win && !win.isDestroyed()) win.destroy()
  })

  const ensureWindow = () => {
    if (win && !win.isDestroyed()) return win
    win = new BrowserWindow({
      show: false,
      width: 512,
      height: 512,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, devTools: !app.isPackaged },
    })
    win.webContents.on('will-navigate', (e, url) => {
      if (!isAppOrigin(url, base)) e.preventDefault()
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    return win
  }

  const renderOne = (id: string | number): Promise<string> =>
    new Promise((resolve) => {
      const w = ensureWindow()
      let settled = false
      const done = (result: string) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        // Remove both listeners every time, so the long-lived poster window never accumulates them.
        // Quitting may have destroyed the window already.
        if (!w.isDestroyed()) {
          w.webContents.removeListener('page-title-updated', onTitle)
          w.webContents.removeListener('render-process-gone', onGone)
        }
        resolve(result)
      }
      const onTitle = (_e: unknown, title: string) => {
        if (title.startsWith('poster:')) done(title)
      }
      const onGone = () => done('poster:failed:renderer-gone')
      const timer = setTimeout(() => done('poster:failed:timeout'), PER_POSTER_MS)
      w.webContents.on('page-title-updated', onTitle)
      w.webContents.on('render-process-gone', onGone)
      void w.loadURL(`${base}/posters/${encodeURIComponent(String(id))}`).catch(() => done('poster:failed:load'))
    })

  const tick = async () => {
    if (stopped) return
    let wait = IDLE_MS
    try {
      const res = await fetch(`${base}/runtime/posters/pending?limit=1`)
      if (res.ok) {
        const body = (await res.json()) as { items?: { fileRecordId: string | number }[]; paused?: boolean; more?: boolean }
        if (body.paused) {
          wait = PAUSED_BACKOFF_MS
        } else if (!stopped && body.items && body.items.length > 0) {
          idleTicks = 0
          const id = body.items[0].fileRecordId
          const outcome = await renderOne(id)
          // A render cut short by quitting says nothing about the file.
          if (!stopped && outcome.startsWith('poster:failed')) {
            // Tell the server, so a file that cannot be rendered is not offered again forever.
            // The route is same-origin only; this process sets the server's own origin explicitly.
            await fetch(`${base}/runtime/posters/failed`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', origin: base },
              body: JSON.stringify({ fileRecordId: id, reason: outcome.slice(0, 200) }),
            }).catch(() => undefined)
          }
          wait = BETWEEN_POSTERS_MS
        } else if (!stopped && body.more) {
          idleTicks = 0
          wait = BETWEEN_POSTERS_MS
        } else {
          idleTicks++
          if (idleTicks >= IDLE_WINDOW_CLOSE_TICKS && win && !win.isDestroyed()) {
            win.destroy()
            win = null
          }
          wait = IDLE_MS
        }
      }
    } catch {
      wait = IDLE_MS // server not ready or route missing: try again later
    }
    if (!stopped) setTimeout(() => void tick(), wait)
  }
  setTimeout(() => void tick(), STARTUP_DELAY_MS)
}

/** Test env hooks are active in dev runs, or in packaged automated runs that isolate GG_USER_DATA. */
function testHooksAllowed(): boolean {
  return !app.isPackaged || Boolean(process.env.GG_USER_DATA)
}

/**
 * Folders whose script-capable scene files (.blend, .ma, .mb, .max) the person has already agreed to open. The answer
 * is kept in userData so that it is asked once per folder, not on every launch. Bounded; never holds file names.
 */
const SCRIPT_ACK_MAX = 200
const scriptAckFile = () => path.join(app.getPath('userData'), 'script-file-ack.json')
let scriptAck: string[] | null = null
function loadScriptAck(): string[] {
  if (scriptAck) return scriptAck
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(scriptAckFile(), 'utf8'))
    scriptAck = Array.isArray(raw) ? raw.filter((s): s is string => typeof s === 'string').slice(-SCRIPT_ACK_MAX) : []
  } catch {
    scriptAck = []
  }
  return scriptAck
}

/** True when the file may be opened: the folder was agreed to before, or the person agrees now. */
async function confirmScriptCapableOpen(win: BrowserWindow, filePath: string): Promise<boolean> {
  // Automated runs have no one to answer a box.
  if (testHooksAllowed() && (process.env.GG_TEST_SHELL === 'record' || process.env.GG_USER_DATA)) return true
  const folder = path.dirname(filePath)
  const key = process.platform === 'linux' ? folder : folder.toLowerCase()
  const known = loadScriptAck()
  if (known.includes(key)) return true
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Open scene file',
    message: `Open ${path.basename(filePath)}?`,
    detail: 'This kind of scene file can contain scripts. The app that opens it may run them. Open it only if you trust where it came from.\n\nYou are asked once for each folder.',
    buttons: ['Cancel', 'Open file'],
    defaultId: 0,
    cancelId: 0,
  })
  if (r.response !== 1) return false
  known.push(key)
  if (known.length > SCRIPT_ACK_MAX) known.splice(0, known.length - SCRIPT_ACK_MAX)
  try {
    fs.writeFileSync(scriptAckFile(), JSON.stringify(known))
  } catch {
    // asked again next launch
  }
  return true
}

/** Opens an external link after validating scheme, auto-allowing github.com, or prompting the user. */
async function openExternalGuarded(win: BrowserWindow, rawUrl: string): Promise<void> {
  const decision = classifyExternalUrl(rawUrl)
  if (decision.action === 'deny') return
  if (decision.action === 'allow') {
    await shell.openExternal(decision.url).catch(() => undefined)
    return
  }
  const r = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'Open external link',
    message: `Open ${decision.host} in your browser?`,
    detail: decision.url,
    buttons: ['Cancel', 'Open link'],
    defaultId: 0,
    cancelId: 0,
  })
  if (r.response === 1) await shell.openExternal(decision.url).catch(() => undefined)
}

/**
 * Test runs only (GG_TEST_DISPLAY = "secondary" or a display index): the work area of the display the window
 * should open on, without taking focus, so a test run does not interrupt the person at the primary display.
 * Null (the normal window) when unset, with one display, or when there is no such display. This has to happen
 * here: the window is shown and focused before test code can reach it.
 */
function testDisplayArea(): Rectangle | null {
  if (!testHooksAllowed()) return null
  const want = process.env.GG_TEST_DISPLAY
  if (!want) return null
  const all = screen.getAllDisplays()
  if (all.length < 2) return null
  const primary = screen.getPrimaryDisplay().id
  const found = want === 'secondary' ? all.find((d) => d.id !== primary) : /^\d+$/.test(want) ? all[Number(want)] : undefined
  return found?.workArea ?? null
}

/**
 * Test runs only (GG_TEST_HEADLESS = "1"): keep the splash and main window completely hidden
 * (off the taskbar, never shown or focused) so automated runs never interrupt the user's PC.
 */
function testHeadless(): boolean {
  return testHooksAllowed() && process.env.GG_TEST_HEADLESS === '1'
}

// The brand icon (not MIT, see assets/brand/LICENSE). dist-electron/ sits beside assets/, packaged or not.
const APP_ICON = path.join(__dirname, '..', 'assets', 'brand', 'icon.ico')

/** The zoom and full screen keys the default menu used to provide (see windowKeys.ts). */
function addWindowKeys(win: BrowserWindow): void {
  win.webContents.on('before-input-event', (event, input) => {
    const action = windowKeyAction(input)
    if (!action) return
    event.preventDefault()
    if (action === 'full-screen') win.setFullScreen(!win.isFullScreen())
    else {
      const level = action === 'zoom-reset' ? 0 : win.webContents.getZoomLevel() + (action === 'zoom-in' ? ZOOM_STEP : -ZOOM_STEP)
      win.webContents.setZoomLevel(level)
    }
  })
}

/**
 * Packaged builds have no menu, so no Ctrl+W, reload or DevTools shortcut; dev builds keep Electron's
 * default one. macOS needs a menu for Quit and the editing keys, so it gets those two only.
 */
function setPackagedMenu(): void {
  if (!app.isPackaged) return
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null)
}

/** The longest the window waits for the page to finish saving preferences before it closes anyway. */
const SAVE_ON_CLOSE_MS = 5000

/**
 * Holds the window open until the page has saved what is still waiting (window.ggFlushPrefs, PrefsProvider).
 * Preferences are sent one at a time, so a change made just before quitting could still be queued.
 * Holding a window also holds a quit. Once it has closed, createWindow's "closed" handler quits.
 */
function saveBeforeClose(win: BrowserWindow, base: string): void {
  let saving = false
  let saved = false
  win.on('close', (e) => {
    if (saved || !isAppOrigin(win.webContents.getURL(), base)) return
    e.preventDefault()
    if (saving) return
    saving = true
    const timeout = new Promise((resolve) => setTimeout(resolve, SAVE_ON_CLOSE_MS))
    void Promise.race([win.webContents.executeJavaScript('window.ggFlushPrefs?.()'), timeout])
      .catch(() => undefined)
      .finally(() => {
        saved = true
        if (!win.isDestroyed()) win.close()
      })
  })
}

const SPLASH_WIDTH = 480
const SPLASH_HEIGHT = 300
const SPLASH_HANDOFF_TIMEOUT_MS = 5_000
const SPLASH_SHOW_DELAY_MS = 700
let splashShowTimer: NodeJS.Timeout | undefined
let appWindowRevealed = false

function cancelSplashShow(): void {
  if (splashShowTimer) {
    clearTimeout(splashShowTimer)
    splashShowTimer = undefined
  }
}

function splashBg(): string {
  return nativeTheme.shouldUseDarkColors ? '#171B25' : '#ffffff'
}

const splashAppearanceFile = () => path.join(app.getPath('userData'), 'splash-appearance.json')

function loadSplashAppearance(): Appearance {
  try {
    return parseAppearance(JSON.parse(fs.readFileSync(splashAppearanceFile(), 'utf8')))
  } catch {
    return DEFAULT_APPEARANCE
  }
}

function saveSplashAppearance(raw: unknown): void {
  try {
    const file = splashAppearanceFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(parseAppearance(raw)))
    fs.renameSync(tmp, file)
  } catch {
    // non-fatal: splash just uses Classic on the next launch
  }
}

function createSplashWindow(): BrowserWindow {
  const testArea = testDisplayArea()
  const appearance = loadSplashAppearance()
  const initJs = appearanceInitScript(appearance)
  const win = new BrowserWindow({
    width: SPLASH_WIDTH,
    height: SPLASH_HEIGHT,
    ...(testArea
      ? {
          x: Math.round(testArea.x + (testArea.width - SPLASH_WIDTH) / 2),
          y: Math.round(testArea.y + (testArea.height - SPLASH_HEIGHT) / 2),
        }
      : { center: true }),
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    show: false,
    backgroundColor: skinBackgroundColor(appearance, nativeTheme.shouldUseDarkColors),
    title: 'GameGrid',
    icon: APP_ICON,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false,
    },
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  let readyToShow = false
  let styled = initJs === null
  const maybeShow = () => {
    if (!readyToShow || !styled || win.isDestroyed() || appWindowRevealed) return
    if (testArea) win.showInactive()
    else win.show()
  }
  if (initJs) {
    win.webContents.once('dom-ready', () => {
      void win.webContents
        .executeJavaScript(initJs)
        .catch(() => undefined)
        .finally(() => {
          styled = true
          maybeShow()
        })
    })
  }
  win.once('ready-to-show', () => {
    readyToShow = true
    maybeShow()
  })
  void win.loadFile(path.join(__dirname, 'splash', 'splash.html'))
  return win
}

function setSplashStatus(win: BrowserWindow | undefined, text: string): void {
  if (!win || win.isDestroyed()) return
  const js = `(() => { const el = document.getElementById('status'); if (el) el.textContent = ${JSON.stringify(text)}; })()`
  void win.webContents.executeJavaScript(js).catch(() => undefined)
}

/**
 * Remembering the window's size and place (userData/window-bounds.json) and recovery prompts are for real use only:
 * automated runs isolate GG_USER_DATA and resize the window themselves, and no one is there to answer a box.
 */
const realUseOnly = (): boolean => !process.env.GG_USER_DATA || process.env.GG_REAL_USE === '1'
const boundsFile = () => path.join(app.getPath('userData'), 'window-bounds.json')

/** Where the window opens: the saved size and place, kept on a display that still exists; else the default, centred. */
function loadWindowPlacement(): WindowPlacement {
  if (!realUseOnly()) return placeWindow(null, [])
  let saved = null
  try {
    saved = parseSavedBounds(JSON.parse(fs.readFileSync(boundsFile(), 'utf8')))
  } catch {
    // none yet, or unreadable: the default
  }
  return placeWindow(saved, screen.getAllDisplays().map((d) => d.workArea))
}

const BOUNDS_SAVE_DELAY_MS = 500

/** Saves the window's restored size and place, and whether it is maximized: after moves and resizes settle, and on close. */
function rememberWindowBounds(win: BrowserWindow): void {
  if (!realUseOnly()) return
  let timer: NodeJS.Timeout | undefined
  const save = () => {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (win.isDestroyed()) return
    try {
      // The restored bounds, so that a maximized or minimized window does not save its full-screen size.
      const b = win.getNormalBounds()
      const tmp = `${boundsFile()}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() }))
      fs.renameSync(tmp, boundsFile())
    } catch {
      // the window just opens at the default next time
    }
  }
  const later = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(save, BOUNDS_SAVE_DELAY_MS)
  }
  win.on('resize', later)
  win.on('move', later)
  win.on('maximize', later)
  win.on('unmaximize', later)
  win.on('close', save)
  win.on('closed', () => timer && clearTimeout(timer))
}

/**
 * The page's process or the window can fail while the server is fine: offer to reload it (or, if it keeps failing,
 * to restart GameGrid). A hang gets a few seconds to clear by itself first.
 */
const HANG_GRACE_MS = 10_000
const CRASH_WINDOW_MS = 120_000
function watchWindowHealth(win: BrowserWindow): void {
  let crashes: number[] = []
  let asking = false
  win.webContents.on('render-process-gone', (_e, details) => {
    noteInServerLog(`[main] window process gone: ${details.reason} (exit code ${details.exitCode})`)
    if (details.reason === 'clean-exit' || details.reason === 'killed' || quittingNow() || !realUseOnly() || win.isDestroyed() || asking) return
    const now = Date.now()
    crashes = [...crashes.filter((t) => now - t < CRASH_WINDOW_MS), now]
    const repeated = crashes.length >= 3
    asking = true
    void dialog
      .showMessageBox(win, {
        type: 'error',
        title: 'GameGrid window stopped',
        message: 'The GameGrid window stopped working.',
        detail: repeated ? 'It has stopped several times in a row. Restart GameGrid to start fresh.' : 'Your files and data are safe. Reload to carry on.',
        buttons: repeated ? ['Restart GameGrid', 'Quit'] : ['Reload', 'Restart GameGrid', 'Quit'],
        defaultId: 0,
        cancelId: repeated ? 1 : 2,
      })
      .then((r) => {
        const choice = repeated ? ['restart', 'quit'][r.response] : ['reload', 'restart', 'quit'][r.response]
        if (choice === 'reload' && !win.isDestroyed()) win.webContents.reload()
        else if (choice === 'restart') restartApp()
        else app.quit()
      })
      .finally(() => {
        asking = false
      })
  })
  let hangTimer: NodeJS.Timeout | undefined
  let hangBox: AbortController | undefined
  win.on('unresponsive', () => {
    noteInServerLog('[main] window is not responding')
    if (!realUseOnly() || hangTimer) return
    hangTimer = setTimeout(() => {
      hangTimer = undefined
      if (win.isDestroyed() || quittingNow() || asking) return
      asking = true
      hangBox = new AbortController()
      void dialog
        .showMessageBox(win, {
          type: 'warning',
          title: 'GameGrid is not responding',
          message: 'The GameGrid window is not responding.',
          detail: 'Wait to see if it recovers, or reload it. Unsaved changes in the window may be lost if you reload.',
          buttons: ['Wait', 'Reload', 'Quit'],
          defaultId: 0,
          cancelId: 0,
          signal: hangBox.signal,
        })
        .then((r) => {
          if (r.response === 1 && !win.isDestroyed()) win.webContents.reload()
          else if (r.response === 2) app.quit()
        })
        .catch(() => undefined)
        .finally(() => {
          asking = false
          hangBox = undefined
        })
    }, HANG_GRACE_MS)
  })
  win.on('responsive', () => {
    if (hangTimer) clearTimeout(hangTimer)
    hangTimer = undefined
    // It recovered while the box was up: the box is not needed.
    hangBox?.abort()
  })
  win.on('closed', () => {
    if (hangTimer) clearTimeout(hangTimer)
    hangBox?.abort()
  })
}

/** True once the app is quitting: set by the quit handlers below, so recovery prompts never get in the way of a quit. */
let quitFlag = false
const quittingNow = (): boolean => quitFlag

/** Starts a fresh GameGrid and leaves this one. Only used after the server is gone or the window keeps failing. */
function restartApp(): void {
  quitFlag = true
  // The second instance must not be refused by the first one's lock: exit right after relaunch is scheduled.
  app.relaunch()
  void (async () => {
    const running = server
    if (running) await stopServer(running, serverExited).catch(() => undefined)
    app.exit(0)
  })()
}

/**
 * The server ended while the app was open and nobody asked it to (quitting is handled by will-quit and shutdown.ts, and
 * never gets here): the pages can no longer load anything. Say so and offer a restart, which starts a new server.
 */
let recoveringServer = false
async function recoverFromServerExit(code: number): Promise<void> {
  if (recoveringServer || quittingNow()) return
  recoveringServer = true
  noteInServerLog(`[main] server stopped while the app was open (exit code ${code})`)
  if (!realUseOnly()) return
  const win = appWindow && !appWindow.isDestroyed() ? appWindow : undefined
  const options: Electron.MessageBoxOptions = {
    type: 'error',
    title: 'GameGrid stopped',
    message: 'GameGrid\u2019s local server stopped unexpectedly.',
    detail: `Your files and data are safe on your computer. Restart GameGrid to carry on. The log has the reason: ${serverLogFile()}`,
    buttons: ['Restart GameGrid', 'Quit'],
    defaultId: 0,
    cancelId: 1,
  }
  const r = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
  if (quittingNow()) return
  if (r.response === 0) restartApp()
  else {
    quitFlag = true
    app.exit(0)
  }
}

function prepareWindow(base: string): { win: BrowserWindow; reveal: () => void } {
  const headless = testHeadless()
  const testArea = headless ? null : testDisplayArea()
  const placement = testArea ? placeWindow(null, []) : loadWindowPlacement()
  const win = new BrowserWindow({
    width: placement.width,
    height: placement.height,
    ...(testArea ? { x: testArea.x, y: testArea.y } : placement.x !== undefined && placement.y !== undefined ? { x: placement.x, y: placement.y } : {}),
    show: false,
    skipTaskbar: headless,
    backgroundColor: splashBg(),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: 'GameGrid',
    icon: APP_ICON,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.cjs'),
      devTools: !app.isPackaged,
    },
  })
  if (app.isPackaged) addWindowKeys(win)
  rememberWindowBounds(win)
  watchWindowHealth(win)
  appWindow = win
  win.webContents.on('input-event', (_event, e) => input.saw(e.type))
  // A Send click's arm does not outlive the page it was made on, or the window.
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) githubWriter?.disarm()
  })
  // Closing this window quits. "window-all-closed" alone never fires while the hidden poster window is open.
  win.on('closed', () => {
    githubWriter?.disarm()
    app.quit()
  })
  // Keep the window on the local server; open anything else in the user's browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAppOrigin(url, base)) {
      e.preventDefault()
      void openExternalGuarded(win, url)
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalGuarded(win, url)
    return { action: 'deny' }
  })
  saveBeforeClose(win, base)
  let revealed = false
  const reveal = () => {
    if (revealed || win.isDestroyed()) return
    revealed = true
    appWindowRevealed = true
    cancelSplashShow()
    if (!headless) {
      if (testArea) win.showInactive()
      else {
        // maximize() shows the window too, so it waits for the reveal: a blank maximized window must not appear early.
        if (placement.maximized) win.maximize()
        win.show()
      }
      // Re-enable background throttling after first paint and initial hydration settle so an unfocused window never delays FCP.
      setTimeout(() => {
        if (!win.isDestroyed()) win.webContents.setBackgroundThrottling(true)
      }, 1000).unref()
    }
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close()
    }
    splashWindow = undefined
  }
  win.once('ready-to-show', reveal)
  win.webContents.once('dom-ready', reveal)
  return { win, reveal }
}

function loadAppWindow(prepared: { win: BrowserWindow; reveal: () => void }, base: string, route: '/' | '/setup' = '/'): void {
  setTimeout(prepared.reveal, SPLASH_HANDOFF_TIMEOUT_MS)
  void prepared.win.loadURL(route === '/' ? base : `${base}${route}`)
}

if (!app.requestSingleInstanceLock()) {
  // Two instances on one SQLite file risk lock errors; the first instance keeps the DB.
  app.quit()
} else {
  // Decide whether to open the Setup Wizard BEFORE spawning the server so fresh workspaces are detected
  // before SQLite creates `gamegrid.db`.
  const initialRoute = resolveInitialRoute({
    userData: app.getPath('userData'),
    argv: process.argv,
    env: process.env,
  })
  // Start reserving the local server port and launching server.js immediately while Electron finishes ready initialization.
  earlyPort = freePort()
  const earlyServerPromise = startServer()
  earlyServerPromise.catch(() => undefined)
  app.on('window-all-closed', () => app.quit())

  const isAppMainFrame = (event: Electron.IpcMainInvokeEvent): BrowserWindow | null => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win && win === appWindow && event.senderFrame === event.sender.mainFrame && isAppOrigin(event.senderFrame?.url ?? '', serverBase) ? win : null
  }

  // Native folder picker for "Add folder" (window.gamegrid.pickFolder in electron/preload.ts).
  // Only the GameGrid window may ask, and only for a folder; the user's own choice is returned.
  // Open with the OS default app / show in folder. The page passes a file id only; this process
  // fetches the real path with its per-launch token, so no page ever sees or chooses a path.
  const shellAction = async (event: Electron.IpcMainInvokeEvent, fileId: unknown, purpose: 'open' | 'reveal') => {
    const senderWindow = isAppMainFrame(event)
    if (!senderWindow) return { ok: false, reason: 'not-allowed' }
    if (typeof fileId !== 'string' && typeof fileId !== 'number') return { ok: false, reason: 'bad-id' }
    let p: string
    try {
      const res = await fetch(`${serverBase}/files/${encodeURIComponent(String(fileId))}/os-path?purpose=${purpose}`, {
        headers: { 'x-gg-main-token': MAIN_TOKEN },
      })
      if (res.status === 403) return { ok: false, reason: 'code-file' }
      if (!res.ok) return { ok: false, reason: 'not-found' }
      p = String(((await res.json()) as { path?: unknown }).path ?? '')
    } catch {
      return { ok: false, reason: 'server' }
    }
    if (!p || !path.isAbsolute(p)) return { ok: false, reason: 'not-found' }
    if (purpose === 'open' && !isOpenable(p)) return { ok: false, reason: 'not-openable' }
    if (testHooksAllowed() && process.env.GG_TEST_SHELL === 'record') {
      // Test builds: record instead of touching the OS.
      const log = path.join(app.getPath('userData'), 'shell-calls.json')
      const calls = fs.existsSync(log) ? (JSON.parse(fs.readFileSync(log, 'utf8')) as unknown[]) : []
      calls.push({ purpose, path: p })
      fs.writeFileSync(log, JSON.stringify(calls, null, 2))
      return { ok: true }
    }
    if (purpose === 'reveal') {
      shell.showItemInFolder(p)
      return { ok: true }
    }
    // Scene files of some modelling tools can carry scripts that their own app may run: ask once per folder.
    if (isScriptCapable(p) && !(await confirmScriptCapableOpen(senderWindow, p))) return { ok: false, reason: 'cancelled' }
    const err = await shell.openPath(p)
    return err ? { ok: false, reason: 'no-app' } : { ok: true }
  }
  ipcMain.handle('gamegrid:open-file', (e, id) => shellAction(e, id, 'open'))
  ipcMain.handle('gamegrid:reveal-file', (e, id) => shellAction(e, id, 'reveal'))

  ipcMain.handle('gamegrid:tools-list', (event) => {
    if (!isAppMainFrame(event)) return []
    return readTools(app.getPath('userData'))
  })

  ipcMain.handle('gamegrid:tools-save', (event, tools: unknown) => {
    if (!isAppMainFrame(event)) return { ok: false, reason: 'not-allowed', tools: [] }
    const saved = writeTools(app.getPath('userData'), tools)
    return { ok: true, tools: saved }
  })

  ipcMain.handle('gamegrid:tools-detect', (event) => {
    if (!isAppMainFrame(event)) return []
    return detectInstalledTools()
  })

  ipcMain.handle('gamegrid:pick-executable', async (event) => {
    const win = isAppMainFrame(event)
    if (!win) return null
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      title: 'Select application executable',
      filters: process.platform === 'win32' ? [{ name: 'Applications', extensions: ['exe'] }] : undefined,
    })
    return r.canceled || r.filePaths.length === 0 ? null : { path: r.filePaths[0] }
  })

  ipcMain.handle('gamegrid:open-file-with-tool', async (event, fileId: unknown, toolId: unknown) => {
    const senderWindow = isAppMainFrame(event)
    if (!senderWindow) return { ok: false, reason: 'not-allowed' }
    if ((typeof fileId !== 'string' && typeof fileId !== 'number') || typeof toolId !== 'string' || !toolId.trim()) {
      return { ok: false, reason: 'bad-id' }
    }
    const tool = readTools(app.getPath('userData')).find((t) => t.id === toolId && t.enabled)
    if (!tool) return { ok: false, reason: 'tool-not-found' }

    let p: string
    try {
      const res = await fetch(`${serverBase}/files/${encodeURIComponent(String(fileId))}/os-path?purpose=open`, {
        headers: { 'x-gg-main-token': MAIN_TOKEN },
      })
      if (res.status === 403) return { ok: false, reason: 'code-file' }
      if (!res.ok) return { ok: false, reason: 'not-found' }
      p = String(((await res.json()) as { path?: unknown }).path ?? '')
    } catch {
      return { ok: false, reason: 'server' }
    }
    if (!p || !path.isAbsolute(p)) return { ok: false, reason: 'not-found' }
    if (!isOpenable(p)) return { ok: false, reason: 'not-openable' }

    if (testHooksAllowed() && process.env.GG_TEST_SHELL === 'record') {
      const log = path.join(app.getPath('userData'), 'shell-calls.json')
      const calls = fs.existsSync(log) ? (JSON.parse(fs.readFileSync(log, 'utf8')) as unknown[]) : []
      calls.push({ purpose: 'tool', toolId: tool.id, execPath: tool.execPath, path: p })
      fs.writeFileSync(log, JSON.stringify(calls, null, 2))
      return { ok: true }
    }

    if (!fs.existsSync(tool.execPath)) return { ok: false, reason: 'tool-missing' }
    if (isScriptCapable(p) && !(await confirmScriptCapableOpen(senderWindow, p))) return { ok: false, reason: 'cancelled' }

    try {
      const child = spawn(tool.execPath, buildLaunchArgs(tool.argsTemplate, p), {
        shell: false,
        detached: true,
        stdio: 'ignore',
      })
      child.unref()
      return { ok: true }
    } catch {
      return { ok: false, reason: 'launch-failed' }
    }
  })

  // Settings > Diagnostics "Open log folder". Opens only GameGrid's own userData/logs folder; the
  // page passes nothing. The sender must be a page of our own server (exact origin, not a prefix).
  ipcMain.handle('gamegrid:open-log-folder', async (event) => {
    if (!isAppMainFrame(event)) return { ok: false, reason: 'not-allowed' }
    const dir = path.join(app.getPath('userData'), 'logs')
    fs.mkdirSync(dir, { recursive: true })
    if (testHooksAllowed() && process.env.GG_TEST_SHELL === 'record') {
      const log = path.join(app.getPath('userData'), 'shell-calls.json')
      const calls = fs.existsSync(log) ? (JSON.parse(fs.readFileSync(log, 'utf8')) as unknown[]) : []
      calls.push({ purpose: 'logs', path: dir })
      fs.writeFileSync(log, JSON.stringify(calls, null, 2))
      return { ok: true }
    }
    const err = await shell.openPath(dir)
    return err ? { ok: false, reason: 'no-app' } : { ok: true }
  })

  ipcMain.handle('gamegrid:remember-appearance', (event, raw) => {
    if (!isAppMainFrame(event)) return
    saveSplashAppearance(raw)
  })

  ipcMain.handle('gamegrid:agent-status', (event) => {
    if (!isAppMainFrame(event)) return { enabled: false, allowWrites: false, url: null, mcpScriptPath: '' }
    return agentStatusPayload(serverBase)
  })

  ipcMain.handle('gamegrid:agent-set-enabled', (event, enabled: unknown, opts?: { allowWrites?: unknown }) => {
    if (!isAppMainFrame(event)) return { enabled: false, allowWrites: false, url: null, mcpScriptPath: '' }
    const allowWrites = opts && typeof opts === 'object' && 'allowWrites' in opts ? opts.allowWrites === true : undefined
    writeAgentAccess(enabled === true, app.getPath('userData'), allowWrites !== undefined ? { allowWrites } : undefined)
    syncAgentEndpointFile(serverBase)
    return agentStatusPayload(serverBase)
  })

  // The Send / Create click arms the next GitHub write before its own save and the server's reads, which can outlast
  // the 2 s a click counts for. Only the app's own page, in its main frame, and only for real input (src/desktop/githubWrites.ts arm()).
  ipcMain.handle('gamegrid:arm-github-send', (event) => {
    const from = { isAppWindow: BrowserWindow.fromWebContents(event.sender) === appWindow && appWindow !== undefined, isMainFrame: event.senderFrame === event.sender.mainFrame, url: event.senderFrame?.url ?? '' }
    if (!mayArmSend(from, serverBase)) return { ok: false, reason: 'no-input' }
    return githubWriter?.arm() ?? { ok: true }
  })

  // The GitHub App's client id decides where sign-ins go, so a page can only ask: this process
  // shows the id and the user decides, in a dialog the page can't reach.
  ipcMain.handle('gamegrid:github-set-client-id', async (event, id: unknown) => {
    const win = isAppMainFrame(event)
    if (!win) {
      return { ok: false, reason: 'not-allowed' }
    }
    try {
      const outcome = await githubBroker().changeClientId(id, async (next) => {
        const r = await dialog.showMessageBox(win, {
          type: 'warning',
          title: 'Change GitHub App',
          message: 'Sign-ins will go to this GitHub App',
          detail: `Client id: ${next}\n\nContinue only if you set up this App, or you trust whoever did. Changing it signs you out of GitHub.`,
          buttons: ['Cancel', 'Use this App'],
          defaultId: 0,
          cancelId: 0,
        })
        return r.response === 1
      })
      // 'busy' means a change is already in progress.
      return outcome === 'saved' ? { ok: true } : { ok: false, reason: outcome }
    } catch {
      return { ok: false, reason: 'failed' }
    }
  })

  ipcMain.handle('gamegrid:pick-folder', async (event) => {
    const win = isAppMainFrame(event)
    if (!win) return null
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Add a folder to GameGrid' })
    return r.canceled || r.filePaths.length === 0 ? null : { path: r.filePaths[0] }
  })
  // will-quit, not before-quit: by now the windows are closed, so the page has sent what it had to.
  // The quit is held while the server finishes its writes and a GitHub token write is retried.
  let readyToQuit = false
  let quitting = false
  let quitRequested = false
  app.on('before-quit', () => {
    quitRequested = true
    quitFlag = true
    removeAgentEndpoint(app.getPath('userData'))
  })
  app.on('will-quit', (event) => {
    removeAgentEndpoint(app.getPath('userData'))
    if (readyToQuit) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    // A GitHub write being sent gets its answer logged; anything not yet sending is dropped.
    const written = Promise.resolve(githubWriter?.drain())
    const running = server
    const stopped = running
      ? stopServer(running, serverExited).then((r) => noteInServerLog(`[main] quit: server ${r.how === 'killed' ? 'killed after the time limit' : `exited with code ${r.code}`}`))
      : Promise.resolve()
    const flushed = Promise.race([Promise.resolve(github?.flush()), new Promise((r) => setTimeout(r, SERVER_STOP_MS))])
    void Promise.allSettled([written, stopped, flushed]).then(() => {
      readyToQuit = true
      app.exit(0)
    })
  })

  // Before "ready": Electron then never builds its default menu.
  setPackagedMenu()

  void app.whenReady().then(async () => {
    let splashClosedByUser = false
    if (!smokeOut && !testHeadless()) {
      splashShowTimer = setTimeout(() => {
        splashShowTimer = undefined
        if (appWindowRevealed || splashClosedByUser || quitRequested) return
        splashWindow = createSplashWindow()
        splashWindow.on('closed', () => {
          if (!appWindowRevealed) splashClosedByUser = true
          splashWindow = undefined
        })
      }, SPLASH_SHOW_DELAY_MS)
    }
    try {
      const base = await earlyServerPromise
      if (smokeOut) {
        await smoke(base)
        app.quit()
        return
      }
      if (splashClosedByUser) return
      const prepared = prepareWindow(base)
      setSplashStatus(splashWindow, 'Starting local server\u2026')
      await healthOrExit(waitForServerListening(base), serverExited)
      syncAgentEndpointFile(base)
      if (splashClosedByUser) {
        if (!prepared.win.isDestroyed()) prepared.win.destroy()
        return
      }
      setSplashStatus(splashWindow, 'Loading workspace\u2026')
      loadAppWindow(prepared, base, initialRoute)
      void serverExited.then((code) => {
        if (smokeOut || quitRequested || quitting) return
        if (appWindowRevealed) {
          void recoverFromServerExit(code)
          return
        }
        cancelSplashShow()
        if (appWindow && !appWindow.isDestroyed()) {
          appWindow.destroy()
          appWindow = undefined
        }
        if (splashWindow && !splashWindow.isDestroyed()) {
          splashWindow.destroy()
          splashWindow = undefined
        }
        const err = new ServerStoppedError(code)
        const box = startupFailure(err, serverLogFile())
        console.error(err)
        dialog.showErrorBox(box.title, box.message)
        setTimeout(() => app.exit(1), 1000)
      })
      startPosterLoop(base)
    } catch (err) {
      cancelSplashShow()
      if (appWindow && !appWindow.isDestroyed()) {
        appWindow.destroy()
        appWindow = undefined
      }
      if (splashWindow && !splashWindow.isDestroyed()) {
        splashWindow.destroy()
        splashWindow = undefined
      }
      const box = startupFailure(err, serverLogFile())
      // Smoke mode has no one to click a box away, so it records what the box would say.
      if (smokeOut) fs.writeFileSync(smokeOut, JSON.stringify({ ok: false, error: String(err), startupBox: box }, null, 2))
      console.error(err)
      // Without this the app would just vanish.
      if (!smokeOut) dialog.showErrorBox(box.title, box.message)
      // The server's last lines say why it stopped; give them time to reach server.log.
      if (err instanceof ServerStoppedError) await new Promise((r) => setTimeout(r, 1000))
      app.exit(1)
    }
  })
}
