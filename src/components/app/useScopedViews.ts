'use client'

import { usePrefs } from '@/prefs/PrefsProvider'
import type { AnyView } from '@/prefs/filterState'

/**
 * Splits `prefs.fileBrowser.savedViews` into views matching `predicate` and all other scoped views,
 * preserving the combined 50-view cross-scope limit cleanly when saving.
 */
export function useScopedViews<V extends AnyView>(predicate: (v: AnyView) => v is V) {
  const { prefs, set } = usePrefs()
  const all = prefs.fileBrowser.savedViews
  const views: V[] = []
  const others: AnyView[] = []
  for (const v of all) {
    if (predicate(v)) views.push(v)
    else others.push(v)
  }
  const saveViews = (next: V[]) => {
    set('fileBrowser', { savedViews: [...next, ...others] })
  }
  return { views, otherCount: others.length, saveViews }
}
