'use client'

import { Alert, Button, Group, Stack, Text } from '@mantine/core'
import React, { useCallback, useEffect, useState } from 'react'

import { GithubConnect } from '@/components/app/GithubConnect'
import { apiSend } from '@/components/app/taskApi'
import { connectState } from '@/components/app/githubView'
import { refreshGithubStatus, useGithubStatus } from '@/components/app/useGithubStatus'
import { RepoPicker, getTaskGithubJson } from '@/components/tasks/github/RepoPicker'
import type { ConnectionRepo, TaskConnection } from '@/components/tasks/github/githubTasksView'
import { DEFAULT_ACCOUNT_ID } from '@/github/broker'

export interface GithubSetupSummary {
  signedIn: boolean
  login?: string
  repos: string[]
}

export function GithubServicePanel({
  projectId,
  projectName,
  onSummaryChange,
}: {
  projectId: number
  projectName: string
  onSummaryChange: (summary: GithubSetupSummary) => void
}) {
  const { status } = useGithubStatus()
  const signedIn = status ? connectState(status) === 'signed-in' : false
  const [conn, setConn] = useState<TaskConnection | null | undefined>(undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [repoNote, setRepoNote] = useState<string | null>(null)

  const loadConn = useCallback(async () => {
    setLoadError(null)
    const r = await getTaskGithubJson<{ connections: TaskConnection[] }>(`/runtime/task-connections?project=${projectId}`)
    if (r.ok) {
      setConn(r.body.connections[0] ?? null)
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
    })
  }, [signedIn, status?.login, conn, onSummaryChange])

  async function saveRepos(repos: ConnectionRepo[]): Promise<string | void> {
    setRepoNote(null)
    if (conn) {
      const r = await apiSend<{ connection: TaskConnection }>(`/runtime/task-connections/${conn.id}`, 'PATCH', { repos }, 'Could not save the repos.')
      if (!r.ok) return r.error
      setConn(r.doc.connection)
      setEditing(false)
      setRepoNote('Saved repositories for this project.')
      void refreshGithubStatus()
      return
    }
    const r = await apiSend<{ connection: TaskConnection; added?: string[] }>(
      '/runtime/task-connections',
      'POST',
      { project: projectId, accountId: DEFAULT_ACCOUNT_ID, repos },
      'Could not connect GitHub to this project.',
    )
    if (!r.ok) return r.error
    setConn(r.doc.connection)
    setEditing(false)
    setRepoNote(r.doc.connection.repos.length ? `Connected ${r.doc.connection.repos.length} repository${r.doc.connection.repos.length === 1 ? '' : 's'}.` : 'Connected GitHub.')
    void refreshGithubStatus()
  }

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
              <RepoPicker
                chosen={conn?.repos ?? []}
                saveLabel={conn ? 'Save repos' : 'Connect'}
                onCancel={conn ? () => setEditing(false) : undefined}
                onSave={saveRepos}
              />
            ) : (
              <Stack gap="xs">
                <Text size="xs" data-testid="setup-github-connected">
                  Linked repositories: {conn.repos.length ? conn.repos.map((r) => r.fullName).join(', ') : 'None selected yet'}
                </Text>
                <div>
                  <Button type="button" size="compact-xs" variant="default" onClick={() => setEditing(true)} data-testid="setup-github-change-repos">
                    Change repos
                  </Button>
                </div>
              </Stack>
            )}
            {repoNote ? (
              <Alert color="green" role="status" data-testid="setup-github-repo-note">
                {repoNote}
              </Alert>
            ) : null}
          </Stack>
        ) : null}
      </Stack>
    </fieldset>
  )
}
