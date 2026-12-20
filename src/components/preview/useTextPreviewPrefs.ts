'use client'

import { usePrefs } from '@/prefs/PrefsProvider'
import { DEFAULT_TEXT_PREVIEW, type TextPreviewPrefs } from '@/prefs/textPreview'

/**
 * Reads the saved `textPreview` preferences and file-size unit from `PrefsProvider`.
 * Falls back to defaults outside a provider (isolated renders, unit tests).
 */
export function useTextPreviewPrefs(): { prefs: TextPreviewPrefs; sizeMode: 'iec' | 'si' } {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- fallback when rendered outside PrefsProvider
    const { prefs } = usePrefs()
    return { prefs: prefs.textPreview ?? DEFAULT_TEXT_PREVIEW, sizeMode: prefs.units.fileSize }
  } catch {
    return { prefs: DEFAULT_TEXT_PREVIEW, sizeMode: 'iec' }
  }
}
