'use client'

import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import React, { useEffect, useRef, useSyncExternalStore } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'

import { backHref, forgetList, recallList, rememberList, subscribeListMemory } from './listMemory'

/**
 * The one "Back to <list>" control: an arrow and the words, as a quiet real link with a focus ring and room to
 * hit. It goes to the list as it was left (its last search, filters and place in this window), or to the plain list
 * when nothing is remembered.
 */
export function BackLink({ list, label }: { list: string; label: string }) {
  const { prefs } = usePrefs()
  const scope = prefs.currentProject ?? 0
  // The window's own memory: the plain list while the page is drawn on the server, the remembered one in the browser.
  const href = useSyncExternalStore(
    subscribeListMemory,
    () => backHref(list, recallList(list, scope)),
    () => list,
  )
  return (
    <Link prefetch={false}
      className="gg-back"
      href={href}
      data-testid="back-link"
      onClick={() => {
        // The list scrolls back and focuses the row that was opened, once.
        const mem = recallList(list, scope)
        if (mem) rememberList(list, scope, { restore: true })
      }}
    >
      <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9.5 3.5 5 8l4.5 4.5" />
      </svg>
      {label}
    </Link>
  )
}

/**
 * Put this in a list page: it remembers the list's query (kept in its URL) for this window, so the Back link and
 * the sidebar's link return to it. A list shown plain is forgotten (that is how "Clear filters" clears the memory).
 */
export function useListMemory(list: string) {
  const sp = useSearchParams()
  const { prefs, ready } = usePrefs()
  const scope = prefs.currentProject ?? 0
  const search = sp.toString() ? `?${sp.toString()}` : ''
  const decided = useRef(false)
  useEffect(() => {
    if (!ready) return
    if (!decided.current) {
      decided.current = true
    }
    if (search) rememberList(list, scope, { search })
    // Plain again (Clear filters): forgotten, unless a Back is on its way to scroll to the row it left.
    else if (!recallList(list, scope)?.restore) forgetList(list, scope)
  }, [list, scope, ready, search])
  return { scope }
}

/** For a list page that is drawn on the server: it only records its query. */
export function RememberList({ list }: { list: string }) {
  const path = usePathname()
  // Only on the list's own page: the same component may sit in a layout.
  if (path === list) return <Remember list={list} />
  return null
}

function Remember({ list }: { list: string }) {
  useListMemory(list)
  return null
}
