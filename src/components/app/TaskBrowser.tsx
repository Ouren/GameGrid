'use client'

import { Button, Group, NativeSelect, SegmentedControl, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text } from '@mantine/core'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { TASK_BOARD_BYS, TASK_GROUP_BYS, TASK_SORT_KEYS, fileViews, readTaskFilter, taskViews, writeTaskFilter } from '@/prefs/filterState'
import type { TaskFilterGroup, TaskView } from '@/prefs/filterState'
import { usePrefs } from '@/prefs/PrefsProvider'

import { useListMemory } from './BackLink'
import { Hint } from './PageHeader'
import { SavedViews } from './SavedViews'
import { TaskBoard } from './TaskBoard'
import type { BoardBy } from './TaskBoard'
import { TaskFilterBar } from './TaskFilterBar'
import type { TaskOptions } from './taskDetailView'
import { countText, groupLabel, groupRows, loadedText, queryUrl, rowKeys } from './taskQueryView'
import type { GroupCount, QueryPage, QueryRow } from './taskQueryView'
import { PRIORITY_GLYPH, PRIORITY_LABEL, STATUS_COLOR, STATUS_GLYPH, TASK_STATUSES, dueState, dueText, safeColor, statusWord } from './tasksView'

type SortKey = (typeof TASK_SORT_KEYS)[number]
const GROUP_WORD: Record<string, string> = { status: 'Status', assignee: 'Assignee', milestone: 'Milestone', label: 'Label', priority: 'Priority' }
/** The table's columns, and the server sort each one offers (some have none). */
const COLUMNS: { title: string; sort?: SortKey }[] = [
  { title: 'Title', sort: 'title' },
  { title: 'Status', sort: 'status' },
  { title: 'Assignees' },
  { title: 'Priority', sort: 'priority' },
  { title: 'Due', sort: 'due' },
  { title: 'Milestone', sort: 'milestone' },
  { title: 'Labels' },
  { title: 'Updated', sort: 'updated' },
]

const oneOf = <T extends string>(v: string | null, list: readonly T[]): T | undefined => (list as readonly string[]).includes(v ?? '') ? (v as T) : undefined

export interface TaskUrlState {
  filter: TaskFilterGroup
  layout: 'list' | 'board'
  sort: { key: SortKey; dir: 'asc' | 'desc' }
  groupBy?: (typeof TASK_GROUP_BYS)[number]
  boardBy: BoardBy
}

export function readTaskState(params: URLSearchParams): TaskUrlState {
  const filter = readTaskFilter(params)
  // An old link: /tasks?status=done.
  const status = oneOf(params.get('status'), TASK_STATUSES)
  if (status && !filter.clauses.length) filter.clauses.push({ field: 'status', op: 'is', value: status })
  const key = oneOf(params.get('sort'), TASK_SORT_KEYS) ?? 'updated'
  return {
    filter,
    layout: params.get('layout') === 'board' ? 'board' : 'list',
    sort: { key, dir: oneOf(params.get('dir'), ['asc', 'desc'] as const) ?? (key === 'updated' ? 'desc' : 'asc') },
    groupBy: oneOf(params.get('group'), TASK_GROUP_BYS),
    boardBy: oneOf(params.get('by'), TASK_BOARD_BYS) ?? 'status',
  }
}

export function writeTaskState(s: TaskUrlState): string {
  const p = new URLSearchParams()
  writeTaskFilter(p, s.filter)
  if (s.layout === 'board') {
    p.set('layout', 'board')
    if (s.boardBy !== 'status') p.set('by', s.boardBy)
  }
  if (s.sort.key !== 'updated' || s.sort.dir !== 'desc') {
    p.set('sort', s.sort.key)
    p.set('dir', s.sort.dir)
  }
  if (s.groupBy) p.set('group', s.groupBy)
  return p.toString()
}

async function fetchPage(url: string): Promise<QueryPage | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' })
    const body = (await r.json()) as QueryPage
    return r.ok && Array.isArray(body.rows) ? body : null
  } catch {
    return null
  }
}

interface Loaded {
  query: string
  rows: QueryRow[]
  nextCursor: string | null
  total: number
  capped: boolean
  titleOnly: boolean
  groups: GroupCount[]
  failed: boolean
}

/** The tasks of one project: filtered, sorted and grouped on the server and read a page at a time, as a list or a board. */
export function TaskBrowser({ projectId, options }: { projectId: number; options: TaskOptions }) {
  const pathname = usePathname()
  const search = useSearchParams()
  useListMemory('/tasks')
  const { prefs, set } = usePrefs()
  const state = readTaskState(new URLSearchParams(search.toString()))
  const go = (patch: Partial<TaskUrlState>) => {
    const q = writeTaskState({ ...state, ...patch })
    // The list reads itself from the client, so the URL changes at once, with no trip to the server:
    // a second change made right after builds on the first. Next keeps useSearchParams in step.
    window.history.replaceState(null, '', q ? `${pathname}?${q}` : pathname)
  }
  const group = state.layout === 'board' ? state.boardBy : state.groupBy
  const base = queryUrl(projectId, state.filter, { sort: state.sort.key, dir: state.sort.dir, group })
  const [data, setData] = useState<Loaded | null>(null)
  const [round, setRound] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreFailed, setMoreFailed] = useState(false)
  const [activeView, setActiveView] = useState<string | null>(null)
  const count = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    let stale = false
    void fetchPage(base).then((page) => {
      if (stale) return
      setMoreFailed(false)
      setData({ query: base, rows: page?.rows ?? [], nextCursor: page?.nextCursor ?? null, total: page?.total ?? 0, capped: page?.capped === true, titleOnly: page?.titleOnly === true, groups: page?.groups ?? [], failed: !page })
    })
    return () => {
      stale = true
    }
  }, [base, round])

  // A task added elsewhere on the page (the quick form) refreshes the server page; read the list again.
  const reload = useCallback(() => setRound((n) => n + 1), [])
  useEffect(() => {
    window.addEventListener('gg:tasks-changed', reload)
    return () => window.removeEventListener('gg:tasks-changed', reload)
  }, [reload])

  const more = async () => {
    const cursor = data?.nextCursor
    if (!cursor || loadingMore) return
    setLoadingMore(true)
    const page = await fetchPage(`${base}&cursor=${encodeURIComponent(cursor)}`)
    setLoadingMore(false)
    setMoreFailed(!page)
    if (!page) return
    setData((d) => {
      if (!d || d.query !== base || d.nextCursor !== cursor) return d
      const have = new Set(d.rows.map((r) => r.id))
      return { ...d, rows: [...d.rows, ...page.rows.filter((r) => !have.has(r.id))], nextCursor: page.nextCursor }
    })
    if (!page.nextCursor) count.current?.focus()
  }

  const showing = useRef(base)
  useEffect(() => {
    showing.current = base
  }, [base])
  const moved = (next: QueryRow, from: string | number | null, to: string | number | null) => {
    // The columns or the filter changed while the move was saving: read the list again instead.
    if (showing.current !== base) return reload()
    setData((d) => {
      if (!d || d.query !== base) return d
      const before = d.rows.find((r) => r.id === next.id)
      const was = new Set(before ? rowKeys(state.boardBy, before) : [from])
      const is = new Set(rowKeys(state.boardBy, next))
      const keys = new Set([...d.groups.map((g) => g.key), to, from])
      const groups = [...keys].map((key) => ({ key, count: Math.max(0, (d.groups.find((g) => g.key === key)?.count ?? 0) + (is.has(key) ? 1 : 0) - (was.has(key) ? 1 : 0)) }))
      return { ...d, rows: d.rows.map((r) => (r.id === next.id ? next : r)), groups }
    })
  }

  const all = prefs.fileBrowser.savedViews
  const views = taskViews(all)
  const snapshot = (): Omit<TaskView, 'id' | 'name'> => ({ scope: 'tasks', layout: state.layout, sort: state.sort, filters: state.filter, ...(state.groupBy ? { groupBy: state.groupBy } : {}), boardBy: state.boardBy })
  const applyView = (v: TaskView) => {
    setActiveView(v.id)
    go({ filter: v.filters, layout: v.layout, sort: v.sort, groupBy: v.groupBy, boardBy: v.boardBy ?? 'status' })
  }
  const active = views.find((v) => v.id === activeView && JSON.stringify(v.filters) === JSON.stringify(state.filter)) ?? null

  const fresh = data && data.query === base ? data : null
  const loadedCount = fresh?.rows.length ?? 0
  const name = (list: { id: number; name: string }[], id: number) => list.find((x) => x.id === id)?.name ?? `#${id}`

  const row = (r: QueryRow, key: string) => (
    <TableTr key={key} data-testid="task-row" data-id={r.id} data-status={r.status}>
      <TableTd style={{ overflowWrap: 'anywhere', minWidth: 220 }}>
        <Link className="gg-link" href={`/tasks/${r.id}`} data-testid="task-row-title" style={{ fontWeight: 600 }}>
          {r.title}
        </Link>
      </TableTd>
      <TableTd>
        <span data-testid="task-status-badge" data-status={r.status} style={{ whiteSpace: 'nowrap', border: `2px solid var(--mantine-color-${STATUS_COLOR[r.status] ?? 'gray'}-7)`, borderRadius: 4, padding: '0 6px', fontSize: 12, fontWeight: 600 }}>
          <span aria-hidden="true">{STATUS_GLYPH[r.status]} </span>
          {statusWord(r.status)}
        </span>
      </TableTd>
      <TableTd>{r.assignees.map((a) => name(options.profiles, a)).join(', ')}</TableTd>
      <TableTd style={{ whiteSpace: 'nowrap' }}>
        {r.priority === 'none' ? null : (
          <>
            <span aria-hidden="true">{PRIORITY_GLYPH[r.priority]} </span>
            {PRIORITY_LABEL[r.priority] ?? r.priority}
          </>
        )}
      </TableTd>
      <TableTd style={{ whiteSpace: 'nowrap' }}>
        <span className={`gg-due-${dueState(r.dueDate, r.status)}`}>{dueText(r.dueDate, r.status)}</span>
      </TableTd>
      <TableTd>{r.milestone === null ? '' : name(options.milestones, r.milestone)}</TableTd>
      <TableTd>
        {r.labels.map((id) => (
          <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginRight: 8, whiteSpace: 'nowrap' }}>
            <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 2, background: safeColor(options.labels.find((l) => l.id === id)?.color) ?? 'transparent', border: '1px solid var(--mantine-color-default-border)' }} />
            {name(options.labels, id)}
          </span>
        ))}
      </TableTd>
      <TableTd style={{ whiteSpace: 'nowrap' }}>{new Date(r.updatedAt).toLocaleDateString()}</TableTd>
    </TableTr>
  )

  const groups = fresh && state.layout === 'list' && state.groupBy ? groupRows(state.groupBy, fresh.rows, fresh.groups, options) : null

  return (
    <div data-testid="task-browser">
      <Group gap="xs" align="flex-end" mb="xs">
        <SegmentedControl
          size="sm"
          aria-label="Show tasks as"
          data-testid="task-layout"
          value={state.layout}
          onChange={(v) => go({ layout: v === 'board' ? 'board' : 'list' })}
          data={[
            { value: 'list', label: 'List' },
            { value: 'board', label: 'Board' },
          ]}
        />
        {state.layout === 'list' ? (
          <NativeSelect aria-label="Group by" data-testid="task-group" value={state.groupBy ?? ''} onChange={(e) => go({ groupBy: oneOf(e.currentTarget.value, TASK_GROUP_BYS) })} data={[{ value: '', label: 'No grouping' }, ...TASK_GROUP_BYS.map((g) => ({ value: g, label: `Group by ${GROUP_WORD[g]!.toLowerCase()}` }))]} />
        ) : (
          <NativeSelect aria-label="Board columns" data-testid="board-by" value={state.boardBy} onChange={(e) => go({ boardBy: oneOf(e.currentTarget.value, TASK_BOARD_BYS) ?? 'status' })} data={TASK_BOARD_BYS.map((g) => ({ value: g, label: `Columns by ${GROUP_WORD[g]!.toLowerCase()}` }))} />
        )}
        <SavedViews<TaskView> views={views} otherCount={fileViews(all).length} activeId={active?.id ?? null} snapshot={snapshot} onApply={applyView} onChange={(next) => set('fileBrowser', { savedViews: [...fileViews(all), ...next] })} onRefresh={reload} />
      </Group>
      <TaskFilterBar group={state.filter} options={options} onChange={(filter) => go({ filter })} />

      <Text size="sm" my="xs" role="status" data-testid="tasks-count" ref={count} tabIndex={-1}>
        {!fresh ? 'Loading tasks…' : fresh.failed ? '' : `${countText(fresh.total, fresh.capped)} task${fresh.total === 1 && !fresh.capped ? '' : 's'}${fresh.nextCursor ? `, ${loadedCount} loaded` : ''}`}
      </Text>

      {/* Always there, so the hint is announced when it appears. */}
      <Text size="sm" role="status" data-testid="tasks-title-only">
        {fresh?.titleOnly ? 'Searching titles; type 3+ letters to search descriptions' : ''}
      </Text>

      {fresh?.failed ? (
        <Group gap="xs">
          <Text size="sm" c="red" role="alert" data-testid="tasks-load-error">
            Could not load the tasks.
          </Text>
          <Button size="compact-md" variant="default" onClick={reload}>
            Try again
          </Button>
        </Group>
      ) : !fresh ? null : state.layout === 'board' ? (
        <TaskBoard by={state.boardBy} rows={fresh.rows} counts={fresh.groups} capped={fresh.capped} options={options} onMoved={moved} onStale={reload} />
      ) : !fresh.rows.length ? (
        <div className={state.filter.clauses.length ? undefined : 'gg-card'} style={state.filter.clauses.length ? undefined : { textAlign: 'center', padding: '32px 10px' }}>
          <Text size={state.filter.clauses.length ? 'sm' : 'lg'} fw={state.filter.clauses.length ? undefined : 700} data-testid="task-empty">
            {state.filter.clauses.length ? 'No tasks match these filters.' : 'No tasks yet'}
          </Text>
          <Hint>{state.filter.clauses.length ? 'Change or remove a filter to see more of this project\u2019s tasks.' : 'Type a title above and press Enter. Tasks you assign to yourself also show up in My tasks.'}</Hint>
          {state.filter.clauses.length ? null : (
            <Button mt="xs" data-testid="task-empty-add" onClick={() => document.querySelector<HTMLInputElement>('[data-testid="task-title"]')?.focus()}>
              Add your first task
            </Button>
          )}
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <Table aria-label="Tasks" data-testid="task-table">
            <TableThead>
              <TableTr>
                {COLUMNS.map((c) => {
                  const sorted = c.sort === state.sort.key
                  return (
                    <TableTh key={c.title} scope="col" aria-sort={sorted ? (state.sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                      {c.sort ? (
                        <Button variant="subtle" size="compact-sm" data-testid={`task-sort-${c.sort}`} onClick={() => go({ sort: { key: c.sort!, dir: sorted && state.sort.dir === 'asc' ? 'desc' : 'asc' } })}>
                          {c.title}
                          <span aria-hidden="true">{sorted ? (state.sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</span>
                        </Button>
                      ) : (
                        c.title
                      )}
                    </TableTh>
                  )
                })}
              </TableTr>
            </TableThead>
            {groups ? (
              groups.map((g) => (
                <TableTbody key={String(g.key)}>
                  <TableTr data-testid="task-group-row" data-key={g.key ?? ''}>
                    <TableTh colSpan={COLUMNS.length} scope="colgroup">
                      {groupLabel(state.groupBy!, g.key, options)} ({loadedText(g.rows.length, g.count, fresh!.capped)})
                    </TableTh>
                  </TableTr>
                  {g.rows.map((r) => row(r, `${g.key}:${r.id}`))}
                </TableTbody>
              ))
            ) : (
              <TableTbody>{fresh.rows.map((r) => row(r, String(r.id)))}</TableTbody>
            )}
          </Table>
        </div>
      )}
      {fresh?.nextCursor ? (
        <Button mt="xs" variant="default" loading={loadingMore} data-testid="tasks-more" onClick={() => void more()}>
          Load more tasks
        </Button>
      ) : null}
      {moreFailed ? (
        <Text size="sm" c="red" role="alert">
          Could not load more tasks.
        </Text>
      ) : null}
    </div>
  )
}
