import { Group, Stack, Text, Title } from '@mantine/core'
import { notFound } from 'next/navigation'
import React from 'react'

import { BackLink } from '@/components/app/BackLink'
import { CopyText } from '@/components/app/CopyText'
import { GameIcon } from '@/components/app/GameIcon'
import { NoteThread } from '@/components/app/NoteThread'
import { PinWorkButton } from '@/components/app/PinWorkButton'
import { SplitPane } from '@/components/app/SplitPane'
import { TaskDetail } from '@/components/app/TaskDetail'
import { loadTaskDetail } from '@/components/app/loadTaskDetail'
import { loadNotes } from '@/components/app/serverHelpers'
import { taskRef } from '@/components/app/tasksView'
import { TaskChangeLog } from '@/components/tasks/sync/TaskChangeLog'
import { SendDock, TaskSyncProvider } from '@/components/tasks/sync/TaskSync'
import { TrackerCard } from '@/components/tasks/tracker/TrackerCard'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Task' }

export default async function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params
  if (!/^\d{1,15}$/.test(raw)) notFound()
  const id = Number(raw)
  const payload = await getAppPayload()
  const data = await loadTaskDetail(payload, id)
  if (!data) notFound()
  const notes = await loadNotes(payload, 'tasks', id)

  return (
    <TaskSyncProvider taskId={id} projectId={data.task.projectId} profiles={data.options.profiles} knownNoteIds={notes.notes.map((n) => n.id)}>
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
            <TaskChangeLog log={data.log} logTotal={data.logTotal} options={data.options} />
          </section>
        </Stack>
      }
    >
      <Stack gap="md">
        <div>
          <BackLink list="/tasks" label="Back to tasks" />
          <Group gap="sm" mt="xs" align="center" wrap="wrap">
            <GameIcon name="tasks" size={32} />
            <Title order={1} data-testid="task-heading" style={{ overflowWrap: 'anywhere' }}>
              {data.task.title}
            </Title>
            <Text span ff="monospace" data-testid="task-ref" title="This task's short reference">
              {taskRef(data.task.ref)}
            </Text>
            <CopyText text={taskRef(data.task.ref)} label="Copy ref" testId="task-copy-ref" ariaLabel={`Copy the reference ${taskRef(data.task.ref)}`} />
            <PinWorkButton kind="task" id={id} label={data.task.title} href={`/tasks/${id}`} />
          </Group>
        </div>
        <TrackerCard taskId={id} profiles={data.options.profiles} />
        <TaskDetail task={data.task} options={data.options} defs={data.defs} />
        {/* Last in the pane: sticky at its bottom right, and the last tab stop of the page. */}
        <SendDock />
      </Stack>
    </SplitPane>
    </TaskSyncProvider>
  )
}
