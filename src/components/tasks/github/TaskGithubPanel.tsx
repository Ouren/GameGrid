'use client'

/**
 * A task's GitHub link (T2 S3; contract §4.5, §5 and §7): the linked issue with its state, labels,
 * pull requests and commits, and Unlink; or, for a task with no link, Link with a preview of every
 * field the issue would replace. Remote text is shown as plain text only; links open in the
 * system browser (target _blank, which the desktop app hands to the OS).
 */
import { Alert, Badge, Button, Group, NativeSelect, Stack, Text, TextInput, Title } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { Hint } from '@/components/app/PageHeader'
import { apiSend } from '@/components/app/taskApi'

import { IssueCreate, IssueEdit } from './IssueWrites'
import { escapeCancels, useReturnFocus } from './useReturnFocus'
import { changeLine, commitLine, issueRef, syncStateText, type CreateWrites, type LinkedWrites, type LinkPreview, type TaskConnection, type TaskGithubData } from './githubTasksView'

type Named = { id: number; name: string }

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' })
    return r.ok ? ((await r.json()) as T) : null
  } catch {
    return null
  }
}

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
  const { link, item } = data
  if (!link) return null
  const state = syncStateText(link, item)
  const unlink = async () => {
    setBusy(true)
    const r = await apiSend(`/runtime/tasks/${taskId}/unlink`, 'POST', undefined, 'Could not unlink.')
    setBusy(false)
    if (!r.ok) return setError(r.error)
    onChanged()
  }
  return (
    <Stack gap="xs" data-testid="tgh-linked">
      {item ? (
        <Group gap="xs" align="center">
          <Badge variant="light" color={item.state === 'closed' ? 'grape' : 'green'} data-testid="tgh-issue-state">
            {item.kind === 'pull' ? 'Pull request' : 'Issue'} {item.state === 'closed' ? 'closed' : 'open'}
          </Badge>
          <Outside href={item.url} testId="tgh-issue-link">
            {issueRef(item.repo, item.number)}
          </Outside>
          <Text size="sm" style={{ overflowWrap: 'anywhere' }} data-testid="tgh-issue-title">
            {item.title}
          </Text>
        </Group>
      ) : null}
      {state.attention ? (
        <Alert color="orange" role="status" data-testid="tgh-link-state">
          {state.text}
        </Alert>
      ) : (
        <Text size="sm" c="dimmed" role="status" data-testid="tgh-link-state">
          {state.text}
        </Text>
      )}
      {item && (item.labels.length || item.milestone) ? (
        <Group gap={4} aria-label="On GitHub">
          {item.labels.map((l) => (
            <Badge key={l} variant="outline" size="sm" data-testid="tgh-issue-label">
              {l}
            </Badge>
          ))}
          {item.milestone ? (
            <Badge variant="outline" size="sm" color="gray">
              Milestone: {item.milestone}
            </Badge>
          ) : null}
        </Group>
      ) : null}
      <Hint>The title, description, open or closed state and matched assignees come from GitHub. Priority, due date, GameGrid’s own labels, milestone and linked files stay yours.</Hint>
      {data.writes && 'began' in data.writes && item && !item.missing ? <IssueEdit taskId={taskId} connection={link.connection} repo={item.repo} writes={data.writes as LinkedWrites} body={item.body} issueUrl={item.url} onChanged={onChanged} /> : null}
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

export function TaskGithubPanel({ taskId, projectId, profiles }: { taskId: number; projectId: number; profiles: Named[] }) {
  const router = useRouter()
  const [data, setData] = useState<TaskGithubData | null | undefined>(undefined)
  const [connections, setConnections] = useState<TaskConnection[]>([])
  const load = useCallback(async () => {
    const [d, c] = await Promise.all([getJson<TaskGithubData>(`/runtime/tasks/${taskId}/github`), getJson<{ connections: TaskConnection[] }>(`/runtime/task-connections?project=${projectId}`)])
    setData(d)
    setConnections((c?.connections ?? []).filter((x) => x.repos.length))
  }, [taskId, projectId])
  useEffect(() => {
    const t = setTimeout(() => void load(), 0)
    return () => clearTimeout(t)
  }, [load])
  const changed = () => {
    void load()
    router.refresh()
  }

  // Nothing to say for a project that never connected GitHub and a task with no link.
  if (data === undefined || (data && !data.link && !connections.length)) return null
  return (
    <section aria-labelledby="tgh-panel-h" data-testid="tgh-panel">
      <Title order={2} size="h3" id="tgh-panel-h" mb="xs">
        GitHub
      </Title>
      {data === null ? (
        <Alert color="orange" role="status" data-testid="tgh-panel-error">
          GameGrid could not load this task’s GitHub link.{' '}
          <Button type="button" size="compact-sm" variant="default" onClick={() => void load()}>
            Try again
          </Button>
        </Alert>
      ) : data.link ? (
        <Linked data={data} taskId={taskId} onChanged={changed} />
      ) : (
        <>
          {data.writes && 'repos' in data.writes ? <IssueCreate taskId={taskId} writes={data.writes as CreateWrites} onChanged={changed} /> : null}
          <LinkForm taskId={taskId} connections={connections} profiles={profiles} onChanged={changed} />
          <Hint>
            Linked issues keep this task up to date. Connections are in{' '}
            <Link className="gg-link" href="/settings#h-tasks">
              Settings, Tasks
            </Link>
            .
          </Hint>
        </>
      )}
    </section>
  )
}
