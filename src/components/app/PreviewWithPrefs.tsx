'use client'

import React from 'react'

import { PreviewPanel } from '@/components/preview/PreviewPanel'
import { usePrefs } from '@/prefs/PrefsProvider'
import type { PreviewSource } from '@/preview'

/** Feeds the saved viewport preferences into the viewer and saves changes made in its own panel. */
export function PreviewWithPrefs({ source }: { source: PreviewSource }) {
  const { prefs, set } = usePrefs()
  return <PreviewPanel source={source} viewport={prefs.viewport} onViewportChange={(v) => set('viewport', v)} />
}
