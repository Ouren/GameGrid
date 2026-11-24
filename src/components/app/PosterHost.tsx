'use client'

import React, { useEffect } from 'react'

import { PosterRenderer } from '@/components/preview/PosterRenderer'
import type { PreviewSource } from '@/preview'

type Source = Extract<PreviewSource, { kind: 'mesh' | 'fbx' }>

const short = (s: string) => s.replace(/[^\w .:-]/g, '').slice(0, 80) || 'error'

/**
 * Page body for the hidden poster window (B5). It draws nothing but the renderer, and tells the main
 * process how it went through `document.title`: `poster:done` or `poster:failed:<short reason>`.
 * The renderer publishes `data-poster-state` on its root, which this watches.
 */
export function PosterHost({ id, source, problem }: { id: number; source: Source | null; problem?: string }) {
  useEffect(() => {
    if (!source) {
      document.title = `poster:failed:${short(problem ?? 'not posterable')}`
      return
    }
    document.title = 'poster:rendering'
    const sync = () => {
      const root = document.querySelector('[data-testid="poster"]')
      const state = root?.getAttribute('data-poster-state')
      if (state === 'done') document.title = 'poster:done'
      else if (state === 'error') document.title = `poster:failed:${short(root?.getAttribute('data-poster-error') ?? 'error')}`
    }
    const mo = new MutationObserver(sync)
    mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-poster-state', 'data-poster-error'] })
    sync()
    return () => mo.disconnect()
  }, [source, problem])

  if (!source) return <div data-testid="poster-unavailable">No poster for this file.</div>
  return <PosterRenderer source={source} uploadUrl={`/files/${id}/poster`} />
}
