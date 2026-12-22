'use client'

import { Button, Group, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useEffect, useRef, useState } from 'react'

import { linkFilesToTask } from './taskApi'
import { queryUrl } from './taskQueryView'
import type { QueryPage, QueryRow } from './taskQueryView'
import { statusWord } from './tasksView'
import { SyncBadge } from '@/components/tasks/sync/SyncBadge'

async function queryTasks(projectId: number | 'all', text: string): Promise<QueryRow[]> {
  const trimmed = text.trim()
  const filter = trimmed
    ? { mode: 'all' as const, clauses: [{ field: 'text' as const, op: 'contains' as const, value: trimmed }] }
    : { mode: 'all' as const, clauses: [] }
  const url = queryUrl(projectId, filter, { sort: 'updated', dir: 'desc', limit: 20 })
  const res = await fetch(url, { cache: 'no-store' })
  const body = (await res.json().catch(() => null)) as QueryPage | null
  if (!res.ok || !body || !Array.isArray(body.rows)) throw new Error('Search failed')
  return body.rows
}

/**
 * Searches existing tasks via /runtime/tasks/query and lets the user pick one to link files to.
 * Distinguishes loading, empty results and failed searches so an error never reads as "No tasks match.".
 */
export function TaskPicker({
  onPick,
  excludeIds,
  projectId = 'all',
}: {
  onPick: (taskId: string) => void | Promise<void>
  excludeIds?: readonly (string | number)[]
  projectId?: number | 'all'
}) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<QueryRow[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [pickingId, setPickingId] = useState<string | null>(null)
  const reqId = useRef(0)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const runSearch = (text: string) => {
    const id = ++reqId.current
    setLoading(true)
    setError(false)
    void queryTasks(projectId, text).then(
      (list) => {
        if (!mounted.current || id !== reqId.current) return
        setRows(list)
        setError(false)
        setLoading(false)
      },
      () => {
        if (!mounted.current || id !== reqId.current) return
        setRows(null)
        setError(true)
        setLoading(false)
      },
    )
  }

  useEffect(() => {
    const id = ++reqId.current
    let stale = false
    void queryTasks(projectId, '').then(
      (list) => {
        if (stale || !mounted.current || id !== reqId.current) return
        setRows(list)
        setError(false)
        setLoading(false)
      },
      () => {
        if (stale || !mounted.current || id !== reqId.current) return
        setRows(null)
        setError(true)
        setLoading(false)
      },
    )
    return () => {
      stale = true
    }
  }, [projectId])

  const excludeSet = new Set((excludeIds ?? []).map((x) => String(x)))

  const handlePick = async (taskId: string) => {
    setPickingId(taskId)
    try {
      await onPick(taskId)
    } finally {
      if (mounted.current) setPickingId(null)
    }
  }

  return (
    <Stack gap="xs" data-testid="task-picker">
      <Group gap="xs" align="flex-end">
        <TextInput
          size="xs"
          label="Find a task"
          placeholder="Search tasks by title"
          data-testid="task-picker-search"
          value={q}
          maxLength={200}
          onChange={(e) => setQ(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            void runSearch(q)
          }}
        />
        <Button type="button" size="compact-md" variant="default" data-testid="task-picker-submit" onClick={() => void runSearch(q)}>
          Search
        </Button>
      </Group>

      {loading ? (
        <Text size="sm" c="dimmed" role="status" data-testid="task-picker-loading">
          Searching tasks…
        </Text>
      ) : error ? (
        <Group gap="xs" role="alert" data-testid="task-picker-error">
          <Text size="sm" c="red">
            Search failed.
          </Text>
          <Button type="button" size="compact-sm" variant="default" data-testid="task-picker-retry" onClick={() => void runSearch(q)}>
            Try again
          </Button>
        </Group>
      ) : rows && rows.length === 0 ? (
        <Text size="sm" role="status" data-testid="task-picker-empty">
          No tasks match.
        </Text>
      ) : rows ? (
        <ul aria-label="Tasks found" data-testid="task-picker-results" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 240, overflowY: 'auto' }}>
          {rows.map((r) => {
            const idStr = String(r.id)
            const already = excludeSet.has(idStr)
            return (
              <li key={r.id} data-testid="task-picker-row" data-task-id={r.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', borderBottom: '1px solid var(--mantine-color-default-border)' }}>
                <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span>
                    {r.title}{' '}
                    <Text span size="xs" c="dimmed">
                      ({statusWord(r.status)})
                    </Text>
                  </span>
                  {r.sync ? <SyncBadge sync={r.sync} showLocal={false} /> : null}
                </span>
                {already ? (
                  <Text span size="xs" c="dimmed" data-testid="task-picker-already">
                    Already linked
                  </Text>
                ) : (
                  <Button type="button" size="compact-sm" variant="subtle" loading={pickingId === idStr} data-testid="task-picker-pick" data-task-id={r.id} onClick={() => void handlePick(idStr)}>
                    Link
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
    </Stack>
  )
}

/** Control on a file's page to link the file to an existing task without duplicating links. */
export function FileTaskLink({ fileId, projectId, linkedTaskIds }: { fileId: number; projectId: number; linkedTaskIds: number[] }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [linked, setLinked] = useState<number[]>(linkedTaskIds)
  const [msg, setMsg] = useState<{ text: string; bad: boolean; taskId?: string } | null>(null)

  const handlePick = async (taskId: string) => {
    setMsg(null)
    try {
      const res = await linkFilesToTask(taskId, [fileId])
      const numId = Number(taskId)
      if (Number.isInteger(numId)) setLinked((prev) => (prev.includes(numId) ? prev : [...prev, numId]))
      if (res.added > 0) {
        setMsg({ text: 'Linked to task.', bad: false, taskId })
        router.refresh()
      } else {
        setMsg({ text: 'Already linked.', bad: false, taskId })
      }
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'Could not link to the task.', bad: true })
    }
  }

  return (
    <Stack gap="xs" mb="xs">
      <div>
        <Button type="button" size="compact-sm" variant="default" aria-expanded={open} data-testid="file-link-task-open" onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide task picker' : 'Link to a task'}
        </Button>
      </div>
      {open ? <TaskPicker projectId={projectId} excludeIds={linked} onPick={handlePick} /> : null}
      {msg ? (
        <Text size="sm" c={msg.bad ? 'red' : 'dimmed'} role={msg.bad ? 'alert' : 'status'} data-testid="file-link-task-message">
          {msg.text}{' '}
          {msg.taskId ? (
            <Link prefetch={false} className="gg-link" href={`/tasks/${msg.taskId}`}>
              Open task
            </Link>
          ) : null}
        </Text>
      ) : null}
    </Stack>
  )
}
