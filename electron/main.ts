/**
 * Electron main process. Runs the Next.js standalone server (Payload inside) in a utilityProcess,
 * bound to 127.0.0.1 on a free port, then opens a window on it.
 *
 * Smoke mode (GG_SMOKE_OUT=<file>): no window; does a Payload write/read round trip over HTTP,
 * writes the result as JSON to that file, and quits. Used by scripts/smoke-packaged.mjs.
 */
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, utilityProcess, type UtilityProcess } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const HOST = '127.0.0.1'
const smokeOut = process.env.GG_SMOKE_OUT

if (process.env.GG_USER_DATA) app.setPath('userData', path.resolve(process.env.GG_USER_DATA))

let server: UtilityProcess | null = null

/**
 * GitHub tokens: encrypted with safeStorage (OS keychain-backed) in userData/github-token.bin.
 * They never go to SQLite, logs or plain files. If the OS can't encrypt, nothing is stored.
 */
const tokenFile = () => path.join(app.getPath('userData'), 'github-token.bin')
type TokenMsg = { channel: 'gamegrid'; id: number; op: 'tokens.get' | 'tokens.set' | 'tokens.clear'; tokens?: unknown }

function handleTokenMessage(msg: TokenMsg): { ok: boolean; result?: unknown; error?: string } {
  try {
    if (msg.op === 'tokens.clear') {
      fs.rmSync(tokenFile(), { force: true })
      return { ok: true }
    }
    if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: 'os-encryption-unavailable' }
    if (msg.op === 'tokens.get') {
      if (!fs.existsSync(tokenFile())) return { ok: true, result: null }
      return { ok: true, result: JSON.parse(safeStorage.decryptString(fs.readFileSync(tokenFile()))) }
    }
    const t = msg.tokens as { accessToken?: unknown } | undefined
    if (!t || typeof t.accessToken !== 'string' || !t.accessToken) return { ok: false, error: 'bad-tokens' }
    fs.writeFileSync(tokenFile(), safeStorage.encryptString(JSON.stringify(t)), { mode: 0o600 })
    return { ok: true }
  } catch {
    return { ok: false, error: 'token-store-error' } // never echo token contents
  }
}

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

async function waitForHealth(base: string, timeoutMs = 90_000): Promise<Record<string, unknown>> {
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
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`server did not become healthy: ${String(last)}`)
}

async function startServer(): Promise<string> {
  const userData = app.getPath('userData')
  const logDir = path.join(userData, 'logs')
  fs.mkdirSync(logDir, { recursive: true })
  const log = fs.createWriteStream(path.join(logDir, 'server.log'), { flags: 'a' })

  const port = await freePort()
  const dir = serverDir()
  const dbFile = path.join(userData, 'gamegrid.db').replace(/\\/g, '/')

  server = utilityProcess.fork(path.join(dir, 'server.js'), [], {
    cwd: dir,
    stdio: 'pipe',
    serviceName: 'GameGrid server',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      HOSTNAME: HOST,
      DATABASE_URL: `file:${dbFile}`,
      PAYLOAD_SECRET: payloadSecret(userData),
      // Thumbnails and other derived files live here, never inside a user's folders.
      GG_CACHE_DIR: path.join(userData, 'cache'),
      // The indexer never watches the app's own data (DB, cache, logs), even inside a watched folder.
      GG_USER_DATA_DIR: userData,
      // Start indexing and analysis jobs in the server (src/runtime). Tests leave it unset.
      GG_AUTOSTART: '1',
      // Worker-thread bundles (FBX scan) built by scripts/prepare-standalone.mjs.
      GG_WORKER_DIR: path.join(dir, 'workers'),
      NEXT_TELEMETRY_DISABLED: '1',
    },
  })
  server.stdout?.pipe(log)
  server.stderr?.pipe(log)
  server.on('message', (msg: unknown) => {
    const m = msg as TokenMsg
    if (!m || m.channel !== 'gamegrid' || typeof m.id !== 'number' || !String(m.op).startsWith('tokens.')) return
    server?.postMessage({ channel: 'gamegrid', id: m.id, ...handleTokenMessage(m) })
  })
  server.on('exit', (code) => {
    log.write(`[main] server exited with code ${code}\n`)
    server = null
  })
  return `http://${HOST}:${port}`
}

async function smoke(base: string): Promise<void> {
  const health = await waitForHealth(base)
  const name = `smoke-${Date.now()}`
  const created = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }).then((r) => r.json() as Promise<{ doc?: { id: number | string; name: string } }>)
  const id = created.doc?.id
  const read = id
    ? await fetch(`${base}/api/projects/${id}`).then((r) => r.json() as Promise<{ name?: string }>)
    : {}
  const page = await fetch(`${base}/`).then((r) => r.text())
  const result = {
    ok: Boolean(id) && read.name === name && page.includes('GameGrid'),
    health,
    roundTrip: { wrote: name, read: read.name ?? null },
    homePageServed: page.includes('GameGrid'),
    boundTo: base,
    versions: { electron: process.versions.electron, node: process.versions.node },
    packaged: app.isPackaged,
  }
  fs.writeFileSync(smokeOut!, JSON.stringify(result, null, 2))
}

/**
 * Background 3D posters (backlog B5). One hidden window renders one model at a time on
 * /posters/<id>; that page uploads the WebP to the server and sets document.title to
 * "poster:done" or "poster:failed:<reason>". The server decides what is pending and returns
 * paused: true while the user is busy, so this loop never competes with the user.
 */
function startPosterLoop(base: string): void {
  const IDLE_MS = 30_000
  const BUSY_MS = 2_000
  const PER_POSTER_MS = 60_000
  let win: BrowserWindow | null = null
  let stopped = false
  app.on('before-quit', () => {
    stopped = true
    win?.destroy()
  })

  const ensureWindow = () => {
    if (win && !win.isDestroyed()) return win
    win = new BrowserWindow({
      show: false,
      width: 512,
      height: 512,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    })
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith(base)) e.preventDefault()
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    return win
  }

  const renderOne = (id: string | number): Promise<string> =>
    new Promise((resolve) => {
      const w = ensureWindow()
      const done = (result: string) => {
        clearTimeout(timer)
        w.webContents.removeListener('page-title-updated', onTitle)
        resolve(result)
      }
      const onTitle = (_e: unknown, title: string) => {
        if (title.startsWith('poster:')) done(title)
      }
      const timer = setTimeout(() => done('poster:failed:timeout'), PER_POSTER_MS)
      w.webContents.on('page-title-updated', onTitle)
      w.webContents.once('render-process-gone', () => done('poster:failed:renderer-gone'))
      void w.loadURL(`${base}/posters/${encodeURIComponent(String(id))}`).catch(() => done('poster:failed:load'))
    })

  const tick = async () => {
    if (stopped) return
    let wait = IDLE_MS
    try {
      const res = await fetch(`${base}/runtime/posters/pending?limit=1`)
      if (res.ok) {
        const body = (await res.json()) as { items?: { fileRecordId: string | number }[]; paused?: boolean }
        if (body.paused) wait = BUSY_MS * 5
        else if (body.items && body.items.length > 0) {
          await renderOne(body.items[0].fileRecordId)
          wait = BUSY_MS
        }
      }
    } catch {
      wait = IDLE_MS // server not ready or route missing: try again later
    }
    if (!stopped) setTimeout(() => void tick(), wait)
  }
  setTimeout(() => void tick(), BUSY_MS)
}

function createWindow(base: string): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    title: 'GameGrid',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })
  // Keep the window on the local server; open anything else in the user's browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(base)) {
      e.preventDefault()
      if (url.startsWith('https://')) void shell.openExternal(url)
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  void win.loadURL(base)
}

if (!app.requestSingleInstanceLock()) {
  // Two instances on one SQLite file risk lock errors; the first instance keeps the DB.
  app.quit()
} else {
  app.on('window-all-closed', () => app.quit())

  // Native folder picker for "Add folder" (window.gamegrid.pickFolder in electron/preload.ts).
  // Only the GameGrid window may ask, and only for a folder; the user's own choice is returned.
  ipcMain.handle('gamegrid:pick-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || !event.senderFrame?.url.startsWith('http://127.0.0.1:')) return null
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Add a folder to GameGrid' })
    return r.canceled || r.filePaths.length === 0 ? null : { path: r.filePaths[0] }
  })
  app.on('before-quit', () => {
    server?.kill()
  })

  void app.whenReady().then(async () => {
    try {
      const base = await startServer()
      if (smokeOut) {
        await smoke(base)
        app.quit()
        return
      }
      await waitForHealth(base)
      createWindow(base)
      startPosterLoop(base)
    } catch (err) {
      if (smokeOut) fs.writeFileSync(smokeOut, JSON.stringify({ ok: false, error: String(err) }, null, 2))
      console.error(err)
      app.exit(1)
    }
  })
}
