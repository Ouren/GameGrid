'use client'

import { usePrefs } from '@/prefs/PrefsProvider'
import type { ViewportPrefs } from '@/preview/viewport'

/**
 * The user's saved viewport preferences from UX/UI's PrefsProvider, so changes apply live. Outside the
 * provider (posters, tests) it returns nothing and the viewer uses its own defaults.
 */
export function useViewportPrefs(): { viewport: ViewportPrefs | undefined; save: ((next: ViewportPrefs) => void) | undefined } {
  try {
    // usePrefs reads a context and throws when there is no provider; the hook order stays the same either way.
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a try/catch around one context read; see above
    const { prefs, set } = usePrefs()
    return { viewport: prefs.viewport, save: (next) => set('viewport', next) }
  } catch {
    return { viewport: undefined, save: undefined }
  }
}
