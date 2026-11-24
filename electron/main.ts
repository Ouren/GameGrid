/**
 * Electron main process. Runs the Next.js standalone server (Payload inside) in a utilityProcess,
 * bound to 127.0.0.1 on a free port, then opens a window on it.
 *
 * Smoke mode (GG_SMOKE_OUT=<file>): no window; does a Payload write/read round trip over HTTP,
 * writes the result as JSON to that file, and quits. Used by scripts/smoke-packaged.mjs.
 */
import { app, BrowserWindow, shell, utilityProcess, type UtilityProcess } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const HOST = '127.0.0.1'
const smokeOut = process.env.GG_SMOKE_OUT

if (process.env.GG_USER_DATA) app.setPath('userData', path.resolve(process.env.GG_USER_DATA))

let server: UtilityProcess | null = null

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
      // Start indexing and analysis jobs in the server (src/runtime). Tests leave it unset.
      GG_AUTOSTART: '1',
      NEXT_TELEMETRY_DISABLED: '1',
    },
  })
  server.stdout?.pipe(log)
  server.stderr?.pipe(log)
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

function createWindow(base: string): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    title: 'GameGrid',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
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
    } catch (err) {
      if (smokeOut) fs.writeFileSync(smokeOut, JSON.stringify({ ok: false, error: String(err) }, null, 2))
      console.error(err)
      app.exit(1)
    }
  })
}
