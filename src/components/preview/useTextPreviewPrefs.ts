'use client'

import { DEFAULT_TEXT_PREVIEW, type TextPreviewPrefs } from '@/prefs/constants'
import { useOptionalPrefs } from '@/prefs/PrefsProvider'

/**
 * Reads the saved `textPreview` preferences and file-size unit from `PrefsProvider`.
 * Falls back to defaults outside a provider (isolated renders, unit tests).
 */
export function useTextPreviewPrefs(): { prefs: TextPreviewPrefs; sizeMode: 'iec' | 'si' } {
  const ctx = useOptionalPrefs()
  if (!ctx) return { prefs: DEFAULT_TEXT_PREVIEW, sizeMode: 'iec' }
  return { prefs: ctx.prefs.textPreview ?? DEFAULT_TEXT_PREVIEW, sizeMode: ctx.prefs.units.fileSize }
}
