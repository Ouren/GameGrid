import { Text, Title } from '@mantine/core'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import React from 'react'

import { MilestoneProgress } from '@/components/app/MilestoneProgress'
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
      <Link className="gg-link" href="/milestones">
        Back to milestones
      </Link>
      <Title order={1} mt="xs" mb="xs" data-testid="milestone-heading" style={{ overflowWrap: 'anywhere' }}>
        {m.title}
      </Title>
      <Text size="sm" mb="sm" data-testid="milestone-due-text">
        {closed ? 'Closed' : 'Open'}. {m.dueOn ? `Due ${dueText(m.dueOn, closed ? 'done' : 'todo', today)}` : 'No due date'}.
      </Text>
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
