/** Time limits for the Quake lookups that run inside a page request (quake.ts, quakeWads.ts). */

/** After this long a search lets the server's other work run before going on. */
export const YIELD_MS = 15

/** `work`, or a rejection as soon as `signal` aborts. The work itself is left to stop by itself. */
export function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error('the lookup took too long'))
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

/**
 * A time limit that is looked at, not waited for: a chain of database queries can settle in
 * microtasks alone, where no timer ever fires. Now and then it also lets the server's other work run.
 * The returned check throws once the time is spent.
 */
export function deadline(limitMs: number): () => Promise<void> {
  const end = performance.now() + limitMs
  let yielded = performance.now()
  return async () => {
    if (performance.now() - yielded >= YIELD_MS) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      yielded = performance.now()
    }
    if (performance.now() >= end) throw new LookupTimeoutError()
  }
}

class LookupTimeoutError extends Error {
  override name = 'LookupTimeoutError'
  constructor() {
    super('the lookup took too long')
  }
}
