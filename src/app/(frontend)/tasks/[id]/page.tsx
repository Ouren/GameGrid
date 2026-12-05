import { Group, Stack, Text, Title } from '@mantine/core'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import React from 'react'

import { BackLink } from '@/components/app/BackLink'
import { CopyText } from '@/components/app/CopyText'
import { GameIcon } from '@/components/app/GameIcon'
import { NoteThread } from '@/components/app/NoteThread'
import { Hint } from '@/components/app/PageHeader'
import { SplitPane } from '@/components/app/SplitPane'
import { TaskDetail } from '@/components/app/TaskDetail'
import { loadTaskDetail } from '@/components/app/loadTaskDetail'
import { loadNotes } from '@/components/app/serverHelpers'
import { changeText } from '@/components/app/taskDetailView'
import { taskRef } from '@/components/app/tasksView'
import { ReplacedDescription } from '@/components/tasks/github/ReplacedDescription'
import { TaskGithubPanel } from '@/components/tasks/github/TaskGithubPanel'
import { SendDock, TaskSyncProvider } from '@/components/tasks/sync/TaskSync'
import { TaskSyncHeader } from '@/components/tasks/sync/TaskSyncHeader'
import config from '@/payload.config'
import { describeTracker } from '@/tasks/providers/tracker'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Task' }

export default async function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params
  if (!/^\d{1,15}$/.test(raw)) notFound()
  const id = Number(raw)
  const payload = await getPayload({ config: await config })
  const data = await loadTaskDetail(payload, id)
  if (!data) notFound()
  const notes = await loadNotes(payload, 'tasks', id)

  return (
    <TaskSyncProvider taskId={id} projectId={data.task.projectId}>
    <SplitPane
      region="aside"
      side="right"
      label="Comments and changes"
      height="calc(100vh - var(--gg-chrome, 32px) - var(--gg-drawer-row, 0px))"
      sideChildren={
        <Stack gap="lg">
          <section aria-labelledby="tc-h">
            <Title order={2} size="h3" id="tc-h" mb="xs">
              Comments
            </Title>
            <NoteThread targetType="tasks" targetId={id} notes={notes.notes} me={notes.me} noun="comment" />
          </section>
          <section aria-labelledby="tl-h">
            <Title order={2} size="h3" id="tl-h" mb="xs">
              Change log
            </Title>
            {data.log.length ? (
              <ol data-testid="task-log" style={{ margin: 0, paddingLeft: 18 }}>
                {data.log.map((e) => (
                  <li key={e.id} data-testid="task-log-row" data-field={e.field} style={{ overflowWrap: 'anywhere', marginBottom: 4 }}>
                    <Text size="sm">{changeText(e, data.options)}</Text>
                    {e.field === 'description' ? <ReplacedDescription from={e.from} /> : null}
                    <Text size="xs" c="dimmed">
                      {e.who ? `${e.who} · ` : ''}
                      {e.source && e.source !== 'local' && e.source !== 'sent' ? (
                        <span data-testid={e.source === 'github' ? 'task-log-from-github' : 'task-log-from-tracker'}>
                          from {describeTracker(e.source).name} ·{' '}
                        </span>
                      ) : null}
                      <time dateTime={e.at}>{Number.isFinite(Date.parse(e.at)) ? new Date(e.at).toLocaleString() : e.at}</time>
                    </Text>
                  </li>
                ))}
              </ol>
            ) : (
              <>
                <Text size="sm" data-testid="task-log-empty">
                  No changes recorded.
                </Text>
                <Hint>Later changes to this task are listed here.</Hint>
              </>
            )}
            {data.logTotal > data.log.length ? (
              <Text size="xs">
                Showing the newest {data.log.length} of {data.logTotal}.
              </Text>
            ) : null}
          </section>
        </Stack>
      }
    >
      <Stack gap="md">
        <div>
          <BackLink list="/tasks" label="Back to tasks" />
          <Group gap="sm" mt="xs" align="center">
            <GameIcon name="tasks" size={32} />
            <Title order={1} data-testid="task-heading" style={{ overflowWrap: 'anywhere' }}>
              {data.task.title}
            </Title>
            <Text span ff="monospace" data-testid="task-ref" title="This task's short reference">
              {taskRef(data.task.ref)}
            </Text>
            <CopyText text={taskRef(data.task.ref)} label="Copy ref" testId="task-copy-ref" ariaLabel={`Copy the reference ${taskRef(data.task.ref)}`} />
          </Group>
          <TaskSyncHeader />
        </div>
        <TaskDetail task={data.task} options={data.options} defs={data.defs} />
        {/* Below the form: it loads after the page, and must not push the form down as it appears. */}
        <TaskGithubPanel taskId={id} profiles={data.options.profiles} />
        {/* Last in the pane: sticky at its bottom right, and the last tab stop of the page. */}
        <SendDock />
      </Stack>
    </SplitPane>
    </TaskSyncProvider>
  )
}
