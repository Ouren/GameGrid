'use client'

import { Alert, Button, Checkbox, Group, NativeSelect, Stack, Text } from '@mantine/core'
import React, { useCallback, useEffect, useState } from 'react'

import { GithubConnect } from '@/components/app/GithubConnect'
import { apiSend } from '@/components/app/taskApi'
import { connectState } from '@/components/app/githubView'
import { refreshGithubStatus, useGithubStatus } from '@/components/app/useGithubStatus'
import { RepoPicker, getTaskGithubJson } from '@/components/tasks/github/RepoPicker'
import {
  AUTO_IMPORT_LABELS,
  connectionStateText,
  type AutoImportMode,
  type ConnectionRepo,
  type ImportPreview,
  type TaskConnection,
} from '@/components/tasks/github/githubTasksView'
import { formatSyncOutcome, type ConnectionSaveAnswer, type SyncAnswer } from '@/components/tasks/sync/useTaskConnection'
import { DEFAULT_ACCOUNT_ID } from '@/github/broker'

export interface GithubSetupSummary {
  signedIn: boolean
  login?: string
  repos: string[]
  autoImport?: AutoImportMode
  importedCount?: number
}

export function GithubServicePanel({
  projectId,
  projectName,
  onSummaryChange,
  commitPendingRef,
}: {
  projectId: number
  projectName: string
  onSummaryChange: (summary: GithubSetupSummary) => void
  commitPendingRef?: React.MutableRefObject<(() => Promise<boolean>) | null>
}) {
  const { status } = useGithubStatus()
  const signedIn = status ? connectState(status) === 'signed-in' : false
  const [conn, setConn] = useState<TaskConnection | null | undefined>(undefined)
  const [suggestedRepos, setSuggestedRepos] = useState<string[]>([])
  const [autoImport, setAutoImport] = useState<AutoImportMode>('open')
  const [autoMapLogin, setAutoMapLogin] = useState(true)
  const [importedCount, setImportedCount] = useState(0)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [repoNote, setRepoNote] = useState<{ text: string; bad: boolean } | null>(null)
  const [repoError, setRepoError] = useState<string | null>(null)

  const loadConn = useCallback(async () => {
    setLoadError(null)
    const r = await getTaskGithubJson<{ connections: TaskConnection[]; suggestedRepos?: string[] }>(
      `/runtime/task-connections?project=${projectId}`,
    )
    if (r.ok) {
      const existing = r.body.connections[0] ?? null
      setConn(existing)
      setSuggestedRepos(r.body.suggestedRepos ?? [])
      if (existing) setAutoImport(existing.autoImport ?? 'off')
    } else {
      setLoadError(r.error)
    }
  }, [projectId])

  useEffect(() => {
    const t = setTimeout(() => void loadConn(), 0)
    return () => clearTimeout(t)
  }, [loadConn, signedIn])

  useEffect(() => {
    onSummaryChange({
      signedIn,
      login: status?.login,
      repos: conn?.repos.map((r) => r.fullName) ?? [],
      autoImport: conn ? (conn.autoImport ?? 'off') : undefined,
      importedCount,
    })
  }, [signedIn, status?.login, conn, importedCount, onSummaryChange])

  async function saveRepos(repos: ConnectionRepo[]): Promise<string | void> {
    setRepoNote(null)
    setRepoError(null)
    if (conn) {
      const r = await apiSend<ConnectionSaveAnswer>(
        `/runtime/task-connections/${conn.id}`,
        'PATCH',
        { repos, autoImport },
        'Could not save the repos.',
      )
      if (!r.ok) return r.error
      setConn(r.doc.connection)
      setEditing(false)
      const count = (r.doc.sync && 'items' in r.doc.sync ? (r.doc.sync.tasksImported ?? 0) : 0) + (r.doc.imported ?? 0)
      const nextImported = importedCount + count
      if (count > 0) setImportedCount(nextImported)
      onSummaryChange({
        signedIn,
        login: status?.login,
        repos: r.doc.connection.repos.map((x) => x.fullName),
        autoImport: r.doc.connection.autoImport ?? 'off',
        importedCount: nextImported,
      })
      setRepoNote(formatSyncOutcome(r.doc.sync, 'Saved repositories for this project.', r.doc.imported, r.doc.importError))
      void refreshGithubStatus()
      return
    }
    const r = await apiSend<ConnectionSaveAnswer>(
      '/runtime/task-connections',
      'POST',
      {
        project: projectId,
        accountId: DEFAULT_ACCOUNT_ID,
        repos,
        autoImport,
        autoMapLogin: Boolean(status?.login) && autoMapLogin,
      },
      'Could not connect GitHub to this project.',
    )
    if (!r.ok) return r.error
    setConn(r.doc.connection)
    setEditing(false)
    const count = (r.doc.sync && 'items' in r.doc.sync ? (r.doc.sync.tasksImported ?? 0) : 0) + (r.doc.imported ?? 0)
    const nextImported = importedCount + count
    if (count > 0) setImportedCount(nextImported)
    onSummaryChange({
      signedIn,
      login: status?.login,
      repos: r.doc.connection.repos.map((x) => x.fullName),
      autoImport: r.doc.connection.autoImport ?? 'off',
      importedCount: nextImported,
    })
    const base = r.doc.connection.repos.length
      ? `Connected ${r.doc.connection.repos.length} repository${r.doc.connection.repos.length === 1 ? '' : 's'}.`
      : 'Connected GitHub.'
    setRepoNote(formatSyncOutcome(r.doc.sync, base, r.doc.imported, r.doc.importError))
    void refreshGithubStatus()
  }

  async function changeAutoImport(next: AutoImportMode) {
    setAutoImport(next)
    if (!conn) return
    setBusy(true)
    setRepoError(null)
    setRepoNote(null)
    const r = await apiSend<{ connection: TaskConnection; imported?: number; importError?: string }>(
      `/runtime/task-connections/${conn.id}`,
      'PATCH',
      { autoImport: next },
      'Could not update automatic issue sync.',
    )
    setBusy(false)
    if (!r.ok) {
      setRepoError(r.error)
      return
    }
    setConn(r.doc.connection)
    if (r.doc.importError) {
      setRepoError(r.doc.importError)
      return
    }
    if ((r.doc.imported ?? 0) > 0) {
      setImportedCount((n) => n + r.doc.imported!)
      setRepoNote({ text: `Imported ${r.doc.imported} issue${r.doc.imported === 1 ? '' : 's'} into Tasks.`, bad: false })
    } else {
      setRepoNote({ text: `Issue sync set to ${AUTO_IMPORT_LABELS[next].toLowerCase()}.`, bad: false })
    }
  }

  async function syncNow() {
    if (!conn) return
    setBusy(true)
    setRepoError(null)
    setRepoNote(null)
    const r = await apiSend<{ connection: TaskConnection; result: SyncAnswer }>(
      `/runtime/task-connections/${conn.id}/sync`,
      'POST',
      undefined,
      'Could not sync issues.',
    )
    setBusy(false)
    if (!r.ok) {
      setRepoError(r.error)
      return
    }
    setConn(r.doc.connection)
    const count = r.doc.result && 'items' in r.doc.result ? (r.doc.result.tasksImported ?? 0) : 0
    if (count > 0) setImportedCount((n) => n + count)
    setRepoNote(formatSyncOutcome(r.doc.result, 'Synced.'))
    void refreshGithubStatus()
  }

  async function importOpenNow() {
    if (!conn) return
    setBusy(true)
    setRepoError(null)
    setRepoNote(null)
    const r = await apiSend<ImportPreview>(
      `/runtime/task-connections/${conn.id}/import`,
      'POST',
      { filter: { state: 'open' }, dryRun: false },
      'Could not import issues.',
    )
    setBusy(false)
    if (!r.ok) {
      setRepoError(r.error)
      return
    }
    const created = r.doc.created ?? 0
    if (created > 0) setImportedCount((n) => n + created)
    setRepoNote({ text: `Imported ${created} issue${created === 1 ? '' : 's'} into Tasks.`, bad: Boolean(r.doc.failed) })
    void loadConn()
  }

  const openImportable = conn ? (conn.importable?.openCount ?? conn.importable?.count ?? 0) : 0

  return (
    <fieldset className="gg-wiz-group" data-testid="setup-github-panel">
      <legend>GitHub setup</legend>
      <Stack gap="sm">
        <GithubConnect />

        {signedIn ? (
          <Stack gap="xs" pt="xs" style={{ borderTop: '1px solid var(--gg-wiz-mid)' }}>
            <Text size="sm" fw={700}>
              Repositories for {projectName} (optional)
            </Text>
            {loadError ? (
              <Group gap="xs">
                <Text size="xs" role="alert" style={{ color: 'var(--mantine-color-error)' }}>
                  {loadError}
                </Text>
                <Button type="button" size="compact-xs" variant="default" onClick={() => void loadConn()}>
                  Try again
                </Button>
              </Group>
            ) : conn === undefined ? (
              <Text size="xs" role="status">
                Checking project repositories…
              </Text>
            ) : !conn || editing ? (
              <Stack gap="xs">
                <NativeSelect
                  size="xs"
                  label="Issue sync"
                  data-testid="setup-github-auto-import"
                  value={autoImport}
                  onChange={(e) => setAutoImport(e.currentTarget.value as AutoImportMode)}
                  data={[
                    { value: 'open', label: 'Automatically sync open issues as tasks' },
                    { value: 'all', label: 'Automatically sync all issues (open and closed)' },
                    { value: 'off', label: 'Read only (import manually later)' },
                  ]}
                />
                {!conn && status?.login ? (
                  <Checkbox
                    size="xs"
                    data-testid="setup-github-auto-map"
                    checked={autoMapLogin}
                    onChange={(e) => setAutoMapLogin(e.currentTarget.checked)}
                    label={`Match @${status.login} to my profile so assigned issues appear in My tasks`}
                  />
                ) : null}
                <RepoPicker
                  chosen={conn?.repos ?? []}
                  suggestedRepos={suggestedRepos}
                  commitRef={commitPendingRef}
                  saveLabel={conn ? 'Save repos' : 'Connect'}
                  onCancel={conn ? () => setEditing(false) : undefined}
                  onSave={saveRepos}
                />
              </Stack>
            ) : (
              <Stack gap="xs">
                <Text size="xs" data-testid="setup-github-connected">
                  Linked repositories: {conn.repos.length ? conn.repos.map((r) => r.fullName).join(', ') : 'None selected yet'}
                </Text>
                <Text size="xs" style={{ color: 'var(--gg-wiz-muted)' }}>
                  {connectionStateText(conn).text}
                </Text>
                <Group gap="xs" align="flex-end" wrap="wrap">
                  <NativeSelect
                    size="xs"
                    aria-label="Issue sync mode"
                    data-testid="setup-github-auto-import"
                    disabled={busy}
                    value={conn.autoImport ?? 'off'}
                    onChange={(e) => void changeAutoImport(e.currentTarget.value as AutoImportMode)}
                    data={[
                      { value: 'open', label: AUTO_IMPORT_LABELS.open },
                      { value: 'all', label: AUTO_IMPORT_LABELS.all },
                      { value: 'off', label: AUTO_IMPORT_LABELS.off },
                    ]}
                  />
                  <Button type="button" size="compact-xs" variant="default" loading={busy} disabled={!conn.repos.length} onClick={() => void syncNow()} data-testid="setup-github-sync-now">
                    Sync now
                  </Button>
                  {openImportable > 0 ? (
                    <Button type="button" size="compact-xs" loading={busy} onClick={() => void importOpenNow()} data-testid="setup-github-import-now">
                      Import {openImportable} issue{openImportable === 1 ? '' : 's'}
                    </Button>
                  ) : null}
                  <Button type="button" size="compact-xs" variant="default" onClick={() => setEditing(true)} data-testid="setup-github-change-repos">
                    Change repos
                  </Button>
                </Group>
              </Stack>
            )}
            {repoError ? (
              <Alert color="red" role="alert" data-testid="setup-github-repo-error">
                {repoError}
              </Alert>
            ) : null}
            {repoNote ? (
              <Alert color={repoNote.bad ? 'red' : 'green'} role={repoNote.bad ? 'alert' : 'status'} data-testid={repoNote.bad ? 'setup-github-repo-error' : 'setup-github-repo-note'}>
                {repoNote.text}
              </Alert>
            ) : null}
          </Stack>
        ) : null}
      </Stack>
    </fieldset>
  )
}
