/** Asking for the pointer (docs/engines/quake.md §4.3). Only the error's name is read, never its text. */

export interface LockTarget {
  /** A promise in current Chromium, nothing in older ones. */
  requestPointerLock(options?: { unadjustedMovement?: boolean }): unknown
}

/**
 * Call from a user gesture. Asks for movement without the system's mouse acceleration, and without
 * that option only when it is not supported. False when refused; never rejects.
 */
export async function requestLock(target: LockTarget): Promise<boolean> {
  try {
    await target.requestPointerLock({ unadjustedMovement: true })
    return true
  } catch (e) {
    if ((e as { name?: unknown } | null)?.name !== 'NotSupportedError') return false
  }
  try {
    await target.requestPointerLock()
    return true
  } catch {
    return false
  }
}
