'use client'

import { MantineProvider } from '@mantine/core'
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { runFlushHooks } from './flushRegistry'
import { createSaveQueue, type SaveQueue } from './saveQueue'
import { parsePrefs, resetSection, setPref } from './schema'
import type { Prefs, PrefsSection } from './schema'
import { savePrefs } from './storage'
import { theme } from './theme'

interface PrefsApi {
  prefs: Prefs
  ready: boolean
  profileId: string
  /** Last save failed (the value is kept in memory and retried on the next change). */
  saveError: boolean
  set: <K extends PrefsSection>(section: K, value: Prefs[K] extends object ? Partial<Prefs[K]> : Prefs[K]) => void
  reset: (section: PrefsSection) => void
  replaceAll: (raw: unknown) => void
  /** Replaces the whole column-widths record (never merges, so deleting a key sticks). */
  setColumns: (columns: Record<string, number[]>) => void
}

const Ctx = createContext<PrefsApi | null>(null)

export function usePrefs(): PrefsApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('usePrefs must be used inside PrefsProvider')
  return v
}

/**
 * Preferences for the current profile. The server renders the layout with the stored document
 * (`initialPrefs`), so there is no flash of the wrong theme and nothing depends on browser storage.
 * Also owns the Mantine provider, so an explicit light or dark choice is applied in the same render.
 */
export function PrefsProvider({ initialPrefs, profileId, children }: { initialPrefs: unknown; profileId: string; children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>(() => parsePrefs(initialPrefs))
  const [saveError, setSaveError] = useState(false)
  const latest = useRef(prefs)
  // One save queue per profile, made on first use.
  const queueRef = useRef<{ profileId: string; queue: SaveQueue } | null>(null)
  const saveQueue = useCallback((): SaveQueue => {
    if (queueRef.current?.profileId !== profileId) {
      queueRef.current = { profileId, queue: createSaveQueue(() => savePrefs(profileId, latest.current), (ok) => setSaveError(!ok)) }
    }
    return queueRef.current.queue
  }, [profileId])

  // The desktop app calls this before it closes the window, so a change made just before quitting is saved.
  useEffect(() => {
    const w = window as Window & { ggFlushPrefs?: () => Promise<void> }
    w.ggFlushPrefs = () => {
      // First what is still waiting on a timer, so that it is in the queue that is drained.
      runFlushHooks()
      return saveQueue().drain()
    }
    return () => {
      delete w.ggFlushPrefs
    }
  }, [saveQueue])

  const commit = useCallback(
    (next: Prefs) => {
      latest.current = next
      setPrefs(next)
      saveQueue().push()
    },
    [saveQueue],
  )

  useEffect(() => {
    const el = document.documentElement
    el.dataset.density = prefs.density
    const reduce = prefs.motion === 'reduce' || (prefs.motion === 'system' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    el.dataset.motion = reduce ? 'reduce' : 'full'
  }, [prefs.density, prefs.motion])

  const api = useMemo<PrefsApi>(
    () => ({
      prefs,
      ready: true,
      profileId,
      saveError,
      set: (section, value) => commit(setPref(latest.current, section, value)),
      reset: (section) => commit(resetSection(latest.current, section)),
      replaceAll: (raw) => commit(parsePrefs(raw)),
      setColumns: (columns) => commit(parsePrefs({ ...latest.current, columns })),
    }),
    [prefs, profileId, saveError, commit],
  )

  const t = prefs.appearance.theme
  return (
    <MantineProvider theme={theme} defaultColorScheme="auto" forceColorScheme={t === 'system' ? undefined : t}>
      <Ctx.Provider value={api}>{children}</Ctx.Provider>
    </MantineProvider>
  )
}
