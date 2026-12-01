/**
 * When Send (or Allow) in main's window counts. Main decides it from the window's own input, so
 * the page's greyed button is only the sign of it:
 *  - the request comes from the window's own main frame, and
 *  - it follows a left mouse click made after the window had focus for a second, or Enter or Space
 *    both pressed and released after a second with no other key. Someone still typing (Tab moves
 *    focus onto Send) waits again, and a key held down or pressed before then doesn't count.
 * Each click or key counts once, and only just after it.
 */
export const SEND_DELAY_MS = 1000
/** How long after the click or key the page's request may arrive. */
const ACT_FRESH_MS = 1000
const CONFIRM_KEYS = new Set(['Enter', ' '])

export function createConfirmGate(deps: { monotonic?: () => number } = {}) {
  const monotonic = deps.monotonic ?? (() => performance.now())
  let focusedAt: number | undefined
  let typedAt: number | undefined
  let keyDown: string | undefined
  let mouseDown = false
  let actedAt: number | undefined
  const since = (t: number) => monotonic() - t >= SEND_DELAY_MS
  const settled = () => focusedAt !== undefined && since(focusedAt)
  return {
    focused(): void {
      focusedAt ??= monotonic()
    },
    blurred(): void {
      focusedAt = typedAt = actedAt = keyDown = undefined
      mouseDown = false
    },
    /**
     * A key from Electron's input-event. A press is 'rawKeyDown' or 'keyDown'; 'char' is neither.
     * (before-input-event doesn't fire for every key press that reaches the page.)
     */
    key(type: string, key: string, isAutoRepeat: boolean): void {
      const down = type === 'keyDown' || type === 'rawKeyDown'
      if (!CONFIRM_KEYS.has(key)) {
        if (down) {
          typedAt = monotonic()
          keyDown = actedAt = undefined
        }
        return
      }
      if (down) keyDown = !isAutoRepeat && settled() && (typedAt === undefined || since(typedAt)) ? key : undefined
      else if (type === 'keyUp') {
        if (keyDown === key) actedAt = monotonic()
        keyDown = undefined
      }
    },
    /** Electron's input-event for the mouse. */
    mouse(type: string, button: string | undefined): void {
      if (button !== 'left') return
      if (type === 'mouseDown') mouseDown = settled()
      else if (type === 'mouseUp') {
        if (mouseDown) actedAt = monotonic()
        mouseDown = false
      }
    },
    mayConfirm(fromOwnMainFrame: boolean): boolean {
      if (!fromOwnMainFrame || focusedAt === undefined || actedAt === undefined || monotonic() - actedAt > ACT_FRESH_MS) return false
      actedAt = undefined
      return true
    },
  }
}
