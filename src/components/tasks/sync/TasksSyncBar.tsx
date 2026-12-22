'use client'

import { Alert, Button, Checkbox, Group, NativeSelect, Stack, Text } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useCallback, useState } from 'react'

import { connectState } from '@/components/app/githubView'
import { TrackerMark } from '@/components/app/TrackerMark'
import { useGithubStatus } from '@/components/app/useGithubStatus'
import { RepoPicker } from '@/components/tasks/github/RepoPicker'
import {
  AUTO_IMPORT_LABELS,
  connectionStateText,
  type AutoImportMode,
  type ConnectionRepo,
} from '@/components/tasks/github/githubTasksView'

import { useProjectTaskConnection } from './useTaskConnection'

/**
 * Compact issue-sync bar mounted above the `/tasks` workspace: connects repositories inline, exposes
 * one-click Sync now and Import N open issues actions, and lets producers toggle automatic issue import.
 */
export function TasksSyncBar({ projectId }: { projectId: number }) {
  return <TasksSyncBarInner key={projectId} projectId={projectId} />
}

function TasksSyncBarInner({ projectId }: { projectId: number }) {
  const router = useRouter()
  const { status } = useGithubStatus()
  const onChanged = useCallback(() => router.refresh(), [router])
  const {
    conn,
    suggestedRepos,
    busy,
    note,
    connect,
    changeAutoImport,
    syncNow,
    importOpenNow,
  } = useProjectTaskConnection(projectId, { onChanged })

  const [picking, setPicking] = useState(false)
  const [autoImportDraft, setAutoImportDraft] = useState<AutoImportMode>('open')
  const [autoMapLogin, setAutoMapLogin] = useState(true)

  const connectInline = async (repos: ConnectionRepo[]): Promise<string | void> => {
    const r = await connect(repos, {
      autoImport: autoImportDraft,
      autoMapLogin: Boolean(status?.login) && autoMapLogin,
    })
    if (!r.ok) return r.error
    setPicking(false)
  }

  if (conn === undefined) return null

  const signedIn = status ? connectState(status) === 'signed-in' : false
  if (conn === null) {
    if (!status || !status.available) return null
    return (
      <div className="gg-card" data-testid="tasks-sync-bar" style={{ padding: '8px 12px', marginBottom: 12 }}>
        {!signedIn ? (
          <Group justify="space-between" align="center" gap="xs" wrap="wrap">
            <Group gap={6}>
              <TrackerMark size={15} />
              <Text size="sm" c="dimmed">
                GitHub isn&rsquo;t signed in yet for this project.
              </Text>
            </Group>
            <Link prefetch={false} href="/settings#h-gh" className="gg-link" style={{ fontSize: 13 }}>
              Connect GitHub
            </Link>
          </Group>
        ) : picking ? (
          <Stack gap="xs">
            <Group justify="space-between" align="center">
              <Text size="sm" fw={600}>
                Connect GitHub repository
              </Text>
            </Group>
            <NativeSelect
              size="xs"
              label="Issue sync"
              data-testid="tasks-connect-auto-import"
              value={autoImportDraft}
              onChange={(e) => setAutoImportDraft(e.currentTarget.value as AutoImportMode)}
              data={[
                { value: 'open', label: AUTO_IMPORT_LABELS.open },
                { value: 'all', label: AUTO_IMPORT_LABELS.all },
                { value: 'off', label: AUTO_IMPORT_LABELS.off },
              ]}
              maw={260}
            />
            {status.login ? (
              <Checkbox
                size="xs"
                checked={autoMapLogin}
                onChange={(e) => setAutoMapLogin(e.currentTarget.checked)}
                label={`Match @${status.login} to my profile`}
              />
            ) : null}
            <RepoPicker
              chosen={[]}
              suggestedRepos={suggestedRepos}
              saveLabel="Connect & sync"
              onCancel={() => setPicking(false)}
              onSave={connectInline}
            />
          </Stack>
        ) : (
          <Group justify="space-between" align="center" gap="xs" wrap="wrap">
            <Group gap={6}>
              <TrackerMark size={15} />
              <Text size="sm" c="dimmed">
                No GitHub repository linked to this project.
              </Text>
            </Group>
            <Button
              type="button"
              size="compact-sm"
              variant="default"
              data-testid="tasks-connect-github"
              onClick={() => setPicking(true)}
            >
              Connect repository
            </Button>
          </Group>
        )}
      </div>
    )
  }

  const state = connectionStateText(conn)
  const openImportable = conn.importable?.openCount ?? conn.importable?.count ?? 0
  const repoLabel = conn.repos.length ? conn.repos.map((r) => r.fullName).join(', ') : 'No repositories selected'

  return (
    <div className="gg-card" data-testid="tasks-sync-bar" style={{ padding: '8px 12px', marginBottom: 12 }}>
      <Stack gap={6}>
        <Group justify="space-between" align="center" gap="xs" wrap="wrap">
          <Group gap={8} wrap="wrap" align="center">
            <TrackerMark size={15} />
            <Text size="sm" fw={600} ff="monospace" style={{ overflowWrap: 'anywhere' }}>
              {repoLabel}
            </Text>
            <Text
              size="xs"
              c={state.attention ? undefined : 'dimmed'}
              style={state.attention ? { color: 'var(--mantine-color-error)', fontWeight: 600 } : undefined}
              data-testid="tasks-sync-state"
            >
              {state.text}
            </Text>
          </Group>
          <Group gap="xs" align="center" wrap="wrap">
            <NativeSelect
              size="xs"
              aria-label="Automatic issue sync"
              data-testid="tasks-auto-import"
              disabled={busy}
              value={conn.autoImport ?? 'off'}
              onChange={(e) => void changeAutoImport(e.currentTarget.value as AutoImportMode)}
              data={[
                { value: 'open', label: AUTO_IMPORT_LABELS.open },
                { value: 'all', label: AUTO_IMPORT_LABELS.all },
                { value: 'off', label: AUTO_IMPORT_LABELS.off },
              ]}
            />
            <Button
              type="button"
              size="compact-sm"
              variant="default"
              loading={busy}
              disabled={!conn.repos.length}
              data-testid="tasks-sync-now"
              onClick={() => void syncNow()}
            >
              Sync now
            </Button>
            {openImportable > 0 ? (
              <Button
                type="button"
                size="compact-sm"
                loading={busy}
                data-testid="tasks-import-now"
                onClick={() => void importOpenNow()}
              >
                Import {openImportable} {openImportable === 1 ? 'issue' : 'issues'}
              </Button>
            ) : null}
            <Link prefetch={false} href="/settings#h-gh" className="gg-link" style={{ fontSize: 12 }}>
              Settings
            </Link>
          </Group>
        </Group>
        {note ? (
          <Alert color={note.bad ? 'red' : 'green'} role={note.bad ? 'alert' : 'status'} py={4} px={8} data-testid="tasks-sync-note">
            <Text size="xs">{note.text}</Text>
          </Alert>
        ) : null}
      </Stack>
    </div>
  )
}
