'use client'

import { Button, Group, NativeSelect, SegmentedControl, Switch, Text, TextInput } from '@mantine/core'
import { useDebouncedValue, useElementSize } from '@mantine/hooks'
import { useVirtualizer } from '@tanstack/react-virtual'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'
import { readFilter, sameFilter, writeFilter } from '@/prefs/filterState'
import type { FilterGroup, SavedView } from '@/prefs/filterState'
import { SORT_KEYS } from '@/prefs/schema'

import { browserInvalidate, browserQuery, browserTree } from './browserActions'
import type { BrowserPage, BrowserQuery, TreeDir } from './browserActions'
import { FilterBar } from './FilterBar'
import { PublishBadge, ReviewBadge } from './ReviewBadge'
import { SavedViews } from './SavedViews'
import { SelectionBar } from './SelectionBar'
import { FolderTree } from './FolderTree'
import { TagChips } from './TagChips'
import { useVisibleFiles } from './runtimeActivity'
import { useRuntimeEvents } from './useRuntimeEvents'

type Row = BrowserPage['rows'][number]

const PAGE = 60
const SORT_LABELS: Record<(typeof SORT_KEYS)[number], string> = { name: 'Name', relPath: 'Path', size: 'Size', assetType: 'Type', mtimeMs: 'Modified' }
const ROW_H = { compact: 28, comfortable: 36, spacious: 44 } as const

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
function Thumb({ id, ext, size }: { id: number; ext: string; size: number }) {
  const [failed, setFailed] = useState(false)
  const box: React.CSSProperties = { width: size, height: size, flex: `0 0 ${size}px`, display: 'grid', placeItems: 'center', background: 'var(--mantine-color-default-hover)', overflow: 'hidden', borderRadius: 4 }
  return (
    <div style={box} aria-hidden="true">
      {failed ? (
        <span style={{ fontSize: Math.max(10, size / 5), opacity: 0.7 }}>{ext ? ext.replace(/^\./, '').toUpperCase() : 'FILE'}</span>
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
  const setGroup = (g: FilterGroup) => urlWith((p) => { writeFilter(p, g); p.delete('view') })
  const [dq] = useDebouncedValue(q, 250)

  const [total, setTotal] = useState<number | null>(null)
  const [selected, setSelected] = useState<number[]>([])
  const [tree, setTree] = useState<{ sources: { id: string; name: string; count: number }[]; dirs: TreeDir[] }>({ sources: [], dirs: [] })
  const [error, setError] = useState(false)
  const [active, setActive] = useState(0)
  const [, bump] = useReducer((n: number) => n + 1, 0)

  const pages = useRef(new Map<number, Row[]>())
  const asked = useRef(new Set<number>())
  const gen = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)
  const { ref: sizeRef, width } = useElementSize()

  const query = useCallback(
    (page: number): BrowserQuery => ({ q: dq, folder, sortKey: fb.sortKey, sortDir: fb.sortDir, filters: group, offset: page * PAGE, limit: PAGE }),
    [dq, folder, group, fb.sortKey, fb.sortDir],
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
    void browserTree().then(setTree).catch(() => undefined)
  }, [fetchPage])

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
        void browserTree().then(setTree).catch(() => undefined)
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
  const count = total === null ? 0 : fb.layout === 'grid' ? Math.ceil(total / cols) : total
  const itemSize = fb.layout === 'grid' ? fb.thumbSize + 64 : rowH

  const virt = useVirtualizer({ count, getScrollElement: () => scroller.current, estimateSize: () => itemSize, overscan: 6 })
  useEffect(() => {
    virt.measure()
  }, [virt, itemSize, cols])

  const items = virt.getVirtualItems()
  useEffect(() => {
    for (const it of items) {
      const first = it.index * cols
      const last = Math.min((total ?? 1) - 1, first + cols - 1)
      for (const p of new Set([Math.floor(first / PAGE), Math.floor(Math.max(first, last) / PAGE)])) void fetchPage(p)
    }
  }, [items, cols, total, fetchPage])

  const rowAt = (i: number): Row | undefined => pages.current.get(Math.floor(i / PAGE))?.[i % PAGE]

  const visibleIds = total === null ? null : items.flatMap((it) => Array.from({ length: cols }, (_, c) => rowAt(it.index * cols + c)?.id).filter((x): x is number => x !== undefined))
  useVisibleFiles(visibleIds)

  const toggle = (id: number) => setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))

  const move = (to: number) => {
    if (total === null || total === 0) return
    const next = Math.max(0, Math.min(total - 1, to))
    setActive(next)
    virt.scrollToIndex(Math.floor(next / cols), { align: 'auto' })
  }
  const onKey = (e: React.KeyboardEvent) => {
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
        else return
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
        if (r) router.push(`/files/${r.id}`)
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
        <div key={r.id} role="gridcell" data-testid="file-row" data-file-id={r.id} {...common} style={{ width: thumb + 8, outline, borderRadius: 6, padding: 4 }}>
          <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <input type="checkbox" data-testid="file-select" aria-label={`Select ${r.name}`} checked={selected.includes(r.id)} onChange={() => toggle(r.id)} />
            <span className="gg-sr">Select</span>
          </label>
          <Thumb id={r.id} ext={r.ext} size={thumb} />
          <Link className="gg-link" href={`/files/${r.id}`} data-testid="file-link" tabIndex={-1} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {r.name}
          </Link>
          <Text size="xs" c="dimmed">
            {r.assetType} &middot; {formatSize(r.size, sizeMode)}
            {r.status !== 'present' ? ` · ${r.status}` : ''}
          </Text>
          <Group gap={4}>
            {r.review ? <ReviewBadge status={r.review.status} testId="file-review-badge" /> : null}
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
        style={{ display: 'grid', gridTemplateColumns: '24px 28px minmax(160px,2fr) minmax(120px,3fr) 90px 90px minmax(100px,2fr)', gap: 'var(--gg-gap)', alignItems: 'center', height: rowH, outline, outlineOffset: -2 }}
      >
        <span role="gridcell">
          <input type="checkbox" data-testid="file-select" aria-label={`Select ${r.name}`} checked={selected.includes(r.id)} onChange={() => toggle(r.id)} />
        </span>
        <span role="gridcell">
          <Thumb id={r.id} ext={r.ext} size={Math.min(24, rowH - 4)} />
        </span>
        <span role="gridcell" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          <Link className="gg-link" href={`/files/${r.id}`} data-testid="file-link" tabIndex={-1}>
            {r.name}
          </Link>
          {r.status !== 'present' ? <Text span size="xs"> ({r.status})</Text> : null}
        </span>
        <span role="gridcell" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {r.relPath}
        </span>
        <span role="gridcell">{r.assetType}</span>
        <span role="gridcell">{formatSize(r.size, sizeMode)}</span>
        <span role="gridcell" style={{ overflow: 'hidden', display: 'flex', gap: 4, alignItems: 'center' }}>
          {r.review ? <ReviewBadge status={r.review.status} testId="file-review-badge" /> : null}
          {r.publish ? <PublishBadge state={r.publish} /> : null}
          <TagChips tags={r.tags} />
        </span>
      </div>
    )
  }

  return (
    <div>
      <Group align="flex-end" gap="sm" mb="sm" role="search" aria-label="Filter files">
        <TextInput label="Search" aria-label="Search by name or path" data-testid="files-filter-q" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
        <NativeSelect label="Sort by" value={fb.sortKey} onChange={(e) => set('fileBrowser', { sortKey: e.currentTarget.value as (typeof SORT_KEYS)[number] })} data={SORT_KEYS.map((k) => ({ value: k, label: SORT_LABELS[k] }))} />
        <Button variant="default" onClick={() => set('fileBrowser', { sortDir: fb.sortDir === 'asc' ? 'desc' : 'asc' })} aria-label={`Sort order: ${fb.sortDir === 'asc' ? 'ascending' : 'descending'}. Activate to reverse`}>
          {fb.sortDir === 'asc' ? 'A to Z' : 'Z to A'}
        </Button>
        <SegmentedControl aria-label="Layout" data-testid="files-layout" value={fb.layout} onChange={(v) => set('fileBrowser', { layout: v as 'grid' | 'list' })} data={[{ value: 'list', label: 'List' }, { value: 'grid', label: 'Grid' }]} />
        <Switch label="Folders" checked={fb.showTree} onChange={(e) => set('fileBrowser', { showTree: e.currentTarget.checked })} />
        <Button variant="default" onClick={refresh} data-testid="files-refresh">
          Refresh
        </Button>
      </Group>

      <FilterBar group={group} onChange={setGroup} ignored={Math.max(0, sp.getAll('c').length - group.clauses.length)} />
      <SelectionBar selected={selected} onClear={() => setSelected([])} />
      <SavedViews
        views={fb.savedViews}
        activeId={activeView && fb.savedViews.some((v) => v.id === activeView) && sameFilter(group, fb.savedViews.find((v) => v.id === activeView)!.filters) ? activeView : null}
        snapshot={() => ({ layout: fb.layout, sort: { key: fb.sortKey, dir: fb.sortDir }, filters: group, folder: folder || undefined })}
        onChange={(next) => set('fileBrowser', { savedViews: next })}
        onApply={(v: SavedView) => {
          set('fileBrowser', { layout: v.layout, sortKey: v.sort.key, sortDir: v.sort.dir })
          urlWith((p) => {
            writeFilter(p, v.filters)
            if (v.folder) p.set('folder', v.folder)
            else p.delete('folder')
            p.set('view', v.id)
          })
        }}
      />

      <Text size="sm" role="status" aria-live="polite" data-testid="files-count" mb="xs">
        {error ? 'Could not load files.' : total === null ? 'Loading files…' : `${total} file${total === 1 ? '' : 's'}`}
        {folder ? ' in the selected folder' : ''}. Code files are not listed.
      </Text>

      <div style={{ display: 'flex', gap: 16, alignItems: 'stretch' }}>
        {fb.showTree ? (
          <div style={{ width: 240, flex: '0 0 240px', maxHeight: 'calc(100vh - 260px)', overflow: 'auto' }}>
            <FolderTree sources={tree.sources} dirs={tree.dirs} selected={folder} onSelect={setFolder} />
          </div>
        ) : null}
        <div ref={sizeRef} style={{ flex: 1, minWidth: 0 }}>
          <div
            ref={scroller}
            role="grid"
            tabIndex={0}
            aria-label="Files"
            aria-rowcount={count}
            aria-activedescendant={total ? `fb-row-${active}` : undefined}
            data-testid="files-table"
            onKeyDown={onKey}
            style={{ height: 'calc(100vh - 260px)', minHeight: 320, overflow: 'auto', position: 'relative' }}
          >
            {total === 0 ? <Text p="md">No files match.</Text> : null}
            <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
              {items.map((it) => (
                <div key={it.key} role={fb.layout === 'grid' ? 'row' : 'presentation'} aria-rowindex={it.index + 1} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: it.size, transform: `translateY(${it.start}px)`, display: fb.layout === 'grid' ? 'flex' : 'block', gap: 8 }}>
                  {fb.layout === 'grid'
                    ? Array.from({ length: cols }, (_, c) => it.index * cols + c)
                        .filter((i) => i < (total ?? 0))
                        .map((i) => renderRow(rowAt(i), i, fb.thumbSize, true))
                    : renderRow(rowAt(it.index), it.index, 24, false)}
                </div>
              ))}
            </div>
          </div>
          <Text size="xs" c="dimmed" mt={4}>
            Arrow keys move, Space selects, Enter opens{activeRow ? `: ${activeRow.name}` : ''}.
          </Text>
        </div>
      </div>
    </div>
  )
}
