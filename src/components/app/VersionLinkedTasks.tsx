'use client'

/**
 * The version page's linked tasks as GitHub sees them: each task's status, its issue (number, open or closed)
 * and its Send state, read from the Send plan. Read only: Send stays on the task. When every linked task is
 * finished, it asks "Approve this version?"; the person clicks. Shown once the version has a linked task.
 */
import { Alert, Button, Group, Stack, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { changeReview } from './reviewActions'
import { statusWord } from './tasksView'
import { githubHoldsText, issueText, sendStateText, type VersionTasks } from './versionTasksView'

export function VersionLinkedTasks({ versionId, reviewStatus }: { versionId: number; /** Reloads when the review changes. */ reviewStatus: string }) {
  const router = useRouter()
  const [data, setData] = useState<VersionTasks | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [approving, setApproving] = useState(false)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/runtime/versions/${versionId}/tasks`, { cache: 'no-store' })
      if (!r.ok) return setError('GameGrid could not load the linked tasks.')
      setError(null)
      setData((await r.json()) as VersionTasks)
    } catch {
      setError('GameGrid could not load the linked tasks.')
    }
  }, [versionId])
  useEffect(() => {
    const t = setTimeout(() => void load(), 0)
    return () => clearTimeout(t)
  }, [load, reviewStatus])

  const approve = async () => {
    setApproving(true)
    const r = await changeReview(versionId, 'approved', '', false)
    setApproving(false)
    if (!r.ok) return setMsg({ text: r.error, bad: true })
    setMsg({ text: 'Version approved. Linked issues get the new review with each task’s next Send.', bad: false })
    heading.current?.focus()
    router.refresh()
  }

  if (error) {
    return (
      <Group gap="xs">
        <Text size="sm" role="alert" data-testid="version-tasks-error">
          {error}
        </Text>
        <Button type="button" size="compact-sm" variant="default" onClick={() => void load()}>
          Try again
        </Button>
      </Group>
    )
  }
  if (!data || !data.tasks.length) return null
  const holds = githubHoldsText(data.github)

  return (
    <section aria-labelledby="vlt-h" data-testid="version-tasks">
      <Title ref={heading} tabIndex={-1} order={3} size="h4" id="vlt-h" mb={4}>
        Linked tasks
      </Title>
      <Stack gap={6}>
        {holds ? (
          <Text size="sm" c="dimmed" data-testid="version-tasks-github">
            {holds.text}
          </Text>
        ) : null}
        {holds?.problems.map((p) => (
          <Text key={p} size="sm" c="orange.8" data-testid="version-tasks-field-missing">
            {p}
          </Text>
        ))}
        <ul aria-labelledby="vlt-h" style={{ margin: 0, paddingLeft: 18 }}>
          {data.tasks.map((t) => {
            const send = sendStateText(t)
            return (
              <li key={t.id} data-testid="version-task-row">
                <Group gap={6} wrap="wrap">
                  <Link prefetch={false} className="gg-link" href={`/tasks/${t.id}`} style={{ overflowWrap: 'anywhere' }}>
                    {t.title}
                  </Link>
                  <Text size="xs">{statusWord(t.status)}</Text>
                  {data.github ? (
                    <Text size="xs" c="dimmed" data-testid="version-task-issue">
                      {issueText(t)}
                    </Text>
                  ) : null}
                  {send.text ? (
                    <Text size="xs" c={send.attention ? 'orange.8' : 'dimmed'} data-testid="version-task-send">
                      {send.text}
                    </Text>
                  ) : null}
                  {t.canCreate ? (
                    <Link prefetch={false} className="gg-link" href={`/tasks/${t.id}`} aria-label={`Create on GitHub: open ${t.title} to create its issue`} data-testid="version-task-create">
                      Create on GitHub…
                    </Link>
                  ) : null}
                </Group>
              </li>
            )
          })}
        </ul>
        {data.capped ? <Text size="xs">Only the first 100 linked tasks are listed.</Text> : null}
        {data.suggestApprove && !dismissed ? (
          <Group gap="xs" role="group" aria-label="Approve this version?" data-testid="version-approve-suggest">
            <Text size="sm" fw={600}>
              Every linked task is done. Approve this version?
            </Text>
            <Button type="button" size="compact-md" loading={approving} data-testid="version-approve-yes" onClick={() => void approve()}>
              Approve
            </Button>
            <Button type="button" size="compact-md" variant="subtle" data-testid="version-approve-no" onClick={() => (setDismissed(true), heading.current?.focus())}>
              Not now
            </Button>
          </Group>
        ) : null}
        {msg ? (
          <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid="version-approve-message">
            {msg.text}
          </Alert>
        ) : null}
      </Stack>
    </section>
  )
}
