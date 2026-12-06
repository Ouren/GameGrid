/**
 * Deferred background runtime startup coordination. Allows `/` to render before folder watchers,
 * analyzers, GitHub polling, and task sync start, while guaranteeing start within `fallbackMs` for
 * headless/smoke launches and clean cancellation on shutdown.
 */

export const DEFAULT_AUTOSTART_FALLBACK_MS = 500

interface DeferredAutoStartState {
  fn?: () => Promise<void>
  timer?: NodeJS.Timeout
  started: boolean
  cancelled: boolean
}

const G = globalThis as unknown as { __ggDeferredAutoStart?: DeferredAutoStartState }
const getState = (): DeferredAutoStartState => (G.__ggDeferredAutoStart ??= { started: false, cancelled: false })

function triggerNow(st: DeferredAutoStartState): void {
  if (st.started || st.cancelled || !st.fn) return
  st.started = true
  if (st.timer) {
    clearTimeout(st.timer)
    st.timer = undefined
  }
  const run = st.fn
  st.fn = undefined
  void run().catch((err) => {
    console.error('[startup] deferred runtime start failed:', err instanceof Error ? err.message : err)
  })
}

/** Schedules `fn` to run once either when the first page renders or when `fallbackMs` elapses. */
export function scheduleDeferredAutoStart(fn: () => Promise<void>, fallbackMs = DEFAULT_AUTOSTART_FALLBACK_MS): void {
  const st = getState()
  if (st.timer) {
    clearTimeout(st.timer)
    st.timer = undefined
  }
  st.started = false
  st.cancelled = false
  st.fn = fn
  st.timer = setTimeout(() => triggerNow(st), fallbackMs)
  st.timer.unref?.()
}

/** Notifies that the first SSR page has rendered so deferred background services start right after initial paint. */
export function notifyFirstPageRendered(): void {
  const st = getState()
  if (st.started || st.cancelled || !st.fn) return
  if (st.timer) {
    clearTimeout(st.timer)
    st.timer = undefined
  }
  st.timer = setTimeout(() => triggerNow(st), 300)
  st.timer.unref?.()
}

/** Cancels any pending deferred startup (used during early shutdown and tests). */
export function cancelDeferredAutoStart(): void {
  const st = getState()
  st.cancelled = true
  st.fn = undefined
  if (st.timer) {
    clearTimeout(st.timer)
    st.timer = undefined
  }
}
