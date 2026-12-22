'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { apiSend } from '@/components/app/taskApi'
import { refreshGithubStatus } from '@/components/app/useGithubStatus'
import { useRuntimeEvents } from '@/components/app/useRuntimeEvents'
import { getTaskGithubJson } from '@/components/tasks/github/RepoPicker'
import type {
  AutoImportMode,
  ConnectionRepo,
  ImportPreview,
  TaskConnection,
} from '@/components/tasks/github/githubTasksView'
import { DEFAULT_ACCOUNT_ID } from '@/github/broker'

export type SyncAnswer = {
  state: string
  items: number
  tasksChanged: number
  tasksImported?: number
  error?: string
} | null

export type ConnectionSaveAnswer = {
  connection: TaskConnection
  added?: string[]
  sync?: SyncAnswer | { state: 'error'; error: string }
  imported?: number
  importError?: string
}

/**
 * Formats the result of a connect, save, or sync request into one user-facing status line.
 * Distinguishes `undefined` (no sync ran, e.g., 0 repos connected) from `null` (sync already running).
 */
export function formatSyncOutcome(
  sync: ConnectionSaveAnswer['sync'],
  prefix: string,
  imported?: number,
  importError?: string,
): { text: string; bad: boolean } {
  if (importError) {
    return { text: `${prefix} ${importError}`, bad: true }
  }
  if (sync === undefined) {
    if ((imported ?? 0) > 0) {
      return { text: `${prefix} ${imported} imported into Tasks.`, bad: false }
    }
    return { text: prefix, bad: false }
  }
  if (sync === null) {
    return { text: 'A sync is already running.', bad: false }
  }
  if (!('items' in sync)) {
    return { text: `${prefix} Could not read issues from GitHub.`, bad: true }
  }
  if (sync.state === 'waiting') {
    return { text: 'GitHub asked GameGrid to wait. Sync resumes automatically.', bad: false }
  }
  if (sync.state === 'error' || sync.state === 'needs-signin' || sync.state === 'paused') {
    return {
      text: sync.error ? `${prefix} Could not sync (${sync.error}).` : `${prefix} Could not sync issues.`,
      bad: true,
    }
  }
  const parts = [`${sync.items} issue${sync.items === 1 ? '' : 's'} read`]
  const totalImported = (sync.tasksImported ?? 0) + (imported ?? 0)
  if (totalImported > 0) parts.push(`${totalImported} imported`)
  if (sync.tasksChanged > 0) parts.push(`${sync.tasksChanged} updated`)
  return { text: `${prefix} ${parts.join(', ')}.`, bad: Boolean(sync.error) }
}

/**
 * Shared client module for reading and mutating one project's Task Connection.
 * Resets state cleanly on `projectId` change, ignores stale responses, and suppresses self-triggered
 * `gg:tasks-changed` reloads.
 */
export function useProjectTaskConnection(
  projectId: number,
  opts?: { subscribeEvents?: boolean; onChanged?: () => void },
) {
  const subscribeEvents = opts?.subscribeEvents ?? true
  const onChangedRef = useRef(opts?.onChanged)
  useEffect(() => {
    onChangedRef.current = opts?.onChanged
  }, [opts?.onChanged])

  const [conn, setConn] = useState<TaskConnection | null | undefined>(undefined)
  const [suggestedRepos, setSuggestedRepos] = useState<string[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)

  const seqRef = useRef(0)
  const lastLocalSyncAtRef = useRef(0)
  const prevProjectRef = useRef(projectId)
  const suppressSelfRef = useRef(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const load = useCallback(async () => {
    const seq = ++seqRef.current
    const r = await getTaskGithubJson<{ connections: TaskConnection[]; suggestedRepos?: string[] }>(
      `/runtime/task-connections?project=${projectId}`,
    )
    if (seq !== seqRef.current) return
    if (r.ok) {
      setConn(r.body.connections[0] ?? null)
      setSuggestedRepos(r.body.suggestedRepos ?? [])
      setLoadError(null)
    } else {
      setLoadError(r.error)
      setConn((prev) => (prev === undefined ? null : prev))
    }
  }, [projectId])

  const scheduleLoad = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null
      void load()
    }, 250)
  }, [load])

  useEffect(
    () => () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
    },
    [],
  )

  useEffect(() => {
    if (prevProjectRef.current !== projectId) {
      prevProjectRef.current = projectId
      seqRef.current++
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
      setConn(undefined)
      setSuggestedRepos([])
      setLoadError(null)
      setNote(null)
    }
    const t = setTimeout(() => void load(), 0)
    const onTasksChanged = () => {
      if (suppressSelfRef.current) return
      scheduleLoad()
    }
    window.addEventListener('gg:tasks-changed', onTasksChanged)
    return () => {
      clearTimeout(t)
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
      window.removeEventListener('gg:tasks-changed', onTasksChanged)
    }
  }, [projectId, load, scheduleLoad])

  useRuntimeEvents(
    (e) => {
      if (!subscribeEvents) return
      if (e.name === 'reconnected') {
        scheduleLoad()
        return
      }
      if (e.name !== 'taskSync') return
      if (Date.now() - lastLocalSyncAtRef.current < 1500) return
      const about = e.data?.projectId
      if (about === undefined || Number(about) === projectId) scheduleLoad()
    },
    ['taskSync'],
  )

  const announceExternal = useCallback(() => {
    suppressSelfRef.current = true
    try {
      window.dispatchEvent(new Event('gg:tasks-changed'))
    } finally {
      suppressSelfRef.current = false
    }
    onChangedRef.current?.()
  }, [])

  const connect = useCallback(
    async (
      repos: ConnectionRepo[],
      options: { autoImport: AutoImportMode; autoMapLogin: boolean },
    ): Promise<{ ok: true; answer: ConnectionSaveAnswer; note: { text: string; bad: boolean } } | { ok: false; error: string }> => {
      setNote(null)
      const r = await apiSend<ConnectionSaveAnswer>(
        '/runtime/task-connections',
        'POST',
        {
          project: projectId,
          accountId: DEFAULT_ACCOUNT_ID,
          repos,
          autoImport: options.autoImport,
          autoMapLogin: options.autoMapLogin,
        },
        'Could not connect GitHub.',
      )
      if (!r.ok) return { ok: false, error: r.error }
      lastLocalSyncAtRef.current = Date.now()
      setConn(r.doc.connection)
      const base = r.doc.connection.repos.length ? 'Connected:' : 'Connected GitHub.'
      const nextNote = formatSyncOutcome(r.doc.sync, base, r.doc.imported, r.doc.importError)
      setNote(nextNote)
      void refreshGithubStatus()
      announceExternal()
      return { ok: true, answer: r.doc, note: nextNote }
    },
    [projectId, announceExternal],
  )

  const saveRepos = useCallback(
    async (
      repos: ConnectionRepo[],
      autoImport?: AutoImportMode,
    ): Promise<{ ok: true; answer: ConnectionSaveAnswer; note: { text: string; bad: boolean } } | { ok: false; error: string }> => {
      if (!conn) return { ok: false, error: 'No connection found.' }
      setNote(null)
      const r = await apiSend<ConnectionSaveAnswer>(
        `/runtime/task-connections/${conn.id}`,
        'PATCH',
        { repos, ...(autoImport !== undefined ? { autoImport } : {}) },
        'Could not save the repos.',
      )
      if (!r.ok) return { ok: false, error: r.error }
      lastLocalSyncAtRef.current = Date.now()
      setConn(r.doc.connection)
      const nextNote = formatSyncOutcome(r.doc.sync, 'Saved repositories.', r.doc.imported, r.doc.importError)
      setNote(nextNote)
      void refreshGithubStatus()
      announceExternal()
      return { ok: true, answer: r.doc, note: nextNote }
    },
    [conn, announceExternal],
  )

  const changeAutoImport = useCallback(
    async (next: AutoImportMode): Promise<{ ok: true; imported: number; note: { text: string; bad: boolean } | null } | { ok: false; error: string }> => {
      if (!conn) return { ok: false, error: 'No connection found.' }
      setBusy(true)
      setNote(null)
      const r = await apiSend<{ connection: TaskConnection; imported?: number; importError?: string }>(
        `/runtime/task-connections/${conn.id}`,
        'PATCH',
        { autoImport: next },
        'Could not update automatic issue sync.',
      )
      setBusy(false)
      if (!r.ok) {
        setNote({ text: r.error, bad: true })
        return { ok: false, error: r.error }
      }
      lastLocalSyncAtRef.current = Date.now()
      setConn(r.doc.connection)
      const imported = r.doc.imported ?? 0
      if (r.doc.importError) {
        const errNote = { text: r.doc.importError, bad: true }
        setNote(errNote)
        return { ok: true, imported, note: errNote }
      }
      if (imported > 0) {
        const okNote = { text: `Imported ${imported} issue${imported === 1 ? '' : 's'} into Tasks.`, bad: false }
        setNote(okNote)
        announceExternal()
        return { ok: true, imported, note: okNote }
      }
      return { ok: true, imported: 0, note: null }
    },
    [conn, announceExternal],
  )

  const syncNow = useCallback(async () => {
    if (!conn) return { ok: false as const, error: 'No connection found.' }
    setBusy(true)
    setNote(null)
    const r = await apiSend<{ connection: TaskConnection; result: SyncAnswer }>(
      `/runtime/task-connections/${conn.id}/sync`,
      'POST',
      undefined,
      'Could not sync issues.',
    )
    setBusy(false)
    if (!r.ok) {
      setNote({ text: r.error, bad: true })
      return { ok: false as const, error: r.error }
    }
    lastLocalSyncAtRef.current = Date.now()
    setConn(r.doc.connection)
    const nextNote = formatSyncOutcome(r.doc.result, 'Synced:')
    setNote(nextNote)
    void refreshGithubStatus()
    announceExternal()
    return { ok: true as const, result: r.doc.result, note: nextNote }
  }, [conn, announceExternal])

  const importOpenNow = useCallback(async () => {
    if (!conn) return { ok: false as const, error: 'No connection found.' }
    setBusy(true)
    setNote(null)
    const r = await apiSend<ImportPreview>(
      `/runtime/task-connections/${conn.id}/import`,
      'POST',
      { filter: { state: 'open' }, dryRun: false },
      'Could not import issues.',
    )
    setBusy(false)
    if (!r.ok) {
      setNote({ text: r.error, bad: true })
      return { ok: false as const, error: r.error }
    }
    const created = r.doc.created ?? 0
    const nextNote = { text: `Imported ${created} issue${created === 1 ? '' : 's'} into Tasks.`, bad: Boolean(r.doc.failed) }
    setNote(nextNote)
    await load()
    announceExternal()
    return { ok: true as const, created, note: nextNote }
  }, [conn, load, announceExternal])

  return {
    conn,
    suggestedRepos,
    loadError,
    busy,
    note,
    setNote,
    load,
    connect,
    saveRepos,
    changeAutoImport,
    syncNow,
    importOpenNow,
  }
}
