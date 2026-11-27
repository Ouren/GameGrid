/**
 * Saves go out at once, one at a time; changes made meanwhile are sent right after (latest wins).
 * `drain` lets the app wait for that before it quits: a change still waiting its turn would be lost.
 */
export interface SaveQueue {
  /** Something changed: save the latest value now, or right after the save in progress. */
  push(): void
  /** Resolves when nothing is left to send. A last save that failed is tried once more first. */
  drain(): Promise<void>
}

/** `save` sends the latest value and says whether it worked; it must not throw. */
export function createSaveQueue(save: () => Promise<boolean>, onResult: (ok: boolean) => void): SaveQueue {
  let running: Promise<void> | null = null
  let dirty = false
  let failed = false

  const run = async () => {
    try {
      do {
        dirty = false
        const ok = await save()
        failed = !ok
        onResult(ok)
      } while (dirty)
    } finally {
      running = null
    }
  }

  const push = () => {
    if (running) dirty = true
    else running = run()
  }

  return {
    push,
    drain() {
      if (!running && failed) push()
      return running ?? Promise.resolve()
    },
  }
}
