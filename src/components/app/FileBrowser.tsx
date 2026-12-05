'use client'

import { Button, Checkbox, Group, NativeSelect, SegmentedControl, Stack, Text, TextInput } from '@mantine/core'
import { useDebouncedValue, useElementSize } from '@mantine/hooks'
import { useVirtualizer } from '@tanstack/react-virtual'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'
import { GROUP_BYS, GROUP_LABEL, fileViews, readFilter, readGroupBy, sameFilter, taskViews, writeFilter } from '@/prefs/filterState'
import type { GroupBy } from '@/prefs/filterState'
import type { FilterGroup, SavedView } from '@/prefs/filterState'
import { SORT_KEYS } from '@/prefs/schema'

import { browserInvalidate, browserQuery, browserTree } from './browserActions'
import type { BrowserGroup, BrowserPage, BrowserQuery, TreeDir } from './browserActions'
import { GridColumnHandle, useGridColumns } from './ColumnResizer'
import { FilterBar } from './FilterBar'
import { HighlightBadge } from './HighlightBadge'
import { PublishBadge, ReviewBadge } from './ReviewBadge'
import { SavedViews } from './SavedViews'
import { useListMemory } from './BackLink'
import { consumeRestore, rememberList } from './listMemory'
import { SelectionBar } from './SelectionBar'
import { SplitPane } from './SplitPane'
import type { FileKind } from '@/lib/fileKind'
import { TypeIcon } from './TypeIcon'
import { FolderTree } from './FolderTree'
import { FileNamingBadge } from './NamingBadge'
import { TagChips } from './TagChips'
import { Tip } from './Tip'
import { useVisibleFiles } from './runtimeActivity'
import { useRuntimeEvents } from './useRuntimeEvents'

type Row = BrowserPage['rows'][number]

const PAGE = 60
const SORT_LABELS: Record<(typeof SORT_KEYS)[number], string> = { name: 'Name', relPath: 'Path', size: 'Size', assetType: 'Type', mtimeMs: 'Modified' }
const ROW_H = { compact: 28, comfortable: 36, spacious: 44 } as const
const LIST_COLS = '24px 36px minmax(160px,2fr) minmax(120px,3fr) 90px 90px minmax(240px,3fr)'
const LEAD_COLS = '24px 36px'
/** The track list once the user has dragged a column edge: fr widths, none below 48px. */
const listCols = (w: number[] | null) => (w ? `${LEAD_COLS} ${w.map((x) => `minmax(48px,${x.toFixed(1)}fr)`).join(' ')}` : LIST_COLS)
/** Space at both sides of the header and every row, so checkboxes and group arrows do not touch the list's edge. */
const EDGE = { paddingInline: 10, boxSizing: 'border-box' } as const
const CHECK_STYLE: React.CSSProperties = { width: 20, height: 20, margin: 2, cursor: 'pointer' }

export function formatSize(n: number, mode: 'iec' | 'si'): string {
  const base = mode === 'iec' ? 1024 : 1000
  const units = mode === 'iec' ? ['B', 'KiB', 'MiB', 'GiB', 'TiB'] : ['B', 'kB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= base && i < units.length - 1) {
    v /= base
    i++
  }
  return `${i === 0 ? v : v.toFixed(1)} ${units[i]}`
}

/** Thumbnail from /files/:id/thumbnail; a text placeholder until the route exists or when it fails. */
function Thumb({ id, ext, size, type, name, hint }: { id: number; ext: string; size: number; type: string; name: string; hint?: FileKind }) {
  const [failed, setFailed] = useState(false)
  const box: React.CSSProperties = { width: size, height: size, flex: `0 0 ${size}px`, display: 'grid', placeItems: 'center', background: 'var(--mantine-color-default-hover)', overflow: 'hidden', borderRadius: 4 }
  return (
    <div style={box} aria-hidden="true">
      {failed ? (
        size >= 64 ? (
          <span style={{ display: 'grid', placeItems: 'center', gap: 4 }}>
            <TypeIcon type={type} name={name} hint={hint} size={Math.round(size / 2)} />
            <span style={{ fontSize: 12, opacity: 0.8 }}>{ext ? ext.replace(/^\./, '').toUpperCase() : 'FILE'}</span>
          </span>
        ) : (
          <TypeIcon type={type} name={name} hint={hint} size={size} />
        )
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- local thumbnail route; next/image would try to optimise it
        <img src={`/files/${id}/thumbnail`} alt="" loading="lazy" width={size} height={size} style={{ objectFit: 'contain', width: '100%', height: '100%' }} onError={() => setFailed(true)} />
      )}
    </div>
  )
}

export function FileBrowser() {
  const router = useRouter()
  const sp = useSearchParams()
  const { prefs, set } = usePrefs()
  const fb = prefs.fileBrowser
  const rowH = ROW_H[prefs.density]

  const [q, setQ] = useState(sp.get('q') ?? '')
  // Folder and stacked filters live in the URL, so a reload (or a saved view) restores them.
  const folder = sp.get('folder') ?? ''
  const group = useMemo<FilterGroup>(() => readFilter(new URLSearchParams(sp.toString())), [sp])
  const activeView = sp.get('view')
  const groupBy: GroupBy = readGroupBy(sp)
  const urlWith = useCallback(
    (mutate: (p: URLSearchParams) => void) => {
      const p = new URLSearchParams(sp.toString())
      mutate(p)
      const qs = p.toString()
      router.replace(qs ? `/files?${qs}` : '/files', { scroll: false })
    },
    [router, sp],
  )
  // Old links used ?tag=, ?type= and ?status= (the removed inputs). They become filter chips.
  useEffect(() => {
    const p = new URLSearchParams(sp.toString())
    const g = readFilter(p)
    let changed = false
    for (const [param, field] of [['tag', 'tag'], ['type', 'type'], ['status', 'status']] as const) {
      const v = p.get(param)?.trim()
      if (v === undefined) continue
      if (v && !g.clauses.some((c) => c.field === field && c.op === 'is' && c.value === v)) g.clauses.push({ field, op: 'is', value: v.slice(0, 200) })
      p.delete(param)
      changed = true
    }
    if (!changed) return
    writeFilter(p, g)
    const qs = p.toString()
    router.replace(qs ? `/files?${qs}` : '/files', { scroll: false })
  }, [sp, router])
  const setFolder = (f: string) => urlWith((p) => { if (f) p.set('folder', f); else p.delete('folder'); p.delete('view') })
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [groups, setGroups] = useState<BrowserGroup[] | undefined>(undefined)
  const setGroupBy = (g: GroupBy) => {
    setCollapsed([])
    urlWith((p) => {
      if (g !== 'none') p.set('group', g)
      else p.delete('group')
      p.delete('view')
    })
  }
  const setGroup = (g: FilterGroup) => urlWith((p) => { writeFilter(p, g); p.delete('view') })
  const [dq] = useDebouncedValue(q, 250)
  // What the list showed last is remembered for this window: Back to files and the sidebar's link return to it.
  const { scope } = useListMemory('/files')
  // The search text is part of the URL too (replace, not a new history entry), so a reload, a link and the memory keep it.
  const lastUrlQ = useRef(sp.get('q') ?? '')
  useEffect(() => {
    const inUrl = sp.get('q') ?? ''
    if (inUrl !== lastUrlQ.current) {
      // Changed by the URL itself (Back, a link): the box follows it.
      lastUrlQ.current = inUrl
      setQ(inUrl)
      return
    }
    if (dq === inUrl) return
    lastUrlQ.current = dq
    urlWith((p) => {
      if (dq) p.set('q', dq)
      else p.delete('q')
      p.delete('view')
    })
    // urlWith changes with the URL; this runs when the typed text settles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dq, sp])

  const [total, setTotal] = useState<number | null>(null)
  const [engineHidden, setEngineHidden] = useState(0)
  const [selected, setSelected] = useState<number[]>([])
  const [tree, setTree] = useState<{ sources: { id: string; name: string; count: number }[]; dirs: TreeDir[]; gameMaker: boolean }>({ sources: [], dirs: [], gameMaker: false })
  const [error, setError] = useState(false)
  const [active, setActive] = useState(0)
  const colW = useGridColumns('files-list', 5)
  const headerRef = useRef<HTMLDivElement>(null)
  const measureCols = () => [...(headerRef.current?.children ?? [])].slice(2).map((c) => c.getBoundingClientRect().width)
  const [, bump] = useReducer((n: number) => n + 1, 0)

  const pages = useRef(new Map<number, Row[]>())
  const asked = useRef(new Set<number>())
  const gen = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)
  const { ref: sizeRef, width } = useElementSize()

  const query = useCallback(
    (page: number): BrowserQuery => ({ q: dq, folder, sortKey: fb.sortKey, sortDir: fb.sortDir, filters: group, groupBy, collapsed, highlights: prefs.highlights, showEngine: fb.showEngineFiles, gmIde: fb.gmIdeFolders, offset: page * PAGE, limit: PAGE }),
    [dq, folder, group, groupBy, collapsed, prefs.highlights, fb.sortKey, fb.sortDir, fb.showEngineFiles, fb.gmIdeFolders],
  )

  const fetchPage = useCallback(
    async (page: number) => {
      if (asked.current.has(page)) return
      asked.current.add(page)
      const g = gen.current
      try {
        const res = await browserQuery(query(page))
        if (g !== gen.current) return
        pages.current.set(page, res.rows)
        setTotal(res.total)
        setEngineHidden(res.engineHidden)
        setGroups(res.groups)
        setError(false)
        bump()
      } catch {
        if (g === gen.current) {
          asked.current.delete(page)
          setError(true)
        }
      }
    },
    [query],
  )

  const refresh = useCallback(() => {
    gen.current++
    pages.current = new Map()
    asked.current = new Set()
    setActive(0)
    void fetchPage(0)
    void browserTree({ showEngine: fb.showEngineFiles, gmIde: fb.gmIdeFolders }).then(setTree).catch(() => undefined)
  }, [fetchPage, fb.showEngineFiles, fb.gmIdeFolders])

  // Live updates (B7): file events refresh the list after a short quiet period, so a burst is one refresh.
  const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useRuntimeEvents((e) => {
    if (e.name === 'sourceStatus') return
    if (liveTimer.current) clearTimeout(liveTimer.current)
    liveTimer.current = setTimeout(() => {
      void browserInvalidate().then(() => {
        gen.current++
        pages.current = new Map()
        asked.current = new Set()
        void fetchPage(0)
        void browserTree({ showEngine: fb.showEngineFiles, gmIde: fb.gmIdeFolders }).then(setTree).catch(() => undefined)
        bump()
      })
    }, 750)
  })
  useEffect(
    () => () => {
      if (liveTimer.current) clearTimeout(liveTimer.current)
    },
    [],
  )

  // New filters or sort: start over.
  useEffect(() => {
    refresh()
  }, [refresh])

  const cols = fb.layout === 'grid' ? Math.max(1, Math.floor((width || 800) / (fb.thumbSize + 16))) : 1
  const itemSize = fb.layout === 'grid' ? fb.thumbSize + 64 : rowH

  // The virtual list is a list of entries: a group header, or a run of up to `cols` files. File numbers
  // (f) count only the files that are shown, so a collapsed group takes up just its header.
  type Entry = { h: number } | { f: number; n: number }
  const grouped = groupBy !== 'none' && groups !== undefined
  const entries = useMemo<Entry[] | null>(() => {
    if (!grouped || !groups) return null
    const out: Entry[] = []
    let off = 0
    groups.forEach((g, gi) => {
      out.push({ h: gi })
      if (g.collapsed) return
      for (let i = 0; i < g.count; i += cols) out.push({ f: off + i, n: Math.min(cols, g.count - i) })
      off += g.count
    })
    return out
  }, [grouped, groups, cols])
  const entryAt = (i: number): Entry => entries?.[i] ?? { f: i * cols, n: Math.min(cols, Math.max(0, (total ?? 0) - i * cols)) }
  const count = total === null ? 0 : entries ? entries.length : fb.layout === 'grid' ? Math.ceil(total / cols) : total
  const HEADER_H = 40

  const virt = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => (entries && entries[i] && 'h' in entries[i] ? HEADER_H : itemSize),
    overscan: 6,
  })
  useEffect(() => {
    virt.measure()
  }, [virt, itemSize, cols, entries])

  const items = virt.getVirtualItems()
  useEffect(() => {
    for (const it of items) {
      const e = entries ? entries[it.index] : { f: it.index * cols, n: cols }
      if (!e || 'h' in e) continue
      const last = Math.min((total ?? 1) - 1, e.f + e.n - 1)
      for (const p of new Set([Math.floor(e.f / PAGE), Math.floor(Math.max(e.f, last) / PAGE)])) void fetchPage(p)
    }
  }, [items, entries, cols, total, fetchPage])

  /** The virtual row that shows file number i. */
  const rowOfFile = (i: number): number => (entries ? Math.max(0, entries.findIndex((e) => 'f' in e && i >= e.f && i < e.f + e.n)) : Math.floor(i / cols))
  /** The group a shown file number belongs to (shown files only, in group order). */
  const groupOfFile = (i: number): BrowserGroup | undefined => {
    let off = 0
    for (const g of groups ?? []) {
      if (g.collapsed) continue
      if (i < off + g.count) return g
      off += g.count
    }
    return undefined
  }
  const toggleGroup = (key: string) => setCollapsed((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]))

  const restored = useRef(false)
  useEffect(() => {
    if (restored.current || total === null) return
    restored.current = true
    const mem = consumeRestore('/files', scope)
    if (!mem) return
    const area = scroller.current
    if (area && mem.scroll) area.scrollTop = mem.scroll
    // The row is found among the pages loaded once the list has drawn at that place; keyboard focus goes to it.
    const focusRow = () => {
      if (mem.openedId === undefined) return
      for (const [page, rows] of pages.current) {
        const at = rows.findIndex((r) => r.id === mem.openedId)
        if (at >= 0) {
          setActive(page * PAGE + at)
          area?.focus({ preventScroll: true })
          return
        }
      }
    }
    for (const ms of [150, 500, 1200]) setTimeout(focusRow, ms)
  }, [total, scope])

  const rowAt = (i: number): Row | undefined => pages.current.get(Math.floor(i / PAGE))?.[i % PAGE]

  const visibleIds =
    total === null
      ? null
      : items.flatMap((it) => {
          const e = entryAt(it.index)
          return 'h' in e ? [] : Array.from({ length: e.n }, (_, c) => rowAt(e.f + c)?.id).filter((x): x is number => x !== undefined)
        })
  useVisibleFiles(visibleIds)

  /** A file is opened from the list: where the list was, and which row, for Back to files. */
  const opened = (id: number) => rememberList('/files', scope, { search: sp.toString() ? `?${sp.toString()}` : '', openedId: id, scroll: scroller.current?.scrollTop ?? 0 })

  const toggle = (id: number) => setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))

  const move = (to: number) => {
    if (total === null || total === 0) return
    const next = Math.max(0, Math.min(total - 1, to))
    setActive(next)
    virt.scrollToIndex(rowOfFile(next), { align: 'auto' })
  }
  const onKey = (e: React.KeyboardEvent) => {
    // Keys pressed on a button, checkbox or link inside the list belong to that control (a group header, a file checkbox).
    if (e.target !== e.currentTarget) return
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 300) / itemSize)) * cols
    switch (e.key) {
      case 'ArrowDown':
        move(active + cols)
        break
      case 'ArrowUp':
        move(active - cols)
        break
      case 'ArrowRight':
        if (cols > 1) move(active + 1)
        else return
        break
      case 'ArrowLeft':
        if (cols > 1) move(active - 1)
        else if (grouped) {
          // In a grouped list, Left collapses the group of the active file.
          const g = groupOfFile(active)
          if (g) toggleGroup(g.key)
        } else return
        break
      case 'PageDown':
        move(active + page)
        break
      case 'PageUp':
        move(active - page)
        break
      case 'Home':
        move(0)
        break
      case 'End':
        move((total ?? 1) - 1)
        break
      case ' ': {
        const r = rowAt(active)
        if (r) toggle(r.id)
        break
      }
      case 'Enter': {
        const r = rowAt(active)
        if (r) {
          opened(r.id)
          router.push(`/files/${r.id}`)
        }
        break
      }
      default:
        return
    }
    e.preventDefault()
  }

  const activeRow = rowAt(active)
  const sizeMode = prefs.units.fileSize

  const renderRow = (r: Row | undefined, i: number, thumb: number, card: boolean) => {
    const isActive = i === active
    const common = { id: `fb-row-${i}`, 'aria-selected': isActive, 'data-active': isActive || undefined }
    if (!r) {
      return (
        <div key={i} role={card ? 'gridcell' : 'row'} aria-busy="true" {...common} style={{ height: card ? thumb + 56 : rowH, opacity: 0.5 }}>
          Loading&hellip;
        </div>
      )
    }
    const outline = isActive ? '2px solid var(--mantine-primary-color-filled)' : '2px solid transparent'
    if (card) {
      return (
        <div key={r.id} role="gridcell" data-testid="file-row" data-file-id={r.id} {...common} style={{ width: thumb + 8, outline, borderRadius: 6, padding: 4, background: 'var(--gg-card)', border: '1px solid var(--mantine-color-default-border)', boxSizing: 'content-box' }}>
          <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <input type="checkbox" style={CHECK_STYLE} data-testid="file-select" aria-label={`Select ${r.name}`} checked={selected.includes(r.id)} onChange={() => toggle(r.id)} />
            <span className="gg-sr">Select</span>
          </label>
          <Thumb id={r.id} ext={r.ext} type={r.assetType} name={r.name} hint={r.kindHint} size={thumb} />
          <Link className="gg-link" href={`/files/${r.id}`} onClick={() => opened(r.id)} data-testid="file-link" tabIndex={-1} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {r.name}
          </Link>
          <Text size="xs" c="dimmed" title={r.typeLabel ? `${r.assetType} · ${r.typeLabel}` : undefined} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {r.typeLabel ?? r.assetType} &middot; {formatSize(r.size, sizeMode)}
            {r.status !== 'present' ? ` · ${r.status}` : ''}
          </Text>
          <Group gap={4}>
            {r.highlight ? <HighlightBadge h={r.highlight} /> : null}
            {r.review ? <ReviewBadge status={r.review.status} testId="file-review-badge" /> : null}
          <FileNamingBadge tags={r.tags} />
            {r.publish ? <PublishBadge state={r.publish} /> : null}
          </Group>
        </div>
      )
    }
    return (
      <div
        key={r.id}
        role="row"
        data-testid="file-row"
        data-file-id={r.id}
        {...common}
        style={{ ...EDGE, display: 'grid', gridTemplateColumns: listCols(colW.widths), gap: 'var(--gg-gap)', alignItems: 'center', height: rowH, outline, outlineOffset: -2 }}
      >
        <span role="gridcell">
          <input type="checkbox" style={CHECK_STYLE} data-testid="file-select" aria-label={`Select ${r.name}`} checked={selected.includes(r.id)} onChange={() => toggle(r.id)} />
        </span>
        <span role="gridcell">
          <Thumb id={r.id} ext={r.ext} type={r.assetType} name={r.name} hint={r.kindHint} size={Math.min(32, rowH - 4)} />
        </span>
        <span role="gridcell" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          <Link className="gg-link" href={`/files/${r.id}`} onClick={() => opened(r.id)} data-testid="file-link" tabIndex={-1}>
            {r.name}
          </Link>
          {r.status !== 'present' ? <Text span size="xs"> ({r.status})</Text> : null}
        </span>
        <span role="gridcell" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {r.relPath}
        </span>
        <span role="gridcell" style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }} title={r.typeLabel ? `${r.assetType} · ${r.typeLabel}` : undefined}>
          <TypeIcon type={r.assetType} name={r.name} hint={r.kindHint} size={16} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.typeLabel ?? r.assetType}</span>
        </span>
        <span role="gridcell">{formatSize(r.size, sizeMode)}</span>
        <span role="gridcell" style={{ overflow: 'hidden', display: 'flex', flexWrap: 'nowrap', minWidth: 0, gap: 4, alignItems: 'center', height: '100%' }}>
          {r.highlight ? <HighlightBadge h={r.highlight} /> : null}
          {r.review ? <ReviewBadge status={r.review.status} testId="file-review-badge" /> : null}
          <FileNamingBadge tags={r.tags} />
          {r.publish ? <PublishBadge state={r.publish} /> : null}
          <TagChips tags={r.tags} max={2} />
        </span>
      </div>
    )
  }

  const listArea = (
    <div ref={sizeRef} style={{ height: '100%', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      {fb.layout === 'list' ? (
        <div role="toolbar" aria-label="Sort the list by column" data-testid="files-header" ref={headerRef} style={{ ...EDGE, display: 'grid', gridTemplateColumns: listCols(colW.widths), gap: 'var(--gg-gap)', alignItems: 'center', height: 32, overflow: 'hidden', scrollbarGutter: 'stable', borderBottom: '1px solid var(--mantine-color-default-border)' }}>
          <span />
          <span />
          {(
            [
              ['name', 'Name'],
              ['relPath', 'Path'],
              ['assetType', 'Type'],
              ['size', 'Size'],
            ] as const
          ).map(([key, text], col) => {
            const on = fb.sortKey === key
            return (
              <div key={key} style={{ position: 'relative', minWidth: 0 }}>
              <button
                type="button"
                data-testid={`sort-${key}`}
                aria-label={`Sort by ${text}${on ? `, now ${fb.sortDir === 'asc' ? 'ascending' : 'descending'}` : ''}`}
                onClick={() => set('fileBrowser', on ? { sortDir: fb.sortDir === 'asc' ? 'desc' : 'asc' } : { sortKey: key, sortDir: 'asc' })}
                style={{ all: 'unset', cursor: 'pointer', fontWeight: 600, fontSize: 13, minHeight: 24, display: 'flex', alignItems: 'center', gap: 4, outlineOffset: 2 }}
              >
                {text}
                {on ? <span aria-hidden="true">{fb.sortDir === 'asc' ? '\u25B2' : '\u25BC'}</span> : null}
              </button>
              <GridColumnHandle index={col} label={text} measure={measureCols} widths={colW.widths} onPreview={colW.preview} onCommit={colW.commit} />
              </div>
            )
          })}
          <span style={{ fontWeight: 600, fontSize: 13 }}>Review and tags</span>
        </div>
      ) : null}
      <div
        ref={scroller}
        role="grid"
        tabIndex={0}
        aria-label="Files"
        aria-rowcount={count}
        aria-activedescendant={total ? `fb-row-${active}` : undefined}
        data-testid="files-table"
        onKeyDown={onKey}
        style={{ flex: 1, minHeight: 240, overflow: 'auto', position: 'relative', scrollbarGutter: 'stable' }}
      >
        {total === 0 ? (
          <Stack p="md" gap="xs" data-testid="files-empty">
            <Text>No files match.</Text>
            {q || group.clauses.length > 0 || folder || groupBy !== 'none' ? (
              <Button variant="default" size="compact-md" w="fit-content" data-testid="files-clear-filters" onClick={() => { setQ(''); urlWith((p) => { for (const k of ['c', 'mode', 'folder', 'group', 'view', 'q']) p.delete(k) }) }}>
                Clear search and filters
              </Button>
            ) : (
              <Text size="sm" c="dimmed">
                Add a folder on the Sources page to see its files here.
              </Text>
            )}
          </Stack>
        ) : null}
        <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
          {items.map((it) => {
            const e = entryAt(it.index)
            const box: React.CSSProperties = { position: 'absolute', top: 0, left: 0, right: 0, height: it.size, transform: `translateY(${it.start}px)`, display: fb.layout === 'grid' ? 'flex' : 'block', gap: 8 }
            if ('h' in e) {
              const g = groups![e.h]
              return (
                <div key={it.key} role="row" aria-rowindex={it.index + 1} data-testid="group-header" data-group={g.label} aria-expanded={!g.collapsed} data-collapsed={g.collapsed ? 'true' : 'false'} style={{ ...box, ...EDGE, display: 'flex', alignItems: 'center', background: 'var(--mantine-color-default-hover)', borderBottom: '1px solid var(--mantine-color-default-border)' }}>
                  <span role="gridcell" style={{ display: 'contents' }}>
                    <Button size="compact-sm" variant="subtle" data-testid="group-toggle" aria-expanded={!g.collapsed} aria-label={`${g.label}, ${g.count} file${g.count === 1 ? '' : 's'}, ${g.collapsed ? 'collapsed' : 'expanded'}`} onClick={() => toggleGroup(g.key)}>
                      <span aria-hidden="true">{g.collapsed ? '\u25B8' : '\u25BE'}</span>&nbsp;{g.label}&nbsp;<span data-testid="group-count">({g.count})</span>
                    </Button>
                  </span>
                </div>
              )
            }
            return (
              <div key={it.key} role={fb.layout === 'grid' ? 'row' : 'presentation'} aria-rowindex={it.index + 1} style={fb.layout === 'grid' ? { ...box, ...EDGE } : box}>
                {fb.layout === 'grid'
                  ? Array.from({ length: e.n }, (_, c) => e.f + c).map((i) => renderRow(rowAt(i), i, fb.thumbSize, true))
                  : renderRow(rowAt(e.f), e.f, 24, false)}
              </div>
            )
          })}
        </div>
      </div>
      <Text size="xs" c="dimmed" mt={4}>
        Arrow keys move, Space selects, Enter opens{grouped ? ', Left collapses the group' : ''}{activeRow ? `: ${activeRow.name}` : ''}.
      </Text>
    </div>
  )

  return (
    <div>
      <Group align="flex-end" gap="sm" mb="sm" role="search" aria-label="Filter files">
        <TextInput label="Search" aria-label="Search by name or path" data-testid="files-filter-q" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
        <NativeSelect label="Sort by" value={fb.sortKey} onChange={(e) => set('fileBrowser', { sortKey: e.currentTarget.value as (typeof SORT_KEYS)[number] })} data={SORT_KEYS.map((k) => ({ value: k, label: SORT_LABELS[k] }))} />
        <Tip label="Reverse the sort order">
          <Button variant="default" onClick={() => set('fileBrowser', { sortDir: fb.sortDir === 'asc' ? 'desc' : 'asc' })} aria-label={`Sort order: ${fb.sortDir === 'asc' ? 'ascending' : 'descending'}. Activate to reverse`}>
            {fb.sortDir === 'asc' ? 'A to Z' : 'Z to A'}
          </Button>
        </Tip>
        <SegmentedControl aria-label="Layout" data-testid="files-layout" value={fb.layout} onChange={(v) => set('fileBrowser', { layout: v as 'grid' | 'list' })} data={[{ value: 'list', label: 'List' }, { value: 'grid', label: 'Grid' }]} />
        <NativeSelect label="Group by" data-testid="group-by" value={groupBy} onChange={(e) => setGroupBy(e.currentTarget.value as GroupBy)} data={GROUP_BYS.map((g) => ({ value: g, label: GROUP_LABEL[g] }))} />
        {grouped ? (
          <>
            <Button variant="default" onClick={() => setCollapsed((groups ?? []).map((g) => g.key))} data-testid="group-collapse-all">
              Collapse all
            </Button>
            <Button variant="default" onClick={() => setCollapsed([])} data-testid="group-expand-all">
              Expand all
            </Button>
          </>
        ) : null}
        <SavedViews
          views={fileViews(fb.savedViews)}
          otherCount={taskViews(fb.savedViews).length}
          activeId={activeView && fileViews(fb.savedViews).some((v) => v.id === activeView && sameFilter(group, v.filters)) ? activeView : null}
          snapshot={() => ({ layout: fb.layout, sort: { key: fb.sortKey, dir: fb.sortDir }, filters: group, folder: folder || undefined, gmIde: folder && fb.gmIdeFolders ? true : undefined, groupBy: groupBy !== 'none' ? groupBy : undefined })}
          onChange={(next) => set('fileBrowser', { savedViews: [...next, ...taskViews(fb.savedViews)] })}
          onApply={(v: SavedView) => {
            // A folder only means something in the tree it was picked in: views saved before the IDE tree are on disk.
            set('fileBrowser', { layout: v.layout, sortKey: v.sort.key, sortDir: v.sort.dir, ...(v.folder ? { gmIdeFolders: v.gmIde === true } : {}) })
            urlWith((p) => {
              writeFilter(p, v.filters)
              if (v.folder) p.set('folder', v.folder)
              else p.delete('folder')
              if (v.groupBy && v.groupBy !== 'none') p.set('group', v.groupBy)
              else p.delete('group')
              p.set('view', v.id)
            })
          }}
        />
        <Tip label="Files the engine writes by itself, such as Godot .import and .uid, Unity .meta, and GameMaker leftovers and sprite images (a sprite shows its own images). Hidden, not removed.">
          <Checkbox
            size="sm"
            label="Show engine files"
            data-testid="files-show-engine"
            checked={fb.showEngineFiles}
            onChange={(e) => set('fileBrowser', { showEngineFiles: e.currentTarget.checked })}
          />
        </Tip>
        {tree.gameMaker ? (
          <Tip label="List GameMaker resources in the folders of GameMaker's own IDE (as in the project). Turn off to list them where they are on disk.">
            <Checkbox
              size="sm"
              label="GameMaker IDE folders"
              data-testid="files-gm-ide"
              checked={fb.gmIdeFolders}
              onChange={(e) => {
                set('fileBrowser', { gmIdeFolders: e.currentTarget.checked })
                if (folder) setFolder('') // a folder of one tree means nothing in the other
              }}
            />
          </Tip>
        ) : null}
        <Tip label="Reload the list now. It also updates when files change on disk.">
          <Button variant="default" onClick={refresh} data-testid="files-refresh">
            Refresh
          </Button>
        </Tip>
      </Group>

      <FilterBar group={group} onChange={setGroup} ignored={Math.max(0, sp.getAll('c').length - group.clauses.length)} />
      <SelectionBar selected={selected} onClear={() => setSelected([])} />

      <Text size="sm" role="status" aria-live="polite" data-testid="files-count" mb="xs">
        {error ? 'Could not load files.' : total === null ? 'Loading files…' : `${total} file${total === 1 ? '' : 's'}`}
        {folder ? ' in the selected folder' : ''}. Code files are not listed.
      </Text>
      <Group gap="xs" mb="xs" align="center" data-testid="files-engine">
        {!fb.showEngineFiles && engineHidden > 0 ? (
          <Group gap={4} role="status" data-testid="files-engine-hidden" data-count={engineHidden}>
            <Text size="sm">
              {engineHidden.toLocaleString('en-US')} engine file{engineHidden === 1 ? '' : 's'} hidden ·
            </Text>
            <Button variant="subtle" size="compact-sm" data-testid="files-engine-show" onClick={() => set('fileBrowser', { showEngineFiles: true })}>
              Show
            </Button>
          </Group>
        ) : null}
      </Group>

      <div style={{ height: 'calc(100vh - 245px)', minHeight: 360 }}>
        {fb.showTree ? (
          <SplitPane region="tree" side="left" label="Folders" height="100%" sideChildren={<FolderTree sources={tree.sources} dirs={tree.dirs} selected={folder} onSelect={setFolder} />}>
            {listArea}
          </SplitPane>
        ) : (
          listArea
        )}
      </div>
    </div>
  )
}
