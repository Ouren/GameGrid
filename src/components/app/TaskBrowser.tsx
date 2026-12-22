'use client'

import { Button, Group, NativeSelect, SegmentedControl, Skeleton, Stack, Table, TableTbody, TableTh, TableThead, TableTr, Text } from '@mantine/core'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { MINE_BOARD_BYS, PROJECT_BOARD_BYS, TASK_BOARD_BYS, TASK_GROUP_BYS, TASK_SORT_KEYS, isTaskView, readTaskFilter, taskFilterGroupSchema, updateUrlParams, writeTaskFilter } from '@/prefs/filterState'
import type { TaskFilterClause, TaskFilterGroup, TaskView } from '@/prefs/filterState'
import { MINE_DEFAULT_FILTER } from '@/tasks/taskFilter'
import { useScopedViews } from './useScopedViews'

import { useListMemory } from './BackLink'
import { EmptyState } from './EmptyState'
import { SavedViews } from './SavedViews'
import { TaskBoard } from './TaskBoard'
import type { BoardBy } from './TaskBoard'
import { TaskFilterBar } from './TaskFilterBar'
import type { TaskOptions } from './taskDetailView'
import { AssigneePeople } from './AssigneePeople'
import type { FieldDef } from './CustomFieldsForm'
import { apiSend } from './taskApi'
import { NewTask } from './TaskList'
import { TaskSearch } from './TaskSearch'
import { countText, groupLabel, groupRows, loadedText, queryUrl, rowKeys } from './taskQueryView'
import type { GroupCount, QueryPage, QueryRow, QuickCounts } from './taskQueryView'
import { PRIORITY_GLYPH, PRIORITY_LABEL, STATUS_COLOR, STATUS_GLYPH, TASK_STATUSES, dueState, dueText, safeColor, statusWord } from './tasksView'
import type { ProjectTrackerInfo } from './tasksView'
import { SyncBadge } from '@/components/tasks/sync/SyncBadge'
import { TasksSyncBar } from '@/components/tasks/sync/TasksSyncBar'
import { useRuntimeEvents } from './useRuntimeEvents'

const DATE_FMT = new Intl.DateTimeFormat()

interface TaskRowProps {
  r: QueryRow
  mine: boolean
  showTracker: boolean
  saving: boolean
  hasProfiles: boolean
  statusOptions: { value: string; label: string }[]
  profileOptions: { value: string; label: string }[]
  profileNameById: Map<number, string>
  milestoneNameById: Map<number, string>
  labelById: Map<number, { id: number; name: string; color?: string | null }>
  projectNameById: Map<number, string>
  onUpdate: (id: number, patch: { status?: string; assignees?: number[] }) => void
}

const TaskRow = React.memo(function TaskRow({
  r,
  mine,
  showTracker,
  saving,
  hasProfiles,
  statusOptions,
  profileOptions,
  profileNameById,
  milestoneNameById,
  labelById,
  projectNameById,
  onUpdate,
}: TaskRowProps) {
  const singleAssignee = r.assignees.length === 1 ? String(r.assignees[0]) : r.assignees.length > 1 ? 'multi' : ''
  const hasExternalPeople = Boolean(r.people?.some((p) => p.avatar || p.login !== null))
  const assigneeData = useMemo(
    () =>
      r.assignees.length > 1
        ? [
            { value: '', label: 'Unassigned' },
            { value: 'multi', label: r.assignees.map((a) => profileNameById.get(a) ?? '').filter(Boolean).join(', ') },
            ...profileOptions.filter((o) => o.value !== ''),
          ]
        : profileOptions,
    [r.assignees, profileNameById, profileOptions],
  )
  return (
    <tr className="mantine-Table-tr gg-fast-tr" data-testid="task-row" data-id={r.id} data-status={r.status}>
      <td className="mantine-Table-td gg-fast-td" style={{ overflowWrap: 'anywhere', minWidth: 220 }}>
        <Link className="gg-link" prefetch={false} href={`/tasks/${r.id}`} data-testid="task-row-title" style={{ fontWeight: 600 }}>
          {r.title}
        </Link>
      </td>
      <td className="mantine-Table-td gg-fast-td">
        <span data-testid="task-status-badge" data-status={r.status} style={{ display: 'inline-block', border: `2px solid var(--mantine-color-${STATUS_COLOR[r.status] ?? 'gray'}-7)`, borderRadius: 4 }}>
          <select
            className="gg-task-status-select"
            aria-label={`Status for ${r.title}`}
            data-testid="task-row-status"
            disabled={saving}
            value={r.status}
            onChange={(e) => onUpdate(r.id, { status: e.currentTarget.value })}
          >
            {statusOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </span>
      </td>
      {showTracker ? (
        <td className="mantine-Table-td gg-fast-td" data-testid="task-row-tracker">
          <SyncBadge sync={r.sync ?? null} />
        </td>
      ) : null}
      {mine ? (
        <td className="mantine-Table-td gg-fast-td" data-testid="task-project" style={{ whiteSpace: 'nowrap' }}>
          {r.projectName || (r.project ? (projectNameById.get(r.project) ?? '') : '')}
        </td>
      ) : null}
      <td className="mantine-Table-td gg-fast-td">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap' }}>
          {hasExternalPeople && r.people ? <AssigneePeople people={r.people} /> : null}
          {hasProfiles ? (
            <select
              className="gg-task-select"
              aria-label={`Assignee for ${r.title}`}
              data-testid="task-row-assignee"
              disabled={saving}
              value={singleAssignee}
              onChange={(e) => {
                const val = e.currentTarget.value
                if (val === 'multi') return
                onUpdate(r.id, { assignees: val ? [Number(val)] : [] })
              }}
            >
              {assigneeData.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : r.people ? (
            <AssigneePeople people={r.people} />
          ) : (
            r.assignees.map((a) => profileNameById.get(a) ?? '').filter(Boolean).join(', ')
          )}
        </div>
      </td>
      <td className="mantine-Table-td gg-fast-td" style={{ whiteSpace: 'nowrap' }}>
        {r.priority === 'none' ? null : (
          <>
            <span aria-hidden="true">{PRIORITY_GLYPH[r.priority]} </span>
            {PRIORITY_LABEL[r.priority] ?? r.priority}
          </>
        )}
      </td>
      <td className="mantine-Table-td gg-fast-td" style={{ whiteSpace: 'nowrap' }}>
        <span className={`gg-due-${dueState(r.dueDate, r.status)}`}>{dueText(r.dueDate, r.status)}</span>
      </td>
      {mine ? null : <td className="mantine-Table-td gg-fast-td">{r.milestone === null ? '' : (milestoneNameById.get(r.milestone) ?? '')}</td>}
      {mine ? null : (
        <td className="mantine-Table-td gg-fast-td">
          {r.labels.map((id) => {
            const lbl = labelById.get(id)
            return (
              <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginRight: 8, whiteSpace: 'nowrap' }}>
                <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 2, background: safeColor(lbl?.color) ?? 'transparent', border: '1px solid var(--mantine-color-default-border)' }} />
                {lbl?.name ?? ''}
              </span>
            )
          })}
        </td>
      )}
      <td className="mantine-Table-td gg-fast-td" style={{ whiteSpace: 'nowrap' }}>{DATE_FMT.format(new Date(r.updatedAt))}</td>
    </tr>
  )
})

const TRACKER_QUICK_CHIPS: { key: 'unsent' | 'conflict'; label: string; clause: TaskFilterClause }[] = [
  { key: 'unsent', label: 'Not sent', clause: { field: 'sync', op: 'is', value: 'unsent' } },
  { key: 'conflict', label: 'Needs a choice', clause: { field: 'sync', op: 'is', value: 'conflict' } },
]

type SortKey = (typeof TASK_SORT_KEYS)[number]
const GROUP_WORD: Record<string, string> = { status: 'Status', assignee: 'Assignee', milestone: 'Milestone', label: 'Label', priority: 'Priority', when: 'When', project: 'Project' }
/** My tasks: the columns it shows (a task's milestone and labels belong to its project, so they stay on its page). */
const MINE_COLUMNS: { title: string; sort?: SortKey }[] = [
  { title: 'Title', sort: 'title' },
  { title: 'Status', sort: 'status' },
  { title: 'Project', sort: 'project' },
  { title: 'Assignees' },
  { title: 'Priority', sort: 'priority' },
  { title: 'Due', sort: 'due' },
  { title: 'Updated', sort: 'updated' },
]
/** The chips over My tasks: each one is a plain filter clause. */
export const QUICK_CHIPS: { key: keyof QuickCounts; label: string; clause: TaskFilterClause }[] = [
  { key: 'overdue', label: 'Overdue', clause: { field: 'due', op: 'is', value: 'overdue' } },
  { key: 'today', label: 'Today', clause: { field: 'due', op: 'is', value: 'today' } },
  { key: 'next7Days', label: 'Next 7 days', clause: { field: 'due', op: 'is', value: 'next-7-days' } },
  { key: 'inProgress', label: 'In progress', clause: { field: 'status', op: 'is', value: 'in-progress' } },
  { key: 'inReview', label: 'In review', clause: { field: 'status', op: 'is', value: 'in-review' } },
  { key: 'blocked', label: 'Blocked', clause: { field: 'status', op: 'is', value: 'blocked' } },
]
const sameClause = (a: TaskFilterClause, b: TaskFilterClause) => a.field === b.field && a.op === b.op && a.value === b.value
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

/** The text of the filter's search box, or ''. */
export const taskSearchText = (g: TaskFilterGroup): string => g.search ?? ''
/** The filter with its top-level search text replaced by `text` (removed when blank); clauses and mode stay untouched. */
export function withTaskSearch(g: TaskFilterGroup, text: string): TaskFilterGroup {
  const q = text.trim()
  const { search: _prev, ...rest } = g
  return q ? { ...rest, search: q } : rest
}

export function readTaskState(params: URLSearchParams): TaskUrlState {
  const raw = readTaskFilter(params)
  // An old link: /tasks?status=done.
  const status = oneOf(params.get('status'), TASK_STATUSES)
  if (status && !raw.clauses.length) raw.clauses.push({ field: 'status', op: 'is', value: status })
  const q = params.get('q')?.trim() ?? ''
  let filter: TaskFilterGroup = raw
  if (q) {
    const parsed = taskFilterGroupSchema.safeParse({ mode: 'all', clauses: [], search: q })
    if (parsed.success && parsed.data.search) filter = { ...raw, search: parsed.data.search }
  } else if (raw.mode === 'all') {
    // Legacy URLs stored Search in ?c=text:contains:...; in 'all' mode, lift it into `search` (same AND semantics).
    const legacy = raw.clauses.find((c) => c.field === 'text' && c.op === 'contains')
    if (legacy) {
      filter = {
        ...raw,
        clauses: raw.clauses.filter((c) => c !== legacy),
        search: legacy.value,
      }
    }
  }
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
  const q = taskSearchText(s.filter)
  writeTaskFilter(p, { mode: s.filter.mode, clauses: s.filter.clauses })
  if (q) p.set('q', q)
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
  quick?: QuickCounts
  failed: boolean
}

/** The tasks of one project: filtered, sorted and grouped on the server and read a page at a time, as a list or a board. */
export function TaskBrowser({ projectId, options, mine = false, hasConnection = false, onFocusNewTask }: { projectId: number; options: TaskOptions; /** My tasks: every project, the tasks assigned to me, with quick filters. */ mine?: boolean; hasConnection?: boolean; onFocusNewTask?: () => void }) {
  const pathname = usePathname()
  const search = useSearchParams()
  useListMemory(mine ? '/tasks/mine' : '/tasks')
  const { views, otherCount, saveViews } = useScopedViews<TaskView>(
    (v): v is TaskView => isTaskView(v) && Boolean(v.allProjects) === mine,
  )
  const read = readTaskState(new URLSearchParams(search.toString()))
  // Until My tasks has been changed, the URL says nothing and the defaults apply; after the first change the URL says it all.
  const picked: TaskUrlState = mine ? (search.has('v') ? read : { ...read, filter: MINE_DEFAULT_FILTER, groupBy: read.groupBy ?? 'when' }) : read
  // A column choice the page does not offer (an old link) falls back to status.
  const offered: readonly string[] = mine ? MINE_BOARD_BYS : PROJECT_BOARD_BYS
  const state: TaskUrlState = offered.includes(picked.boardBy) ? picked : { ...picked, boardBy: 'status' }
  const go = (patch: Partial<TaskUrlState>) => {
    const written = writeTaskState({ ...state, ...patch })
    const p = new URLSearchParams(written)
    if (mine) p.set('v', '1')
    // The list reads itself from the client, so the URL changes at once, with no trip to the server:
    // a second change made right after builds on the first. Next keeps useSearchParams in step.
    updateUrlParams(pathname, p)
  }
  const group = state.layout === 'board' ? state.boardBy : state.groupBy
  const base = queryUrl(mine ? 'all' : projectId, state.filter, { sort: state.sort.key, dir: state.sort.dir, group, quick: mine })
  const [data, setData] = useState<Loaded | null>(null)
  const [round, setRound] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreFailed, setMoreFailed] = useState(false)
  const [activeView, setActiveView] = useState<string | null>(null)
  const [savingRow, setSavingRow] = useState<number | null>(null)
  const [rowError, setRowError] = useState<string | null>(null)
  const count = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    let stale = false
    void fetchPage(base).then((page) => {
      if (stale) return
      setMoreFailed(false)
      setData({ query: base, rows: page?.rows ?? [], nextCursor: page?.nextCursor ?? null, total: page?.total ?? 0, capped: page?.capped === true, titleOnly: page?.titleOnly === true, groups: page?.groups ?? [], quick: page?.quick, failed: !page })
    })
    return () => {
      stale = true
    }
  }, [base, round])

  // Coalesce burst reload triggers (e.g. manual sync event + SSE taskSync) into one query.
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reload = useCallback(() => {
    if (reloadTimerRef.current !== null) return
    reloadTimerRef.current = setTimeout(() => {
      reloadTimerRef.current = null
      setRound((n) => n + 1)
    }, 150)
  }, [])
  useEffect(
    () => () => {
      if (reloadTimerRef.current !== null) clearTimeout(reloadTimerRef.current)
    },
    [],
  )
  useEffect(() => {
    window.addEventListener('gg:tasks-changed', reload)
    return () => window.removeEventListener('gg:tasks-changed', reload)
  }, [reload])

  useRuntimeEvents(
    (e) => {
      if (e.name === 'reconnected') return reload()
      if (e.name !== 'taskSync') return
      const about = e.data?.projectId
      if (mine || about === undefined || Number(about) === projectId) reload()
    },
    ['taskSync'],
  )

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

  const snapshot = (): Omit<TaskView, 'id' | 'name'> => ({ scope: 'tasks', layout: state.layout, sort: state.sort, filters: state.filter, ...(state.groupBy ? { groupBy: state.groupBy } : {}), boardBy: state.boardBy, ...(mine ? { allProjects: true as const } : {}) })
  const applyView = (v: TaskView) => {
    setActiveView(v.id)
    go({ filter: v.filters, layout: v.layout, sort: v.sort, groupBy: v.groupBy, boardBy: v.boardBy ?? 'status' })
  }
  const active = views.find((v) => v.id === activeView && JSON.stringify(v.filters) === JSON.stringify(state.filter)) ?? null

  const fresh = data && data.query === base ? data : null
  const loadedCount = fresh?.rows.length ?? 0
  const showTracker = Boolean(hasConnection || fresh?.rows.some((r) => Boolean(r.sync)))
  const baseCols = mine ? MINE_COLUMNS : COLUMNS
  const activeCols = showTracker ? [...baseCols.slice(0, 2), { title: 'Tracker' }, ...baseCols.slice(2)] : baseCols

  const statusOptions = useMemo(
    () => TASK_STATUSES.map((s) => ({ value: s, label: `${STATUS_GLYPH[s]} ${statusWord(s)}` })),
    [],
  )
  const profileOptions = useMemo(
    () => options.profiles.map((p) => ({ value: String(p.id), label: p.name })),
    [options.profiles],
  )
  const profileNameById = useMemo(
    () => new Map(options.profiles.map((p) => [p.id, p.name])),
    [options.profiles],
  )
  const milestoneNameById = useMemo(
    () => new Map(options.milestones.map((m) => [m.id, m.name])),
    [options.milestones],
  )
  const labelById = useMemo(
    () => new Map(options.labels.map((l) => [l.id, l])),
    [options.labels],
  )
  const projectNameById = useMemo(
    () => new Map(options.projects.map((p) => [p.id, p.name])),
    [options.projects],
  )

  const baseRef = useRef(base)
  useEffect(() => {
    baseRef.current = base
  }, [base])
  const unassignedProfileOptions = useMemo(
    () => [{ value: '', label: 'Unassigned' }, ...profileOptions],
    [profileOptions],
  )
  const updateRow = useCallback(async (id: number, patch: { status?: string; assignees?: number[] }) => {
    setRowError(null)
    setSavingRow(id)
    const r = await apiSend<{ updatedAt?: string }>(`/api/tasks/${id}`, 'PATCH', patch, 'Could not update the task.')
    setSavingRow(null)
    if (!r.ok) {
      setRowError(r.error)
      return
    }
    setData((d) =>
      d && d.query === baseRef.current
        ? {
            ...d,
            rows: d.rows.map((x) =>
              x.id === id
                ? {
                    ...x,
                    ...(patch.status !== undefined ? { status: patch.status } : {}),
                    ...(patch.assignees !== undefined ? { assignees: patch.assignees, people: undefined } : {}),
                    updatedAt: typeof r.doc?.updatedAt === 'string' ? r.doc.updatedAt : x.updatedAt,
                  }
                : x,
            ),
          }
        : d,
    )
  }, [setData, setRowError, setSavingRow])

  const groups = useMemo(
    () => (fresh && state.layout === 'list' && state.groupBy ? groupRows(state.groupBy, fresh.rows, fresh.groups, options) : null),
    [fresh, state.layout, state.groupBy, options],
  )
  const hasFilters = state.filter.clauses.length > 0 || Boolean(state.filter.search)

  return (
    <div data-testid="task-browser">
      <Group gap="sm" align="flex-end" wrap="wrap" mb="sm">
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
          <NativeSelect aria-label="Group by" data-testid="task-group" value={state.groupBy ?? ''} onChange={(e) => go({ groupBy: oneOf(e.currentTarget.value, TASK_GROUP_BYS) })} data={[{ value: '', label: 'No grouping' }, ...TASK_GROUP_BYS.filter((g) => mine || g !== 'project').map((g) => ({ value: g, label: `Group by ${GROUP_WORD[g]!.toLowerCase()}` }))]} />
        ) : (
          <NativeSelect aria-label="Board columns" data-testid="board-by" value={state.boardBy} onChange={(e) => go({ boardBy: oneOf(e.currentTarget.value, TASK_BOARD_BYS) ?? 'status' })} data={(mine ? MINE_BOARD_BYS : PROJECT_BOARD_BYS).map((g) => ({ value: g, label: `Columns by ${GROUP_WORD[g]!.toLowerCase()}` }))} />
        )}
        <SavedViews<TaskView> views={views} otherCount={otherCount} activeId={active?.id ?? null} snapshot={snapshot} onApply={applyView} onChange={saveViews} onRefresh={reload} />
        <TaskSearch value={taskSearchText(state.filter)} onChange={(text) => go({ filter: withTaskSearch(state.filter, text) })} />
        <TaskFilterBar group={state.filter} options={options} onChange={(filter) => go({ filter })} />
      </Group>
      {mine ? (
        <Group gap="xs" mt="xs" mb="xs" wrap="wrap" role="group" aria-label="Quick filters" data-testid="quick-filters">
          {QUICK_CHIPS.map((c) => {
            const on = state.filter.clauses.some((x) => sameClause(x, c.clause))
            const n = fresh?.quick?.[c.key]
            return (
              <Button
                key={c.key}
                size="compact-md"
                radius="xl"
                variant={on ? 'filled' : 'default'}
                aria-pressed={on}
                data-testid={`quick-${c.key}`}
                onClick={() => go({ filter: { ...state.filter, clauses: on ? state.filter.clauses.filter((x) => !sameClause(x, c.clause)) : [...state.filter.clauses, c.clause] } })}
              >
                <b className="gg-num">{n ?? '…'}</b>&nbsp;{c.label}
              </Button>
            )
          })}
        </Group>
      ) : showTracker ? (
        <Group gap="xs" mt="xs" mb="xs" wrap="wrap" role="group" aria-label="Tracker filters" data-testid="tracker-quick-filters">
          {TRACKER_QUICK_CHIPS.map((c) => {
            const on = state.filter.clauses.some((x) => sameClause(x, c.clause))
            return (
              <Button
                key={c.key}
                size="compact-md"
                radius="xl"
                variant={on ? 'filled' : 'default'}
                aria-pressed={on}
                data-testid={`quick-${c.key}`}
                onClick={() => go({ filter: { ...state.filter, clauses: on ? state.filter.clauses.filter((x) => !sameClause(x, c.clause)) : [...state.filter.clauses, c.clause] } })}
              >
                {c.label}
              </Button>
            )
          })}
        </Group>
      ) : null}

      <Text size="sm" my="xs" role="status" className="gg-num" data-testid="tasks-count" ref={count} tabIndex={-1}>
        {!fresh ? 'Loading tasks…' : fresh.failed ? '' : `${countText(fresh.total, fresh.capped)} task${fresh.total === 1 && !fresh.capped ? '' : 's'}${fresh.nextCursor ? `, ${loadedCount} loaded` : ''}`}
      </Text>

      {/* Always there, so the hint is announced when it appears. */}
      <Text size="sm" role="status" data-testid="tasks-title-only">
        {fresh?.titleOnly ? 'Searching titles; type 3+ letters to search descriptions' : ''}
      </Text>

      {rowError ? (
        <Text size="sm" c="red" role="alert" mb="xs" data-testid="task-row-error">
          {rowError}
        </Text>
      ) : null}

      {fresh?.failed ? (
        <Group gap="xs">
          <Text size="sm" c="red" role="alert" data-testid="tasks-load-error">
            Could not load the tasks.
          </Text>
          <Button size="compact-md" variant="default" onClick={reload}>
            Try again
          </Button>
        </Group>
      ) : !fresh ? (
        <TasksSkeleton />
      ) : state.layout === 'board' ? (
        <TaskBoard showProject={mine} by={state.boardBy} rows={fresh.rows} counts={fresh.groups} capped={fresh.capped} options={options} onMoved={moved} onStale={reload} />
      ) : !fresh.rows.length ? (
        <EmptyState
          icon="tasks"
          testId="task-empty"
          action={
            hasFilters ? (
              <Button variant="default" data-testid="clear-filters" onClick={() => go({ filter: { mode: 'all', clauses: [] } })}>
                Clear filters
              </Button>
            ) : (
              <Button data-testid="task-empty-add" onClick={() => onFocusNewTask?.()}>
                Add your first task
              </Button>
            )
          }
        >
          {hasFilters ? 'No tasks match these filters.' : 'No tasks yet.'}
        </EmptyState>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <Table aria-label="Tasks" data-testid="task-table">
            <TableThead>
              <TableTr>
                {activeCols.map((c) => {
                  const sorted = c.sort === state.sort.key
                  return (
                    <TableTh key={c.title} scope="col" data-testid={c.title === 'Tracker' ? 'col-tracker' : undefined} aria-sort={sorted ? (state.sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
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
                    <TableTh colSpan={activeCols.length} scope="colgroup">
                      {groupLabel(state.groupBy!, g.key, options)} (<span className="gg-num">{loadedText(g.rows.length, g.count, fresh!.capped)}</span>)
                    </TableTh>
                  </TableTr>
                  {g.rows.map((r) => (
                    <TaskRow
                      key={`${g.key}:${r.id}`}
                      r={r}
                      mine={mine}
                      showTracker={showTracker}
                      saving={savingRow === r.id}
                      hasProfiles={options.profiles.length > 0}
                      statusOptions={statusOptions}
                      profileOptions={unassignedProfileOptions}
                      profileNameById={profileNameById}
                      milestoneNameById={milestoneNameById}
                      labelById={labelById}
                      projectNameById={projectNameById}
                      onUpdate={updateRow}
                    />
                  ))}
                </TableTbody>
              ))
            ) : (
              <TableTbody>
                {fresh.rows.map((r) => (
                  <TaskRow
                    key={String(r.id)}
                    r={r}
                    mine={mine}
                    showTracker={showTracker}
                    saving={savingRow === r.id}
                    hasProfiles={options.profiles.length > 0}
                    statusOptions={statusOptions}
                    profileOptions={unassignedProfileOptions}
                    profileNameById={profileNameById}
                    milestoneNameById={milestoneNameById}
                    labelById={labelById}
                    projectNameById={projectNameById}
                    onUpdate={updateRow}
                  />
                ))}
              </TableTbody>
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

export function TasksSkeleton() {
  return (
    <Stack gap="xs" aria-busy="true" data-testid="tasks-skeleton">
      <Skeleton height={32} />
      <Skeleton height={32} />
      <Skeleton height={32} />
    </Stack>
  )
}

/** Pairs the quick-add card with the task browser so empty-state focus uses a React ref instead of a DOM query. */
export function TasksWorkspace({
  projectId,
  options,
  defs,
  mine = false,
  defaultAssignees,
  tracker,
}: {
  projectId: number
  options: TaskOptions
  defs: FieldDef[]
  mine?: boolean
  defaultAssignees?: number[]
  tracker?: ProjectTrackerInfo
}) {
  const titleRef = useRef<HTMLInputElement>(null)
  return (
    <>
      {!mine ? <TasksSyncBar projectId={projectId} /> : null}
      <NewTask
        projectId={projectId}
        assets={options.assets.map((a) => ({ id: a.id, label: a.name }))}
        versions={options.versions.map((v) => ({ id: v.id, label: v.name }))}
        profiles={options.profiles.map((p) => ({ id: p.id, label: p.name }))}
        milestones={options.milestones.map((m) => ({ id: m.id, label: m.name }))}
        labels={options.labels.map((l) => ({ id: l.id, label: l.name, color: l.color }))}
        defs={defs}
        defaultAssignees={defaultAssignees}
        createTarget={tracker?.createTarget}
        availableTargets={tracker?.availableTargets}
        titleRef={titleRef}
      />
      <Suspense fallback={<TasksSkeleton />}>
        <TaskBrowser key={mine ? 'mine' : projectId} projectId={projectId} options={options} mine={mine} hasConnection={tracker?.hasConnection} onFocusNewTask={() => titleRef.current?.focus()} />
      </Suspense>
    </>
  )
}
