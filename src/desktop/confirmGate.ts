/**
 * When a click on Send (or Allow) in main's window counts: only from the window's own main frame,
 * and only once the window has had focus for a second, so a click or key meant for something else
 * can't confirm it. Main decides this itself; the page's greyed button is only the sign of it.
 */
export const SEND_DELAY_MS = 1000

export function createConfirmGate(deps: { monotonic?: () => number } = {}) {
  const monotonic = deps.monotonic ?? (() => performance.now())
  let focusedAt: number | undefined
  return {
    focused(): void {
      focusedAt ??= monotonic()
    },
    blurred(): void {
      focusedAt = undefined
    },
    mayConfirm: (fromOwnMainFrame: boolean): boolean => fromOwnMainFrame && focusedAt !== undefined && monotonic() - focusedAt >= SEND_DELAY_MS,
  }
}
