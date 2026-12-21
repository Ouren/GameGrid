'use client'

import { useOptionalPrefs } from '@/prefs/PrefsProvider'
import type { ViewportPrefs } from '@/preview/viewport'

/**
 * The user's saved viewport preferences from PrefsProvider, so changes apply live. Outside the
 * provider (posters, tests) it returns nothing and the viewer uses its own defaults.
 */
export function useViewportPrefs(): { viewport: ViewportPrefs | undefined; save: ((next: ViewportPrefs) => void) | undefined } {
  const ctx = useOptionalPrefs()
  if (!ctx) return { viewport: undefined, save: undefined }
  return { viewport: ctx.prefs.viewport, save: (next) => ctx.set('viewport', next) }
}
