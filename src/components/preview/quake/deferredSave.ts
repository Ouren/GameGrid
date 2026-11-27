/** Saving a value that changes in quick steps: once it has rested, or at once on a commit. */
export function createDeferredSave<T>(save: (value: T) => void, delayMs: number) {
  let waiting: { value: T } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const drop = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    waiting = null
  }
  const flush = () => {
    const due = waiting
    drop()
    if (due) save(due.value)
  }
  return {
    later(value: T): void {
      drop()
      waiting = { value }
      timer = setTimeout(flush, delayMs)
    },
    /** A newer value for the save that is waiting, which keeps its time. With none waiting, nothing. */
    replace(value: T): void {
      if (waiting) waiting = { value }
    },
    now(value: T): void {
      drop()
      save(value)
    },
    flush,
  }
}
