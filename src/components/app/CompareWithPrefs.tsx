'use client'

import React from 'react'

import { CompareView } from '@/components/preview/CompareView'
import type { CompareItem } from '@/components/preview/CompareView'
import { usePrefs } from '@/prefs/PrefsProvider'

/** Rendering's compare viewers, fed the saved viewport preferences. */
export function CompareWithPrefs({ a, b }: { a: CompareItem; b: CompareItem }) {
  const { prefs, set } = usePrefs()
  return <CompareView a={a} b={b} viewport={prefs.viewport} onViewportChange={(v) => set('viewport', v)} />
}
