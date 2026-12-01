/**
 * The times that keep a late Send impossible, shared by main's writer and the server's side of the
 * IPC: the write call outlasts the window, the start deadline and the whole send.
 */

/** How long main's write window may stay open, on main's monotonic clock. */
export const WINDOW_MS = 10 * 60_000
/** No send starts later than this after the window's lifetime. */
export const START_GRACE_MS = 90_000
/** How long the server waits for a write or a grant before it gives up and tells main. */
export const WRITE_CALL_TIMEOUT_MS = 15 * 60_000
