'use client'

import { MantineProvider } from '@mantine/core'
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { getDesktopBridge } from '@/lib/desktopBridge'
import {
  cleanColumnMap,
  mergeInitialPrefs,
  needsZodValidation,
  resetSectionFast,
  setPrefFast,
  type Prefs,
  type PrefsSection,
} from './constants'
import { runFlushHooks } from './flushRegistry'
import { createSaveQueue, type SaveQueue } from './saveQueue'
import { savePrefs } from './storage'
import { themeForStyle } from './theme'

type SchemaMod = typeof import('./schema')
let schemaPromise: Promise<SchemaMod> | undefined
function loadSchema(): Promise<SchemaMod> {
  if (!schemaPromise) schemaPromise = import('./schema')
  return schemaPromise
}

interface PrefsApi {
  prefs: Prefs
  ready: boolean
  profileId: string
  /** Last save failed (the value is kept in memory and retried on the next change). */
  saveError: boolean
  set: <K extends PrefsSection>(section: K, value: Prefs[K] extends object ? Partial<Prefs[K]> : Prefs[K]) => void
  /** Updates `currentProject` in memory only (no PATCH) when the server already persisted it via a project action. */
  syncCurrentProject: (id: number | null) => void
  reset: (section: PrefsSection) => void
  replaceAll: (raw: unknown) => void
  /** Replaces the whole column-widths record (never merges, so deleting a key sticks). */
  setColumns: (columns: Record<string, number[]>) => void
}

const Ctx = createContext<PrefsApi | null>(null)

export function useOptionalPrefs(): PrefsApi | null {
  return useContext(Ctx)
}

export function usePrefs(): PrefsApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('usePrefs must be used inside PrefsProvider')
  return v
}

/**
 * Preferences for the current profile. The server renders the layout with the stored document
 * (`initialPrefs`), so there is no flash of the wrong theme and nothing depends on browser storage.
 * All 15 zero-Zod sections validate and commit synchronously; the 3 Zod-backed rule/view sections
 * (`highlights`, `naming.presets`, `fileBrowser.savedViews`) and `replaceAll` lazily load `schema.ts`
 * with sequence guards so older async completions never overwrite newer writes.
 */
export function PrefsProvider({ initialPrefs, profileId, children }: { initialPrefs: unknown; profileId: string; children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>(() => mergeInitialPrefs(initialPrefs))
  const [saveError, setSaveError] = useState(false)
  const latest = useRef(prefs)
  const schemaRef = useRef<SchemaMod | null>(null)
  const pendingSchemaRef = useRef<Promise<void>>(Promise.resolve())
  const replaceSeqRef = useRef(0)
  const sectionSeqRef = useRef<Partial<Record<PrefsSection, number>>>({})
  const pendingZodRef = useRef<Set<PrefsSection>>(new Set())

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
    w.ggFlushPrefs = async () => {
      // First what is still waiting on a timer, so that it is in the queue that is drained.
      runFlushHooks()
      await pendingSchemaRef.current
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

  const syncCurrentProject = useCallback((id: number | null) => {
    if (latest.current.currentProject === id) return
    const next = { ...latest.current, currentProject: id }
    latest.current = next
    setPrefs(next)
  }, [])

  useEffect(() => {
    const el = document.documentElement
    const style = prefs.appearance.style ?? 'classic'
    const palette = prefs.appearance.tournamentPalette ?? 'gold'
    el.dataset.ggTheme = style
    if (style === 'tournament') {
      el.dataset.ggPalette = palette
    } else {
      delete el.dataset.ggPalette
    }
    el.dataset.density = prefs.density
    const reduce = prefs.motion === 'reduce' || (prefs.motion === 'system' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    el.dataset.motion = reduce ? 'reduce' : 'full'
    void getDesktopBridge()?.rememberAppearance?.({ style, theme: prefs.appearance.theme, palette })?.catch?.(() => undefined)
  }, [prefs.appearance.style, prefs.appearance.theme, prefs.appearance.tournamentPalette, prefs.density, prefs.motion])

  const api = useMemo<PrefsApi>(
    () => ({
      prefs,
      ready: true,
      profileId,
      saveError,
      set: (section, value) => {
        const needsZod = needsZodValidation(section, value)
        const hasPendingZod = pendingZodRef.current.has(section)
        if (!needsZod && !hasPendingZod) {
          sectionSeqRef.current[section] = (sectionSeqRef.current[section] ?? 0) + 1
          commit(setPrefFast(latest.current, section, value))
          return
        }
        const mod = schemaRef.current
        if (mod) {
          sectionSeqRef.current[section] = (sectionSeqRef.current[section] ?? 0) + 1
          pendingZodRef.current.delete(section)
          commit(mod.setPref(latest.current, section, value))
          return
        }
        const replaceSeq = replaceSeqRef.current
        const optimistic = setPrefFast(latest.current, section, value)
        commit(optimistic)
        if (!needsZod && hasPendingZod) {
          // Preserve the in-flight Zod validation for this section (e.g. savedViews) without cancelling it.
          return
        }
        const nextSectionSeq = (sectionSeqRef.current[section] ?? 0) + 1
        sectionSeqRef.current[section] = nextSectionSeq
        pendingZodRef.current.add(section)
        pendingSchemaRef.current = pendingSchemaRef.current.then(() =>
          loadSchema().then((m) => {
            schemaRef.current = m
            if (replaceSeqRef.current !== replaceSeq || sectionSeqRef.current[section] !== nextSectionSeq) return
            pendingZodRef.current.delete(section)
            const parsed = m.parsePrefs(latest.current)
            if (JSON.stringify(parsed) !== JSON.stringify(latest.current)) commit(parsed)
          }),
        )
      },
      reset: (section) => {
        pendingZodRef.current.delete(section)
        sectionSeqRef.current[section] = (sectionSeqRef.current[section] ?? 0) + 1
        commit(resetSectionFast(latest.current, section))
      },
      replaceAll: (raw) => {
        pendingZodRef.current.clear()
        const nextReplaceSeq = replaceSeqRef.current + 1
        replaceSeqRef.current = nextReplaceSeq
        const mod = schemaRef.current
        if (mod) {
          commit(mod.parsePrefs(raw))
          return
        }
        const optimistic = mergeInitialPrefs(raw)
        commit(optimistic)
        pendingSchemaRef.current = pendingSchemaRef.current.then(() =>
          loadSchema().then((m) => {
            schemaRef.current = m
            if (replaceSeqRef.current !== nextReplaceSeq) return
            const parsed = m.parsePrefs(latest.current)
            if (JSON.stringify(parsed) !== JSON.stringify(latest.current)) commit(parsed)
          }),
        )
      },
      setColumns: (columns) => {
        sectionSeqRef.current.columns = (sectionSeqRef.current.columns ?? 0) + 1
        commit({ ...latest.current, columns: cleanColumnMap(columns) })
      },
      syncCurrentProject,
    }),
    [prefs, profileId, saveError, commit, syncCurrentProject],
  )

  const t = prefs.appearance.theme
  return (
    <MantineProvider theme={themeForStyle(prefs.appearance.style)} defaultColorScheme="auto" forceColorScheme={t === 'system' ? undefined : t}>
      <Ctx.Provider value={api}>{children}</Ctx.Provider>
    </MantineProvider>
  )
}
