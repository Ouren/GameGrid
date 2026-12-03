'use client'

/**
 * What is left of a task's GitHub section once the fields are merged into the page: for a linked task, the
 * pull requests and commits that mention the issue and Unlink; for a task with no link, the form that links
 * an existing issue (creating one is the floating Send button's job). Remote text is shown as plain text
 * only; links open in the system browser (target _blank, which the desktop app hands to the OS).
 */
import { Alert, Button, Group, NativeSelect, Stack, Text, TextInput, Title } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useRef, useState } from 'react'

import { Hint } from '@/components/app/PageHeader'
import { ServiceTitle } from '@/components/app/TrackerMark'
import { apiSend } from '@/components/app/taskApi'

import { useTaskSync } from '../sync/TaskSync'
import { escapeCancels, useReturnFocus } from './useReturnFocus'
import { changeLine, commitLine, issueRef, type LinkPreview, type TaskConnection, type TaskGithubData } from './githubTasksView'

type Named = { id: number; name: string }

/** A link to GitHub: always the system browser, never inside the app. */
function Outside({ href, children, testId }: { href: string; children: React.ReactNode; testId?: string }) {
  return href.startsWith('https://') ? (
    <a className="gg-link" href={href} target="_blank" rel="noreferrer noopener" data-testid={testId} style={{ overflowWrap: 'anywhere' }}>
      {children}
    </a>
  ) : (
    <span data-testid={testId}>{children}</span>
  )
}

function Linked({ data, taskId, onChanged }: { data: TaskGithubData; taskId: number; onChanged: () => void }) {
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const unlinkButton = useReturnFocus(confirming)
  if (!data.link) return null
  const unlink = async () => {
    setBusy(true)
    const r = await apiSend(`/runtime/tasks/${taskId}/unlink`, 'POST', undefined, 'Could not unlink.')
    setBusy(false)
    if (!r.ok) return setError(r.error)
    onChanged()
  }
  return (
    <Stack gap="xs" data-testid="tgh-linked">
      {data.willClose.length ? (
        <Text size="sm" data-testid="tgh-will-close">
          Will close: {data.willClose.join(', ')}
        </Text>
      ) : null}
      {data.pulls.length ? (
        <div>
          <Text size="sm" fw={500}>
            Pull requests that mention it
          </Text>
          <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="tgh-pulls">
            {data.pulls.map((p) => (
              <li key={`${p.repo}#${p.number}`}>
                <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                  <Outside href={p.url}>{issueRef(p.repo, p.number)}</Outside> {p.title} ({p.state}){p.closes ? ', will close it' : ''}
                </Text>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {data.commits.length ? (
        <div>
          <Text size="sm" fw={500}>
            Commits that mention it
          </Text>
          <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="tgh-commits">
            {data.commits.map((c) => (
              <li key={c.oid}>
                <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                  {commitLine(c)}
                </Text>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {error ? (
        <Text size="sm" c="red" role="alert">
          {error}
        </Text>
      ) : null}
      {confirming ? (
        <Group gap="xs" role="group" aria-label="Unlink from GitHub?" onKeyDown={escapeCancels(() => setConfirming(false))}>
          <Text size="sm">Unlink? The task stays as it is now, as a local task. Nothing changes on GitHub.</Text>
          <Button type="button" size="compact-md" color="red" loading={busy} data-testid="tgh-unlink-confirm" onClick={() => void unlink()}>
            Unlink
          </Button>
          <Button type="button" size="compact-md" variant="subtle" autoFocus onClick={() => setConfirming(false)}>
            Keep
          </Button>
        </Group>
      ) : (
        <div>
          <Button ref={unlinkButton} type="button" size="compact-md" variant="subtle" data-testid="tgh-unlink" onClick={() => setConfirming(true)}>
            Unlink from GitHub
          </Button>
        </div>
      )}
    </Stack>
  )
}

function LinkForm({ taskId, connections, profiles, onChanged }: { taskId: number; connections: TaskConnection[]; profiles: Named[]; onChanged: () => void }) {
  const [connection, setConnection] = useState(connections[0]?.id ?? 0)
  const [ref, setRef] = useState('')
  const [preview, setPreview] = useState<LinkPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const names = new Map(profiles.map((p) => [p.id, p.name]))
  const previewButton = useRef<HTMLButtonElement>(null)
  const send = async (dryRun: boolean) => {
    if (!ref.trim()) return setError('Paste an issue: #123, owner/repo#123 or its link.')
    setBusy(true)
    setError(null)
    const r = await apiSend<LinkPreview>(`/runtime/tasks/${taskId}/link`, 'POST', { connection, ref: ref.trim(), dryRun }, 'Could not link.')
    setBusy(false)
    if (!r.ok) return setError(r.error)
    if (dryRun) return setPreview(r.doc)
    setPreview(null)
    onChanged()
  }
  return (
    <Stack gap="xs" data-testid="tgh-link-form">
      <form
        aria-label="Link to a GitHub issue"
        onSubmit={(e) => {
          e.preventDefault()
          void send(true)
        }}
      >
        <Group gap="xs" align="flex-end">
          {connections.length > 1 ? (
            <NativeSelect size="xs" label="Connection" value={String(connection)} onChange={(e) => (setConnection(Number(e.currentTarget.value)), setPreview(null))} data={connections.map((c) => ({ value: String(c.id), label: c.repos.map((r) => r.fullName).join(', ') }))} />
          ) : null}
          <TextInput
            size="xs"
            label="Issue"
            placeholder="#123, owner/repo#123 or the issue link"
            data-testid="tgh-link-ref"
            maxLength={300}
            value={ref}
            onChange={(e) => {
              setRef(e.currentTarget.value)
              setPreview(null)
            }}
          />
          <Button ref={previewButton} type="submit" size="compact-md" variant="default" loading={busy && !preview} data-testid="tgh-link-preview">
            Preview
          </Button>
        </Group>
      </form>
      {preview ? (
        <Stack gap={4} data-testid="tgh-link-preview-result">
          <Text size="sm">
            <Outside href={preview.item.url}>{issueRef(preview.item.repo, preview.item.number)}</Outside> {preview.item.title} ({preview.item.state})
          </Text>
          {preview.changes.length ? (
            <>
              <Text size="sm" fw={500}>
                Linking replaces:
              </Text>
              <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="tgh-link-changes">
                {preview.changes.map((c) => (
                  <li key={c.field} data-field={c.field}>
                    <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                      {changeLine(c, names)}
                    </Text>
                  </li>
                ))}
              </ul>
              <Hint>Every replaced value, the old description included, is kept in the change log.</Hint>
            </>
          ) : (
            <Text size="sm">Nothing on the task changes.</Text>
          )}
          <Group gap="xs">
            <Button type="button" size="compact-md" loading={busy} data-testid="tgh-link-confirm" onClick={() => void send(false)}>
              {preview.changes.length ? 'Link and replace' : 'Link'}
            </Button>
            <Button type="button" size="compact-md" variant="subtle" onClick={() => (setPreview(null), previewButton.current?.focus())}>
              Cancel
            </Button>
          </Group>
        </Stack>
      ) : null}
      {error ? (
        <Text size="sm" c="red" role="alert" data-testid="tgh-link-error">
          {error}
        </Text>
      ) : null}
    </Stack>
  )
}

export function TaskGithubPanel({ taskId, profiles }: { taskId: number; profiles: Named[] }) {
  const t = useTaskSync()
  const router = useRouter()
  const data = t.data
  // A link or an unlink changes the task itself (its title, its fields), so the page is read again too.
  const changed = () => {
    void t.reload()
    router.refresh()
  }
  // Nothing to say for a project that never connected GitHub and a task with no link.
  if (data === undefined || (data && !data.link && !t.connections.length)) return null
  return (
    <section aria-labelledby="tgh-panel-h" data-testid="tgh-panel" className="gg-card">
      <Title order={2} size="h3" id="tgh-panel-h" mb="xs">
        <ServiceTitle>GitHub</ServiceTitle>
      </Title>
      {data === null ? (
        <Alert color="orange" role="status" data-testid="tgh-panel-error">
          GameGrid could not load this task’s GitHub link.{' '}
          <Button type="button" size="compact-sm" variant="default" onClick={() => void t.reload()}>
            Try again
          </Button>
        </Alert>
      ) : data.link ? (
        <Linked data={data} taskId={taskId} onChanged={changed} />
      ) : (
        <>
          <LinkForm taskId={taskId} connections={t.connections} profiles={profiles} onChanged={changed} />
          <Hint>
            To create a new issue from this task, use the button at the bottom right. Connections are in{' '}
            <Link className="gg-link" href="/settings#h-gh">
              Settings, Connections, GitHub
            </Link>
            .
          </Hint>
        </>
      )}
    </section>
  )
}
