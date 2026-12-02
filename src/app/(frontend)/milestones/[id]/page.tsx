import { Group, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import React from 'react'

import { BackLink } from '@/components/app/BackLink'
import { GameIcon } from '@/components/app/GameIcon'
import { MilestoneProgress } from '@/components/app/MilestoneProgress'
import { Hint } from '@/components/app/PageHeader'
import { TaskMiniList } from '@/components/app/TaskMiniList'
import { dueText, localDay } from '@/components/app/tasksView'
import config from '@/payload.config'
import { milestoneProgress } from '@/tasks/query'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Milestone' }

export default async function MilestonePage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params
  if (!/^\d{1,15}$/.test(raw)) notFound()
  const payload = await getPayload({ config: await config })
  const today = localDay()
  const m = await milestoneProgress(payload, Number(raw), today)
  if (!m) notFound()
  const closed = m.state === 'closed'

  return (
    <>
      <BackLink list="/milestones" label="Back to milestones" />
      <Group gap="sm" mt="xs" mb="xs" wrap="nowrap">
        <GameIcon name="milestone" size={32} />
        <Title order={1} data-testid="milestone-heading" style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
          {m.title}
        </Title>
      </Group>
      <Text size="sm" mb="sm" data-testid="milestone-due-text">
        {closed ? 'Closed' : 'Open'}. {m.dueOn ? `Due ${dueText(m.dueOn, closed ? 'done' : 'todo', today)}` : 'No due date'}.
      </Text>
      {m.total ? null : <Hint>To add work to this milestone, open a task and choose it in the Milestone field.</Hint>}
      <div style={{ maxWidth: 420, marginBottom: 12 }}>
        <MilestoneProgress done={m.done} total={m.total} label={m.title} />
      </div>
      <Link className="gg-link" href={`/tasks?c=${encodeURIComponent(`milestone:is:${m.id}`)}`} data-testid="milestone-all-tasks">
        Show all its tasks
      </Link>
      <section aria-labelledby="mo-h">
        <Title order={2} size="h3" id="mo-h" mt="md" mb="xs">
          Overdue tasks
        </Title>
        <TaskMiniList tasks={m.overdue.tasks} total={m.overdue.count} empty="Nothing is overdue." testId="milestone-overdue" today={today} />
      </section>
    </>
  )
}
