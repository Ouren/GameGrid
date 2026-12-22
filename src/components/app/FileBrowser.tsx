'use client'

import { Button, Checkbox, Group, NativeSelect, SegmentedControl, Text, TextInput } from '@mantine/core'
import { useDebouncedValue, useElementSize } from '@mantine/hooks'
import { useVirtualizer } from '@tanstack/react-virtual'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'
import type { SpriteSetSummary } from '@/lib/spriteSets'
import { GROUP_BYS, GROUP_LABEL, isTaskView, readFilter, readGroupBy, sameFilter, writeFilter } from '@/prefs/filterState'
import type { GroupBy } from '@/prefs/filterState'
import type { FilterGroup, SavedView } from '@/prefs/filterState'

import { browserInvalidate, browserQuery, browserTree } from './browserActions'
import type { BrowserGroup, BrowserPage, BrowserQuery, TreeDir } from './browserActions'
import { GridColumnHandle, useGridColumns } from './ColumnResizer'
import { EmptyState } from './EmptyState'
import { FilterBar } from './FilterBar'
import { FileBrowserInspector } from './FileBrowserInspector'
import { HighlightBadge } from './HighlightBadge'
import { PublishBadge, ReviewBadge } from './ReviewBadge'
import { VcsLockBadge } from './VcsLockBadge'
import { SavedViews } from './SavedViews'
import { useListMemory } from './BackLink'
import { consumeRestore, rememberList } from './listMemory'
import { SelectionBar } from './SelectionBar'
import { SplitPane } from './SplitPane'
import { SpriteSetFlipbook } from './SpriteSetFlipbook'
import type { FileKind } from '@/lib/fileKind'
import { TypeIcon } from './TypeIcon'
import { FolderTree } from './FolderTree'
import { FileNamingBadge } from './NamingBadge'
import { TagChips } from './TagChips'
import { Tip } from './Tip'
import { useVisibleFiles } from './runtimeActivity'
import { useScopedViews } from './useScopedViews'
import { useRuntimeEvents } from './useRuntimeEvents'

type Row = BrowserPage['rows'][number]

const PAGE = 60
const ROW_H = { compact: 28, comfortable: 36, spacious: 44 } as const
const LIST_COLS = '24px 36px minmax(160px,2fr) minmax(120px,3fr) 90px 90px 110px minmax(200px,3fr)'
const LEAD_COLS = '24px 36px'
const MAX_CACHED_PAGES = 40
const DATE_FMT = new Intl.DateTimeFormat()
/** The track list once the user has dragged a column edge: fr widths, none below 48px. */
const listCols = (w: number[] | null) => (w ? `${LEAD_COLS} ${w.map((x) => `minmax(48px,${x.toFixed(1)}fr)`).join(' ')}` : LIST_COLS)
/** Space at both sides of the header and every row, so checkboxes and group arrows do not touch the list's edge. */
const EDGE = { paddingInline: 10, boxSizing: 'border-box' } as const
const CHECK_STYLE: React.CSSProperties = { width: 20, height: 20, margin: 2, cursor: 'pointer' }
const BADGE_STYLE: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  padding: '1px 6px',
  borderRadius: 4,
  background: 'var(--gg-tint, var(--mantine-primary-color-light))',
  border: '1px solid var(--mantine-primary-color-filled)',
  whiteSpace: 'nowrap',
  flex: '0 0 auto',
}
const TOGGLE_BTN_STYLE: React.CSSProperties = {
  background: 'none',
  border: 0,
  padding: 0,
  color: 'inherit',
  font: 'inherit',
  cursor: 'pointer',
  fontWeight: 600,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
  textAlign: 'left',
}
const FLIPBOOK_BTN_STYLE: React.CSSProperties = {
  fontSize: 11,
  padding: '1px 6px',
  borderRadius: 4,
  border: '1px solid var(--mantine-color-default-border, #666)',
  background: 'var(--gg-card, transparent)',
  color: 'inherit',
  cursor: 'pointer',
  flex: '0 0 auto',
}

import { formatSize } from './format'
export { formatSize }

/** Thumbnail from /files/:id/thumbnail; renders a type icon immediately when hasThumbnail is false. */
const Thumb = React.memo(function Thumb({
  id,
  ext,
  size,
  type,
  name,
  hint,
  hasThumbnail,
  thumbRev,
}: {
  id: number
  ext: string
  size: number
  type: string
  name: string
  hint?: FileKind
  hasThumbnail?: boolean
  thumbRev: number
}) {
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const key = `${id}:${thumbRev}`
  const failed = hasThumbnail === false || failedKey === key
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
        <img src={`/files/${id}/thumbnail`} alt="" loading="lazy" decoding="async" width={size} height={size} style={{ objectFit: 'contain', width: '100%', height: '100%' }} onError={() => setFailedKey(key)} />
      )}
    </div>
  )
})

interface FileRowProps {
  r: Row | undefined
  index: number
  isActive: boolean
  isChecked: boolean
  isSetExpanded: boolean
  thumb: number
  card: boolean
  rowH: number
  gridColumns: string
  sizeMode: 'iec' | 'si'
  thumbRev: number
  onSelectActive: (i: number) => void
  onToggle: (id: number) => void
  onToggleMany: (ids: number[]) => void
  onToggleSpriteSet: (key: string) => void
  onFlipbook: (set: SpriteSetSummary) => void
  onOpen: (id: number) => void
}

const FileRow = React.memo(function FileRow({
  r,
  index,
  isActive,
  isChecked,
  isSetExpanded,
  thumb,
  card,
  rowH,
  gridColumns,
  sizeMode,
  thumbRev,
  onSelectActive,
  onToggle,
  onToggleMany,
  onToggleSpriteSet,
  onFlipbook,
  onOpen,
}: FileRowProps) {
  const common = { id: `fb-row-${index}`, 'aria-selected': isActive, 'data-active': isActive || undefined }
  if (!r) {
    return (
      <div role={card ? 'gridcell' : 'row'} aria-busy="true" {...common} style={{ height: card ? thumb + 56 : rowH, opacity: 0.5 }}>
        Loading&hellip;
      </div>
    )
  }
  const outline = isActive ? '2px solid var(--mantine-primary-color-filled)' : '2px solid transparent'
  const setInfo = r.spriteSet
  const isSeq = setInfo?.kind === 'sequence'
  const onCheck = () => (isSeq && setInfo ? onToggleMany(setInfo.memberIds) : onToggle(r.id))
  if (card) {
    return (
      <div
        role="gridcell"
        data-testid={r.spriteSetChildOf ? 'sprite-set-child' : 'file-row'}
        data-file-id={r.id}
        onClick={() => onSelectActive(index)}
        {...common}
        style={{
          width: thumb + 8,
          outline,
          borderRadius: 6,
          padding: 4,
          background: 'var(--gg-card)',
          border: r.spriteSetChildOf ? '1px solid var(--mantine-primary-color-filled)' : '1px solid var(--mantine-color-default-border)',
          boxSizing: 'content-box',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
          <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <input type="checkbox" style={CHECK_STYLE} data-testid="file-select" aria-label={`Select ${setInfo ? setInfo.label : r.name}`} checked={isChecked} onChange={onCheck} />
            <span className="gg-sr">Select</span>
          </label>
          {setInfo ? (
            <span data-testid="sprite-set-badge" style={BADGE_STYLE}>
              {setInfo.frameCount} frames
            </span>
          ) : null}
        </div>
        <Thumb id={r.id} ext={r.ext} type={r.assetType} name={r.name} hint={setInfo ? 'animation' : r.kindHint} size={thumb} hasThumbnail={r.hasThumbnail} thumbRev={thumbRev} />
        {isSeq && setInfo ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            <button
              type="button"
              data-testid="sprite-set-toggle"
              aria-expanded={isSetExpanded}
              aria-label={`${isSetExpanded ? 'Collapse' : 'Expand'} ${setInfo.label} (${setInfo.frameCount} frames)`}
              onClick={() => onToggleSpriteSet(setInfo.key)}
              style={{ ...TOGGLE_BTN_STYLE, fontSize: 13, flex: 1 }}
            >
              <span aria-hidden="true">{isSetExpanded ? '\u25BE' : '\u25B8'}</span> {setInfo.label}
            </button>
            <button
              type="button"
              data-testid="sprite-set-preview"
              aria-label={`Preview ${setInfo.label} flipbook (${setInfo.frameCount} frames)`}
              onClick={() => onFlipbook(setInfo)}
              style={FLIPBOOK_BTN_STYLE}
            >
              Flipbook
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            <Link className="gg-link" prefetch={false} href={`/files/${r.id}`} onClick={() => onOpen(r.id)} data-testid="file-link" tabIndex={-1} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>
              {r.name}
            </Link>
            {setInfo ? (
              <button
                type="button"
                data-testid="sprite-set-preview"
                aria-label={`Preview ${setInfo.label} flipbook (${setInfo.frameCount} frames)`}
                onClick={() => onFlipbook(setInfo)}
                style={FLIPBOOK_BTN_STYLE}
              >
                Flipbook
              </button>
            ) : null}
          </div>
        )}
        <Text size="xs" c="dimmed" title={r.typeLabel ? `${r.assetType} · ${r.typeLabel}` : undefined} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {setInfo ? 'sprite set' : (r.typeLabel ?? r.assetType)} &middot; {formatSize(r.size, sizeMode)}
          {r.status !== 'present' ? ` · ${r.status}` : ''}
        </Text>
        <Group gap={4}>
          {r.highlight ? <HighlightBadge h={r.highlight} /> : null}
          {r.review ? <ReviewBadge status={r.review.status} testId="file-review-badge" /> : null}
          <FileNamingBadge tags={r.tags} />
          {r.publish ? <PublishBadge state={r.publish} /> : null}
          {r.vcsLock ? <VcsLockBadge lock={r.vcsLock} /> : null}
        </Group>
      </div>
    )
  }
  return (
    <div
      role="row"
      data-testid={r.spriteSetChildOf ? 'sprite-set-child' : 'file-row'}
      data-file-id={r.id}
      onClick={() => onSelectActive(index)}
      {...common}
      style={{
        ...EDGE,
        display: 'grid',
        gridTemplateColumns: gridColumns,
        gap: 'var(--gg-gap)',
        alignItems: 'center',
        height: rowH,
        outline,
        outlineOffset: -2,
        ...(r.spriteSetChildOf ? { paddingLeft: 26, borderLeft: '2px solid var(--mantine-primary-color-filled)' } : {}),
      }}
    >
      <span role="gridcell">
        <input type="checkbox" style={CHECK_STYLE} data-testid="file-select" aria-label={`Select ${setInfo ? setInfo.label : r.name}`} checked={isChecked} onChange={onCheck} />
      </span>
      <span role="gridcell">
        <Thumb id={r.id} ext={r.ext} type={r.assetType} name={r.name} hint={setInfo ? 'animation' : r.kindHint} size={Math.min(32, rowH - 4)} hasThumbnail={r.hasThumbnail} thumbRev={thumbRev} />
      </span>
      <span role="gridcell" style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden' }}>
        {isSeq && setInfo ? (
          <>
            <button
              type="button"
              data-testid="sprite-set-toggle"
              aria-expanded={isSetExpanded}
              aria-label={`${isSetExpanded ? 'Collapse' : 'Expand'} ${setInfo.label} (${setInfo.frameCount} frames)`}
              onClick={() => onToggleSpriteSet(setInfo.key)}
              style={TOGGLE_BTN_STYLE}
            >
              <span aria-hidden="true">{isSetExpanded ? '\u25BE' : '\u25B8'}</span> {setInfo.label}
            </button>
            <span data-testid="sprite-set-badge" style={BADGE_STYLE}>
              {setInfo.frameCount} frames
            </span>
            <button
              type="button"
              data-testid="sprite-set-preview"
              aria-label={`Preview ${setInfo.label} flipbook (${setInfo.frameCount} frames)`}
              onClick={() => onFlipbook(setInfo)}
              style={FLIPBOOK_BTN_STYLE}
            >
              Flipbook
            </button>
          </>
        ) : (
          <>
            <Link className="gg-link" prefetch={false} href={`/files/${r.id}`} onClick={() => onOpen(r.id)} data-testid="file-link" tabIndex={-1} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
              {r.name}
            </Link>
            {setInfo ? (
              <>
                <span data-testid="sprite-set-badge" style={BADGE_STYLE}>
                  {setInfo.frameCount} frames
                </span>
                <button
                  type="button"
                  data-testid="sprite-set-preview"
                  aria-label={`Preview ${setInfo.label} flipbook (${setInfo.frameCount} frames)`}
                  onClick={() => onFlipbook(setInfo)}
                  style={FLIPBOOK_BTN_STYLE}
                >
                  Flipbook
                </button>
              </>
            ) : null}
            {r.status !== 'present' ? <Text span size="xs"> ({r.status})</Text> : null}
          </>
        )}
      </span>
      <span role="gridcell" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {r.relPath}
      </span>
      <span role="gridcell" style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }} title={r.typeLabel ? `${r.assetType} · ${r.typeLabel}` : undefined}>
        <TypeIcon type={r.assetType} name={r.name} hint={setInfo ? 'animation' : r.kindHint} size={16} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{setInfo ? 'sprite set' : (r.typeLabel ?? r.assetType)}</span>
      </span>
      <span role="gridcell" className="gg-num">{formatSize(r.size, sizeMode)}</span>
      <span role="gridcell" className="gg-num" style={{ whiteSpace: 'nowrap' }}>{r.mtimeMs ? DATE_FMT.format(r.mtimeMs) : ''}</span>
      <span role="gridcell" style={{ overflow: 'hidden', display: 'flex', flexWrap: 'nowrap', minWidth: 0, gap: 4, alignItems: 'center', height: '100%' }}>
        {r.highlight ? <HighlightBadge h={r.highlight} /> : null}
        {r.review ? <ReviewBadge status={r.review.status} testId="file-review-badge" /> : null}
        <FileNamingBadge tags={r.tags} />
        {r.publish ? <PublishBadge state={r.publish} /> : null}
        {r.vcsLock ? <VcsLockBadge lock={r.vcsLock} /> : null}
        <TagChips tags={r.tags} max={2} />
      </span>
    </div>
  )
})

export function FileBrowser() {
  const router = useRouter()
  const sp = useSearchParams()
  const { prefs, set } = usePrefs()
  const { views: fileSavedViews, otherCount: otherViewsCount, saveViews: saveFileViews } = useScopedViews<SavedView>(
    (v): v is SavedView => !isTaskView(v),
  )
  const fb = prefs.fileBrowser
  const rowH = ROW_H[prefs.density]

  const [q, setQ] = useState(sp.get('q') ?? '')
  const spKey = sp.toString()
  // Folder and stacked filters live in the URL, so a reload (or a saved view) restores them.
  const folder = sp.get('folder') ?? ''
  const group = useMemo<FilterGroup>(() => readFilter(new URLSearchParams(spKey)), [spKey])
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
  const setFolder = useCallback((f: string) => urlWith((p) => { if (f) p.set('folder', f); else p.delete('folder'); p.delete('view') }), [urlWith])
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
  const [expandedSets, setExpandedSets] = useState<string[]>([])
  const [flipbookSet, setFlipbookSet] = useState<SpriteSetSummary | null>(null)
  const [tree, setTree] = useState<{ sources: { id: string; name: string; count: number }[]; dirs: TreeDir[]; gameMaker: boolean }>({ sources: [], dirs: [], gameMaker: false })
  const [treeError, setTreeError] = useState(false)
  const [error, setError] = useState(false)
  const [active, setActive] = useState(0)
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [thumbRev, setThumbRev] = useState(0)
  const colW = useGridColumns('files-list', 6)
  const headerRef = useRef<HTMLDivElement>(null)
  const measureCols = () => [...(headerRef.current?.children ?? [])].slice(2).map((c) => c.getBoundingClientRect().width)
  const [, bump] = useReducer((n: number) => n + 1, 0)

  const pages = useRef(new Map<number, Row[]>())
  const asked = useRef(new Set<number>())
  const visiblePagesRef = useRef<number[]>([0])
  const gen = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)
  const { ref: sizeRef, width } = useElementSize()

  const query = useCallback(
    (page: number): BrowserQuery => ({
      q: dq,
      folder,
      sortKey: fb.sortKey,
      sortDir: fb.sortDir,
      filters: group,
      groupBy,
      collapsed,
      highlights: prefs.highlights,
      showEngine: fb.showEngineFiles,
      gmIde: fb.gmIdeFolders,
      groupSpriteSets: fb.groupSpriteSets,
      expandedSets,
      offset: page * PAGE,
      limit: PAGE,
    }),
    [dq, folder, group, groupBy, collapsed, prefs.highlights, fb.sortKey, fb.sortDir, fb.showEngineFiles, fb.gmIdeFolders, fb.groupSpriteSets, expandedSets],
  )

  const fetchPage = useCallback(
    async (page: number, force = false) => {
      if (!force && asked.current.has(page)) return
      asked.current.add(page)
      const g = gen.current
      try {
        const res = await browserQuery(query(page))
        if (g !== gen.current) return
        pages.current.delete(page)
        pages.current.set(page, res.rows)
        if (pages.current.size > MAX_CACHED_PAGES) {
          const keep = new Set(visiblePagesRef.current)
          for (const k of pages.current.keys()) {
            if (pages.current.size <= MAX_CACHED_PAGES) break
            if (!keep.has(k)) {
              pages.current.delete(k)
              asked.current.delete(k)
            }
          }
        }
        setTotal(res.total)
        setEngineHidden(res.engineHidden)
        setGroups(res.groups)
        setError(false)
        bump()
      } catch {
        if (g === gen.current) {
          if (!pages.current.has(page)) asked.current.delete(page)
          setError(true)
        }
      }
    },
    [query],
  )

  const loadTree = useCallback(() => {
    void browserTree({ showEngine: fb.showEngineFiles, gmIde: fb.gmIdeFolders })
      .then((next) => {
        setTree(next)
        setTreeError(false)
      })
      .catch(() => {
        setTreeError(true)
      })
  }, [fb.showEngineFiles, fb.gmIdeFolders])

  const refresh = useCallback(() => {
    gen.current++
    pages.current = new Map()
    asked.current = new Set()
    setActive(0)
    void fetchPage(0)
    loadTree()
  }, [fetchPage, loadTree])

  const refreshVisibleInPlace = useCallback((invalidate: boolean, reloadTree: boolean) => {
    const run = () => {
      gen.current++
      const vis = visiblePagesRef.current.length ? [...visiblePagesRef.current] : [0]
      const keep = new Set(vis)
      // Drop off-screen stale pages and cancel in-flight off-screen asks; keep visible rows mounted.
      for (const k of [...pages.current.keys()]) {
        if (!keep.has(k)) pages.current.delete(k)
      }
      for (const k of [...asked.current]) {
        if (!keep.has(k)) asked.current.delete(k)
      }
      for (const p of vis) void fetchPage(p, true)
      if (reloadTree) loadTree()
    }
    if (invalidate) void browserInvalidate().then(run).catch(() => setError(true))
    else run()
  }, [fetchPage, loadTree])

  const refreshQuiet = useCallback(() => {
    refreshVisibleInPlace(true, false)
  }, [refreshVisibleInPlace])

  // Keyboard shortcut `Q` (case-insensitive) toggles the docked file inspector without affecting `Space` row selection.
  useEffect(() => {
    const onWindowKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'q') return
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return
      if (document.querySelector('[role="dialog"]')) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"]') ||
          target.isContentEditable)
      ) {
        return
      }
      e.preventDefault()
      setInspectorOpen((open) => !open)
    }
    window.addEventListener('keydown', onWindowKey)
    return () => window.removeEventListener('keydown', onWindowKey)
  }, [])

  // Live updates (B7): coalesce analysis updates non-destructively (visible rows only, no cache wipe),
  // and debounce structural file events in place without flashing Loading...
  const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const analysisTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useRuntimeEvents((e) => {
    if (e.name === 'sourceStatus') return
    if (e.name === 'analysisDone') {
      if (analysisTimer.current) clearTimeout(analysisTimer.current)
      analysisTimer.current = setTimeout(() => {
        analysisTimer.current = null
        setThumbRev((n) => n + 1)
        refreshVisibleInPlace(false, false)
      }, 2500)
      return
    }
    if (liveTimer.current) clearTimeout(liveTimer.current)
    liveTimer.current = setTimeout(() => {
      liveTimer.current = null
      refreshVisibleInPlace(true, true)
    }, 1000)
  })
  useEffect(
    () => () => {
      if (liveTimer.current) clearTimeout(liveTimer.current)
      if (analysisTimer.current) clearTimeout(analysisTimer.current)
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

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns non-memoizable helper functions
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
    const vis = new Set<number>()
    let maxPage = -1
    for (const it of items) {
      const e = entries ? entries[it.index] : { f: it.index * cols, n: cols }
      if (!e || 'h' in e) continue
      const last = Math.min((total ?? 1) - 1, e.f + e.n - 1)
      const p0 = Math.floor(e.f / PAGE)
      const p1 = Math.floor(Math.max(e.f, last) / PAGE)
      vis.add(p0)
      vis.add(p1)
      if (p1 > maxPage) maxPage = p1
    }
    if (vis.size > 0) {
      visiblePagesRef.current = [...vis]
      for (const p of vis) void fetchPage(p)
      // 1-page lookahead prefetch so smooth scrolling avoids blank Loading... rows.
      if (total !== null && maxPage + 1 < Math.ceil(total / PAGE)) {
        void fetchPage(maxPage + 1)
      }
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
  const opened = useCallback(
    (id: number) => rememberList('/files', scope, { search: sp.toString() ? `?${sp.toString()}` : '', openedId: id, scroll: scroller.current?.scrollTop ?? 0 }),
    [scope, sp],
  )

  const toggle = useCallback((id: number) => setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id])), [])
  const toggleMany = useCallback(
    (ids: number[]) =>
      setSelected((cur) => {
        const allIn = ids.every((id) => cur.includes(id))
        return allIn ? cur.filter((x) => !ids.includes(x)) : [...new Set([...cur, ...ids])]
      }),
    [],
  )
  const toggleSpriteSet = useCallback(
    (key: string) => setExpandedSets((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key])),
    [],
  )
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const expandedSetsSet = useMemo(() => new Set(expandedSets), [expandedSets])
  const gridColsCss = useMemo(() => listCols(colW.widths), [colW.widths])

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
      case 'ArrowRight': {
        const r = rowAt(active)
        if (cols === 1 && r?.spriteSet?.kind === 'sequence' && !expandedSets.includes(r.spriteSet.key)) {
          toggleSpriteSet(r.spriteSet.key)
          break
        }
        if (cols > 1) move(active + 1)
        else return
        break
      }
      case 'ArrowLeft': {
        const r = rowAt(active)
        if (cols === 1 && r?.spriteSet?.kind === 'sequence' && expandedSets.includes(r.spriteSet.key)) {
          toggleSpriteSet(r.spriteSet.key)
          break
        }
        if (cols === 1 && r?.spriteSetChildOf && expandedSets.includes(r.spriteSetChildOf)) {
          toggleSpriteSet(r.spriteSetChildOf)
          break
        }
        if (cols > 1) move(active - 1)
        else if (grouped) {
          // In a grouped list, Left collapses the group of the active file.
          const g = groupOfFile(active)
          if (g) toggleGroup(g.key)
        } else return
        break
      }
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
        if (r) {
          if (r.spriteSet?.kind === 'sequence') toggleMany(r.spriteSet.memberIds)
          else toggle(r.id)
        }
        break
      }
      case 'Enter': {
        const r = rowAt(active)
        if (r) {
          if (r.spriteSet?.kind === 'sequence') {
            setFlipbookSet(r.spriteSet)
          } else {
            opened(r.id)
            router.push(`/files/${r.id}`)
          }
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
    const setInfo = r?.spriteSet
    const isSeq = setInfo?.kind === 'sequence'
    const isSetExpanded = Boolean(isSeq && setInfo && expandedSetsSet.has(setInfo.key))
    const isChecked = r ? (isSeq && setInfo ? setInfo.memberIds.every((id) => selectedSet.has(id)) : selectedSet.has(r.id)) : false
    const rowKey = r ? (r.spriteSetChildOf ? `${r.spriteSetChildOf}:${r.id}` : r.spriteSet ? `set:${r.spriteSet.key}` : r.id) : i
    return (
      <FileRow
        key={rowKey}
        r={r}
        index={i}
        isActive={i === active}
        isChecked={isChecked}
        isSetExpanded={isSetExpanded}
        thumb={thumb}
        card={card}
        rowH={rowH}
        gridColumns={gridColsCss}
        sizeMode={sizeMode}
        thumbRev={thumbRev}
        onSelectActive={setActive}
        onToggle={toggle}
        onToggleMany={toggleMany}
        onToggleSpriteSet={toggleSpriteSet}
        onFlipbook={setFlipbookSet}
        onOpen={opened}
      />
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
              ['mtimeMs', 'Modified'],
            ] as const
          ).map(([key, text], col) => {
            const on = fb.sortKey === key
            return (
              <div key={key} data-testid={key === 'mtimeMs' ? 'col-modified' : undefined} style={{ position: 'relative', minWidth: 0 }}>
              <button
                type="button"
                className="gg-sortbtn"
                data-testid={`sort-${key}`}
                aria-label={`Sort by ${text}${on ? `, now ${fb.sortDir === 'asc' ? 'ascending' : 'descending'}` : ''}`}
                onClick={() => set('fileBrowser', on ? { sortDir: fb.sortDir === 'asc' ? 'desc' : 'asc' } : { sortKey: key, sortDir: 'asc' })}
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
          <EmptyState
            icon="files"
            testId="files-empty"
            action={
              q || group.clauses.length > 0 || folder || groupBy !== 'none' ? (
                <Button variant="default" size="compact-md" data-testid="files-clear-filters" onClick={() => { setQ(''); urlWith((p) => { for (const k of ['c', 'mode', 'folder', 'group', 'view', 'q']) p.delete(k) }) }}>
                  Clear search and filters
                </Button>
              ) : (
                <Button component={Link} prefetch={false} href="/sources" variant="default" size="compact-md" data-testid="files-empty-sources">
                  Add a folder in Sources
                </Button>
              )
            }
          >
            {q || group.clauses.length > 0 || folder || groupBy !== 'none' ? 'No files match these filters.' : 'No files yet.'}
          </EmptyState>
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
                      <span aria-hidden="true">{g.collapsed ? '\u25B8' : '\u25BE'}</span>&nbsp;{g.label}&nbsp;<span data-testid="group-count" className="gg-num">({g.count})</span>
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
        Arrow keys move, Space selects, Enter opens, Q toggles inspector{grouped ? ', Left collapses the group' : ''}{activeRow ? `: ${activeRow.name}` : ''}.
      </Text>
    </div>
  )

  const inspectorHint = useMemo(
    () =>
      activeRow
        ? {
            id: activeRow.id,
            name: activeRow.name,
            relPath: activeRow.relPath,
            assetType: activeRow.assetType,
            ext: activeRow.ext,
            kindHint: activeRow.kindHint,
          }
        : null,
    [activeRow],
  )
  const closeInspector = useCallback(() => setInspectorOpen(false), [])

  const mainContent = (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'row', minWidth: 0, minHeight: 0, position: 'relative' }}>
      <div style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex', flexDirection: 'column' }}>
        {listArea}
      </div>
      {inspectorOpen ? (
        <FileBrowserInspector
          fileId={activeRow?.id ?? null}
          hint={inspectorHint}
          sizeMode={sizeMode}
          onClose={closeInspector}
          onOpenFull={opened}
          onMutated={refreshQuiet}
        />
      ) : null}
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <Group align="flex-end" gap="sm" wrap="wrap" mb="sm" role="search" aria-label="Filter files">
        <TextInput label="Search" aria-label="Search by name or path" data-testid="files-filter-q" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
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
          views={fileSavedViews}
          otherCount={otherViewsCount}
          activeId={activeView && fileSavedViews.some((v) => v.id === activeView && sameFilter(group, v.filters)) ? activeView : null}
          snapshot={() => ({ layout: fb.layout, sort: { key: fb.sortKey, dir: fb.sortDir }, filters: group, folder: folder || undefined, gmIde: folder && fb.gmIdeFolders ? true : undefined, groupBy: groupBy !== 'none' ? groupBy : undefined })}
          onChange={saveFileViews}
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
          onRefresh={refresh}
        />
        <Tip label="Group numbered loose image sequences (hero_run_01..08.png) and named sprite strips/sheets into expandable flipbook rows. View only — nothing on disk is changed.">
          <Checkbox
            size="sm"
            label="Group sprite sets"
            data-testid="files-group-sprites"
            styles={{ root: { minHeight: 36, display: 'flex', alignItems: 'center' } }}
            checked={fb.groupSpriteSets}
            onChange={(e) => set('fileBrowser', { groupSpriteSets: e.currentTarget.checked })}
          />
        </Tip>
        <Tip label="Files the engine writes by itself, such as Godot .import, .uid, .gdignore and dotfiles, Unity .meta, and GameMaker leftovers and sprite images (a sprite shows its own images). Hidden, not removed.">
          <Checkbox
            size="sm"
            label="Show engine files"
            data-testid="files-show-engine"
            styles={{ root: { minHeight: 36, display: 'flex', alignItems: 'center' } }}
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
              styles={{ root: { minHeight: 36, display: 'flex', alignItems: 'center' } }}
              checked={fb.gmIdeFolders}
              onChange={(e) => {
                set('fileBrowser', { gmIdeFolders: e.currentTarget.checked })
                if (folder) setFolder('') // a folder of one tree means nothing in the other
              }}
            />
          </Tip>
        ) : null}
        <Tip label="Show or hide the file inspector (Q)">
          <Button
            type="button"
            variant={inspectorOpen ? 'filled' : 'default'}
            aria-pressed={inspectorOpen}
            aria-keyshortcuts="q"
            data-testid="files-inspector-toggle"
            onClick={() => setInspectorOpen((open) => !open)}
          >
            Inspector
          </Button>
        </Tip>
      </Group>

      <FilterBar group={group} onChange={setGroup} ignored={Math.max(0, sp.getAll('c').length - group.clauses.length)} />
      <SelectionBar
        selected={selected}
        onClear={() => setSelected([])}
        onAddFiles={(ids) => setSelected((prev) => [...new Set([...prev, ...ids])])}
      />

      <Group gap="xs" mb="xs" align="center">
        <Text size="sm" className="gg-num" role={error ? 'alert' : 'status'} aria-live="polite" data-testid="files-count" c={error ? 'red' : undefined}>
          {error ? 'Could not load files.' : total === null ? 'Loading files…' : `${total} file${total === 1 ? '' : 's'}`}
          {!error && folder ? ' in the selected folder' : ''}
        </Text>
        {error ? (
          <Button size="compact-sm" variant="default" data-testid="files-retry" onClick={refresh}>
            Try again
          </Button>
        ) : null}
      </Group>
      <Group gap="xs" mb="xs" align="center" data-testid="files-engine">
        {!fb.showEngineFiles && engineHidden > 0 ? (
          <Group gap={4} role="status" data-testid="files-engine-hidden" data-count={engineHidden}>
            <Text size="sm" className="gg-num">
              {engineHidden.toLocaleString('en-US')} engine file{engineHidden === 1 ? '' : 's'} hidden ·
            </Text>
            <Button variant="subtle" size="compact-sm" data-testid="files-engine-show" onClick={() => set('fileBrowser', { showEngineFiles: true })}>
              Show
            </Button>
          </Group>
        ) : null}
      </Group>

      <div style={{ flex: 1, minHeight: 360 }}>
        {fb.showTree ? (
          <SplitPane region="tree" side="left" label="Folders" height="100%" sideChildren={<FolderTree sources={tree.sources} dirs={tree.dirs} selected={folder} onSelect={setFolder} error={treeError} onRetry={loadTree} />}>
            {mainContent}
          </SplitPane>
        ) : (
          mainContent
        )}
      </div>
      <SpriteSetFlipbook set={flipbookSet} onClose={() => setFlipbookSet(null)} />
    </div>
  )
}
