/**
 * When the person last used GameGrid's own window, from Electron's input events: a click, a tap or
 * a key press. Moving or scrolling doesn't count. Main asks recent() as a GitHub write or grant
 * request arrives, so a window can't be opened from a timer or in the background.
 *
 * `take()` is for the Send click's arm (src/desktop/githubWrites.ts, arm()): true once per real input
 * event, so one click can't arm twice.
 */
export const INPUT_RECENT_MS = 2000

const ACTS = new Set(['mouseDown', 'mouseUp', 'rawKeyDown', 'keyDown', 'gestureTap'])

export function createInputRecency(deps: { monotonic?: () => number } = {}) {
  const monotonic = deps.monotonic ?? (() => performance.now())
  let last: number | undefined
  let events = 0
  let taken = 0
  const recent = (): boolean => last !== undefined && monotonic() - last <= INPUT_RECENT_MS
  return {
    saw(type: string | undefined): void {
      if (type !== undefined && ACTS.has(type)) {
        last = monotonic()
        events++
      }
    },
    recent,
    /** True if there is recent input that no earlier take() has used. Uses it up. */
    take(): boolean {
      if (!recent() || events === taken) return false
      taken = events
      return true
    },
  }
}
