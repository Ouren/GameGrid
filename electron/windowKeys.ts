/**
 * The packaged app has no application menu (electron/main.ts): Electron's default one closes the window on
 * Ctrl+W (W is held in the Quake fly camera), reloads on Ctrl+R and opens DevTools. It was also the only
 * source of the zoom and full screen keys, so those are handled here.
 */
export interface KeyInput {
  type: string
  key: string
  control: boolean
  shift: boolean
  alt: boolean
  meta: boolean
}

export type WindowKeyAction = 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'full-screen'

export function windowKeyAction(input: KeyInput): WindowKeyAction | null {
  // Alt Gr arrives with alt set, so typing with it is left alone.
  if (input.type !== 'keyDown' || input.alt || input.meta) return null
  if (input.key === 'F11') return input.control || input.shift ? null : 'full-screen'
  if (!input.control) return null
  if (input.key === '=' || input.key === '+') return 'zoom-in'
  if (input.key === '-' || input.key === '_') return 'zoom-out'
  return input.key === '0' ? 'zoom-reset' : null
}

/** One step of the default menu's zoom. Chromium keeps the level within its own limits. */
export const ZOOM_STEP = 0.5
