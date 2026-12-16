'use client'

import '@mantine/spotlight/styles.css'

import { Text } from '@mantine/core'
import { createSpotlight, Spotlight } from '@mantine/spotlight'
import { useRouter } from 'next/navigation'
import React, { useEffect, useMemo, useRef, useState } from 'react'

import { PALETTE_GROUP_ORDER, PALETTE_QUERY_MAX, STATIC_PALETTE_ROUTES, type PaletteGroup, type PaletteHit } from '@/model/palette'
import { cleanPaletteRecentList, PALETTE_RECENTS_PER_PROJECT, type PaletteRecentEntry } from '@/prefs/constants'
import { usePrefs } from '@/prefs/PrefsProvider'
import type { Prefs } from '@/prefs/schema'

import { onProfileChange } from './profileApi'
import { listProjects, selectProject } from './projectSelectActions'
import { announceProjectsChange, onProjectsChange } from './projectView'
import { useModalPause } from './runtimeActivity'

const [paletteStore, paletteControls] = createSpotlight()

/** Search requests wait this long after the last keystroke (none for an empty query). */
export const PALETTE_DEBOUNCE_MS = 120
const RECENT_MAX = PALETTE_RECENTS_PER_PROJECT
const RECENT_GROUPS: ReadonlySet<PaletteGroup> = new Set(['Files', 'Assets', 'Versions', 'Tasks', 'Review queues', 'Milestones'])
// Kept here rather than imported from the prefs schema, so the palette chunk does not pull in zod.
const THEMES = ['light', 'dark', 'system'] as const satisfies readonly Prefs['appearance']['theme'][]
const STYLES = ['classic', 'tournament', 'modern'] as const satisfies readonly Prefs['appearance']['style'][]
const TOURNAMENT_PALETTES = ['gold', 'ice'] as const satisfies readonly Prefs['appearance']['tournamentPalette'][]
const PALETTE_LABELS: Record<Prefs['appearance']['tournamentPalette'], string> = {
  gold: 'Gold (Olive)',
  ice: 'Ice (Blue)',
}
const DENSITIES = ['compact', 'comfortable', 'spacious'] as const satisfies readonly Prefs['density'][]
const recentKey = (projectId: number) => `gg-palette-recent:${projectId}`

const isSafeHref = (href: unknown): href is string => typeof href === 'string' && href.startsWith('/') && !href.startsWith('//') && href.length <= 2048

/** This browser session's list for the project (it keeps each entry's description). Anything unreadable counts as none. */
function readSessionHits(projectId: number): PaletteHit[] {
  try {
    const raw = window.sessionStorage.getItem(recentKey(projectId))
    const list: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(list)) return []
    const out: PaletteHit[] = []
    for (const v of list) {
      if (!v || typeof v !== 'object') continue
      const h = v as Record<string, unknown>
      if (typeof h.id !== 'string' || typeof h.label !== 'string' || !RECENT_GROUPS.has(h.group as PaletteGroup) || !isSafeHref(h.href)) continue
      out.push({ id: h.id, group: h.group as PaletteGroup, label: h.label, href: h.href, ...(typeof h.description === 'string' ? { description: h.description } : {}) })
      if (out.length === RECENT_MAX) break
    }
    return out
  } catch {
    return []
  }
}

/**
 * The project's recently opened palette entries, newest first. `saved` is the list kept in the profile's preferences, which is what
 * survives a restart of the app (the server's port, and so the browser's session storage, changes with every launch); when it has
 * none, this session's storage is read. Anything unreadable counts as none.
 */
export function readRecentHits(projectId: number, saved?: unknown): PaletteHit[] {
  const session = readSessionHits(projectId)
  const fromPrefs = cleanPaletteRecentList(saved)
  if (!fromPrefs.length) return session
  // The preferences keep no descriptions; this session's entries still have theirs.
  return fromPrefs.map((h) => {
    const description = session.find((s) => s.id === h.id)?.description
    return description ? { ...h, description } : h
  })
}

/** What the preferences keep of the entries: no descriptions (a file's names its folder, and a preference holds no paths). */
export const toRecentEntries = (hits: readonly PaletteHit[]): PaletteRecentEntry[] =>
  cleanPaletteRecentList(hits.map((h) => ({ id: h.id, group: h.group, label: h.label, href: h.href })))

/** Puts an opened entry first in the project's recent list (best effort: storage may be full or blocked). */
export function rememberRecentHit(projectId: number, hit: PaletteHit, saved?: unknown): PaletteHit[] {
  const entry: PaletteHit = { id: hit.id, group: hit.group, label: hit.label, href: hit.href, ...(hit.description ? { description: hit.description } : {}) }
  const next = [entry, ...readRecentHits(projectId, saved).filter((h) => h.id !== hit.id)].slice(0, RECENT_MAX)
  try {
    window.sessionStorage.setItem(recentKey(projectId), JSON.stringify(next))
  } catch {
    // Not remembered this time; the palette works the same without it.
  }
  return next
}

function parseHits(body: unknown): PaletteHit[] {
  const hits = (body as { hits?: unknown } | null)?.hits
  if (!Array.isArray(hits)) return []
  return hits.filter((h): h is PaletteHit => !!h && typeof h === 'object' && typeof (h as PaletteHit).id === 'string' && typeof (h as PaletteHit).label === 'string' && isSafeHref((h as PaletteHit).href))
}

interface PaletteItem {
  id: string
  label: string
  description?: string
  keywords?: string[]
  run: () => void
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (next: boolean) => void
}) {
  const router = useRouter()
  const { prefs, set, syncCurrentProject } = usePrefs()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<PaletteHit[]>([])
  const [projects, setProjects] = useState<{ projects: { id: number; name: string }[]; current: number } | null>(null)
  const [recent, setRecent] = useState<PaletteHit[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  const [scopeVersion, setScopeVersion] = useState(0)
  const reqSeq = useRef(0)
  const projectSeq = useRef(0)
  // The saved Recent lists, read when the palette opens and when an entry is opened (not a reason to ask for the projects again).
  const savedRecents = useRef(prefs.paletteRecents)
  useEffect(() => {
    savedRecents.current = prefs.paletteRecents
  }, [prefs.paletteRecents])

  // Pause background indexing/jobs while the command palette dialog is open.
  useModalPause(open)

  useEffect(() => {
    const invalidate = () => {
      reqSeq.current += 1
      projectSeq.current += 1
      setHits([])
      setProjects(null)
      setRecent([])
      setScopeVersion((v) => v + 1)
    }
    const offProjects = onProjectsChange(invalidate)
    const offProfile = onProfileChange(invalidate)
    return () => {
      offProjects()
      offProfile()
    }
  }, [])

  useEffect(() => {
    if (open) paletteControls.open()
    else paletteControls.close()
  }, [open])

  // A failed project switch is reported until the palette closes.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (!open) setNotice(null)
  }

  // The project list feeds "Switch project" and names the project whose recent entries are shown.
  useEffect(() => {
    if (!open) return
    const seq = ++projectSeq.current
    void listProjects().then(
      (d) => {
        if (seq !== projectSeq.current) return
        setProjects(d)
        setRecent(readRecentHits(d.current, savedRecents.current?.[String(d.current)]))
      },
      () => {},
    )
  }, [open, scopeVersion])

  useEffect(() => {
    if (!open) return
    const id = ++reqSeq.current
    const ctrl = new AbortController()
    const q = query.slice(0, PALETTE_QUERY_MAX)
    const timer = window.setTimeout(
      () => {
        fetch(`/runtime/palette?q=${encodeURIComponent(q)}`, { signal: ctrl.signal, cache: 'no-store', headers: { accept: 'application/json' } })
          .then((res) => (res.ok ? res.json() : { hits: [] }))
          .then(
            (body: unknown) => {
              if (reqSeq.current === id) setHits(parseHits(body))
            },
            () => {
              // Aborted by a newer query (ignored) or the server could not answer (no hits).
              if (!ctrl.signal.aborted && reqSeq.current === id) setHits([])
            },
          )
      },
      q.trim() ? PALETTE_DEBOUNCE_MS : 0,
    )
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [open, query, scopeVersion])

  const groups = useMemo<{ group: PaletteGroup; items: PaletteItem[] }[]>(() => {
    const q = query.trim().toLowerCase()
    const matches = (label: string, description?: string, keywords?: string[]) =>
      !q || label.toLowerCase().includes(q) || (description?.toLowerCase().includes(q) ?? false) || (keywords?.some((k) => k.toLowerCase().includes(q)) ?? false)
    const close = () => onOpenChange(false)
    const go = (href: string) => {
      close()
      router.push(href)
    }
    const openHit = (hit: PaletteHit) => {
      if (projects && RECENT_GROUPS.has(hit.group)) {
        const key = String(projects.current)
        const next = rememberRecentHit(projects.current, hit, prefs.paletteRecents?.[key])
        setRecent(next)
        set('paletteRecents', { [key]: toRecentEntries(next) })
      }
      go(hit.href)
    }
    const toItem = (hit: PaletteHit, idPrefix = ''): PaletteItem => ({ id: idPrefix + hit.id, label: hit.label, description: hit.description, keywords: hit.keywords, run: () => openHit(hit) })

    const currentStyle = prefs.appearance.style ?? 'classic'
    const currentPalette = prefs.appearance.tournamentPalette ?? 'gold'
    const commands: PaletteItem[] = [
      ...THEMES.map((theme) => ({
        id: `cmd-theme-${theme}`,
        label: `Theme: ${capitalize(theme)}`,
        description: prefs.appearance.theme === theme ? 'Current' : undefined,
        keywords: ['appearance', 'colour', 'color', 'mode'],
        run: () => {
          set('appearance', { theme })
          close()
        },
      })),
      ...STYLES.map((style) => ({
        id: `cmd-style-${style}`,
        label: `Style: ${capitalize(style)}`,
        description: currentStyle === style ? 'Current' : undefined,
        keywords: ['appearance', 'theme', 'classic', 'tournament', 'unreal', 'ut99', 'metal', 'gold', 'olive', 'ice', 'blue', '2000s', 'installer', 'modern'],
        run: () => {
          set('appearance', { style })
          close()
        },
      })),
      ...TOURNAMENT_PALETTES.map((palette) => ({
        id: `cmd-tournament-palette-${palette}`,
        label: `Tournament Color Set: ${PALETTE_LABELS[palette]}`,
        description: currentStyle === 'tournament' && currentPalette === palette ? 'Current' : undefined,
        keywords: ['appearance', 'tournament', 'unreal', 'ut99', 'gold', 'olive', 'ice', 'blue', 'metal', 'color'],
        run: () => {
          set('appearance', { style: 'tournament', tournamentPalette: palette })
          close()
        },
      })),
      ...DENSITIES.map((density) => ({
        id: `cmd-density-${density}`,
        label: `Density: ${capitalize(density)}`,
        description: prefs.density === density ? 'Current' : undefined,
        keywords: ['spacing', 'rows', 'layout'],
        run: () => {
          set('density', density)
          close()
        },
      })),
      { id: 'cmd-ship-gate', label: 'Build Ship Gate & Readiness', description: 'Inspect level readiness, blockers and export Ship Report', keywords: ['ship', 'gate', 'release', 'readiness', 'report', 'blockers'], run: () => go('/readiness') },
      { id: 'cmd-audits', label: 'Run Audits (Texture, Audio, Naming, Budgets)', description: 'Check hygiene, VRAM, audio clipping, duplicates and naming', keywords: ['audit', 'hygiene', 'vram', 'audio', 'texture', 'duplicates'], run: () => go('/audits') },
      { id: 'cmd-new-task', label: 'New task', description: 'Add a task in the current project', keywords: ['create', 'add', 'todo'], run: () => go('/tasks') },
      { id: 'cmd-setup', label: 'Setup wizard', description: 'Add folders and pick an engine again', keywords: ['onboarding', 'folders', 'start'], run: () => go('/setup?rerun=1') },
    ]
    const pinnedList = prefs.pinnedWork ?? []
    for (const pin of pinnedList) {
      commands.push({
        id: `cmd-pin-${pin.kind}-${pin.id}`,
        label: `Pinned: ${pin.label}`,
        description: `Workbench ${pin.kind}`,
        keywords: ['pinned', 'working on', 'workbench', pin.kind],
        run: () => go(pin.href),
      })
    }
    if (projects && projects.projects.length > 1) {
      for (const p of projects.projects) {
        if (p.id === projects.current) continue
        commands.push({
          id: `cmd-project-${p.id}`,
          label: `Switch project: ${p.name}`,
          keywords: ['project', 'change'],
          run: () => {
            if (switching) return
            setSwitching(true)
            setNotice(null)
            void selectProject(p.id)
              .then((r) => {
                if (!r.ok) return setNotice(r.error)
                syncCurrentProject(p.id)
                announceProjectsChange()
                close()
                router.refresh()
              })
              .catch(() => setNotice('Could not switch project.'))
              .finally(() => setSwitching(false))
          },
        })
      }
    }

    const byGroup = new Map<PaletteGroup, PaletteItem[]>()
    const add = (group: PaletteGroup, items: PaletteItem[]) => {
      if (items.length) byGroup.set(group, [...(byGroup.get(group) ?? []), ...items])
    }
    if (!q) add('Recent', recent.map((h) => toItem(h, 'recent:')))
    for (const h of hits) if (h.group !== 'Recent' && h.group !== 'Commands' && h.group !== 'Navigate') add(h.group, [toItem(h)])
    add('Commands', commands.filter((c) => matches(c.label, undefined, c.keywords)))
    add(
      'Navigate',
      STATIC_PALETTE_ROUTES.filter((r) => matches(r.label, r.description, r.keywords)).map((r) => ({ ...toItem(r), run: () => go(r.href) })),
    )
    return PALETTE_GROUP_ORDER.filter((g) => byGroup.has(g)).map((g) => ({ group: g, items: byGroup.get(g)! }))
  }, [hits, query, recent, projects, prefs.appearance.theme, prefs.appearance.style, prefs.appearance.tournamentPalette, prefs.density, prefs.paletteRecents, prefs.pinnedWork, switching, set, syncCurrentProject, router, onOpenChange])

  return (
    <Spotlight.Root
      store={paletteStore}
      data-testid="command-palette"
      query={query}
      onQueryChange={setQuery}
      onSpotlightClose={() => onOpenChange(false)}
      closeOnActionTrigger={false}
      shortcut={null}
    >
      <Spotlight.Search placeholder="Jump to file, asset, task, review queue, command, or page..." aria-label="Command palette search" />
      {groups.length > 0 ? (
        <Spotlight.ActionsList>
          {groups.map(({ group, items }) => (
            <Spotlight.ActionsGroup key={group} label={group}>
              {items.map((item) => (
                <Spotlight.Action key={item.id} label={item.label} description={item.description} onClick={item.run} />
              ))}
            </Spotlight.ActionsGroup>
          ))}
        </Spotlight.ActionsList>
      ) : (
        <Spotlight.Empty>No matching files, assets, versions, tasks, queues, commands, or pages.</Spotlight.Empty>
      )}
      {notice ? (
        <Spotlight.Footer>
          <Text size="sm" c="red" role="alert" data-testid="command-palette-error">
            {notice}
          </Text>
        </Spotlight.Footer>
      ) : null}
    </Spotlight.Root>
  )
}
