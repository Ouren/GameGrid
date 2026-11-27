'use client'

/**
 * The Godot links that a file page did not have when it was sent (docs/engines/quake.md §2.9): asked
 * for once the page is there, so that a slow share or a big project holds up nothing else on it. It
 * is not a Suspense boundary: an action that renders the page again, such as adding a tag, would
 * then wait for the lookup too. Everything from the answer is React text.
 */
import { useEffect, useState } from 'react'

import type { QuakeLinksView } from '@/preview/quakeLinks'

import { QuakeLinks } from './QuakeLinks'

type Finding = 'scenes' | 'maps'

const failedView = (finding: Finding): QuakeLinksView => ({
  heading: finding === 'scenes' ? 'Godot scenes' : 'Godot maps',
  links: [],
  more: 0,
  notes: [`Could not look for linked ${finding}. Reload the page to try again.`],
})

/** The route's answer, or null when it is not one. */
function viewIn(body: unknown): { view: QuakeLinksView | null } | null {
  if (typeof body !== 'object' || body === null || !('view' in body)) return null
  const view = (body as { view: unknown }).view
  if (view === null) return { view: null }
  const v = view as Partial<QuakeLinksView> | undefined
  const whole =
    typeof v?.heading === 'string' &&
    typeof v.more === 'number' &&
    Array.isArray(v.notes) &&
    v.notes.every((note) => typeof note === 'string') &&
    Array.isArray(v.links) &&
    // An id goes into an address: digits only.
    v.links.every((link) => typeof link?.relPath === 'string' && typeof link.id === 'string' && /^\d+$/.test(link.id))
  return whole ? { view: v as QuakeLinksView } : null
}

/**
 * Give it the file's id as its key: another file starts over. `revision` changes when what the links
 * are worked out from does (the file or its analysis): they are asked for again, and the old answer
 * stays until the new one is there.
 */
export function QuakeLinksLoader({ fileId, finding, revision }: { fileId: number; finding: Finding; revision?: string }) {
  /** Undefined while the answer is out; null when there is nothing to show. */
  const [view, setView] = useState<QuakeLinksView | null | undefined>(undefined)

  useEffect(() => {
    const abort = new AbortController()
    const load = async () => {
      const response = await fetch(`/files/${fileId}/quake-links`, { signal: abort.signal, cache: 'no-store' })
      const found = response.ok ? viewIn(await response.json()) : null
      if (!found) throw new Error('no answer')
      return found.view
    }
    load()
      .then((found) => {
        if (!abort.signal.aborted) setView(found)
      })
      .catch(() => {
        if (!abort.signal.aborted) setView(failedView(finding))
      })
    return () => abort.abort()
  }, [fileId, finding, revision])

  if (view === undefined) {
    return (
      <p data-testid="quake-links-finding" style={{ margin: 0 }}>
        {finding === 'scenes' ? 'Finding linked scenes\u2026' : 'Finding linked maps\u2026'}
      </p>
    )
  }
  return view && <QuakeLinks view={view} />
}
