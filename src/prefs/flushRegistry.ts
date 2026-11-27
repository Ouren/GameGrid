/**
 * Writers that save a preference after a short rest (a panel width, the fly speed) register here, so
 * that quitting does not lose what is still waiting. The desktop app destroys the window without
 * unmounting React, so their cleanups never run: window.ggFlushPrefs (PrefsProvider) runs these first.
 */
type FlushHook = () => void

const hooks = new Set<FlushHook>()

/** `hook` saves at once whatever is waiting, and does nothing otherwise. Returns the way to take it out. */
export function registerFlush(hook: FlushHook): () => void {
  hooks.add(hook)
  return () => {
    hooks.delete(hook)
  }
}

/** One writer that fails must not cost the others their save. */
export function runFlushHooks(): void {
  for (const hook of [...hooks]) {
    try {
      hook()
    } catch (e) {
      console.warn('[prefs] a waiting change could not be saved:', e instanceof Error ? e.name : 'unknown')
    }
  }
}
