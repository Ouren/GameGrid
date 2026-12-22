/**
 * Background 3D poster rendering loop behind injectable ports so timing, backoff,
 * failure reporting, idle teardown, and quit settlement can be tested without Electron.
 */

export const POSTER_LOOP_DEFAULTS = {
  startupDelayMs: 4_000,
  idleMs: 10_000,
  betweenPostersMs: 350,
  pausedBackoffMs: 1_500,
  perPosterMs: 60_000,
  idleWindowCloseTicks: 3,
} as const

export interface PosterWindowHandle {
  isDestroyed: () => boolean
  destroy: () => void
  onTitleUpdated: (listener: (title: string) => void) => void
  offTitleUpdated: (listener: (title: string) => void) => void
  onRendererGone: (listener: () => void) => void
  offRendererGone: (listener: () => void) => void
  loadURL: (url: string) => Promise<void>
}

export interface PosterLoopDeps {
  base: string
  createWindow: () => PosterWindowHandle
  fetch?: typeof fetch
  schedule?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  onBeforeQuit?: (handler: () => void) => void
  timings?: Partial<typeof POSTER_LOOP_DEFAULTS>
}

export interface PosterLoopController {
  stop: () => void
}

/** Starts the background poster loop and returns a controller with `stop()` for clean teardown. */
export function startPosterLoop(deps: PosterLoopDeps): PosterLoopController {
  const timings: {
    startupDelayMs: number
    idleMs: number
    betweenPostersMs: number
    pausedBackoffMs: number
    perPosterMs: number
    idleWindowCloseTicks: number
  } = { ...POSTER_LOOP_DEFAULTS, ...deps.timings }
  const doFetch = deps.fetch ?? globalThis.fetch
  const schedule = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout))

  let win: PosterWindowHandle | null = null
  let idleTicks = 0
  let stopped = false
  let pendingTimer: unknown = null

  const stop = () => {
    stopped = true
    if (pendingTimer !== null) {
      clearTimer(pendingTimer)
      pendingTimer = null
    }
    // This may run twice when the main window holds a quit to save: the second time the window is gone.
    if (win && !win.isDestroyed()) win.destroy()
    win = null
  }
  deps.onBeforeQuit?.(stop)

  const ensureWindow = (): PosterWindowHandle => {
    if (win && !win.isDestroyed()) return win
    win = deps.createWindow()
    return win
  }

  const renderOne = (id: string | number): Promise<string> =>
    new Promise((resolve) => {
      const w = ensureWindow()
      let settled = false
      let timer: unknown = null
      const done = (result: string) => {
        if (settled) return
        settled = true
        if (timer !== null) {
          clearTimer(timer)
          timer = null
        }
        // Remove both listeners every time, so the long-lived poster window never accumulates them.
        // Quitting may have destroyed the window already.
        if (!w.isDestroyed()) {
          w.offTitleUpdated(onTitle)
          w.offRendererGone(onGone)
        }
        resolve(result)
      }
      const onTitle = (title: string) => {
        if (title.startsWith('poster:')) done(title)
      }
      const onGone = () => done('poster:failed:renderer-gone')
      timer = schedule(() => done('poster:failed:timeout'), timings.perPosterMs)
      w.onTitleUpdated(onTitle)
      w.onRendererGone(onGone)
      void w.loadURL(`${deps.base}/posters/${encodeURIComponent(String(id))}`).catch(() => done('poster:failed:load'))
    })

  const tick = async () => {
    pendingTimer = null
    if (stopped) return
    let wait: number = timings.idleMs
    try {
      const res = await doFetch(`${deps.base}/runtime/posters/pending?limit=1`)
      if (res.ok) {
        const body = (await res.json()) as { items?: { fileRecordId: string | number }[]; paused?: boolean; more?: boolean }
        if (body.paused) {
          wait = timings.pausedBackoffMs
        } else if (!stopped && body.items && body.items.length > 0) {
          idleTicks = 0
          const id = body.items[0].fileRecordId
          const outcome = await renderOne(id)
          // A render cut short by quitting says nothing about the file.
          if (!stopped && outcome.startsWith('poster:failed')) {
            // Tell the server, so a file that cannot be rendered is not offered again forever.
            // The route is same-origin only; this process sets the server's own origin explicitly.
            await doFetch(`${deps.base}/runtime/posters/failed`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', origin: deps.base },
              body: JSON.stringify({ fileRecordId: id, reason: outcome.slice(0, 200) }),
            }).catch(() => undefined)
          }
          wait = timings.betweenPostersMs
        } else if (!stopped && body.more) {
          idleTicks = 0
          wait = timings.betweenPostersMs
        } else {
          idleTicks++
          if (idleTicks >= timings.idleWindowCloseTicks && win && !win.isDestroyed()) {
            win.destroy()
            win = null
          }
          wait = timings.idleMs
        }
      }
    } catch {
      wait = timings.idleMs // server not ready or route missing: try again later
    }
    if (!stopped) pendingTimer = schedule(() => void tick(), wait)
  }

  pendingTimer = schedule(() => void tick(), timings.startupDelayMs)
  return { stop }
}
