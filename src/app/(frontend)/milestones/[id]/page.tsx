import { Group, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import React from 'react'

import { BackLink } from '@/components/app/BackLink'
import { GameIcon } from '@/components/app/GameIcon'
import { MilestoneProgress } from '@/components/app/MilestoneProgress'
import { MilestoneTimeline, type TimelineTaskInput } from '@/components/app/MilestoneTimeline'
import { Hint } from '@/components/app/PageHeader'
import { TaskMiniList } from '@/components/app/TaskMiniList'
import { dueText, localDay } from '@/components/app/tasksView'
import { MilestoneChoice } from '@/components/app/MilestoneChoice'
import { TrackerMark } from '@/components/app/TrackerMark'
import { FIELD_WORD, clashText, conflictFields, countsText, originOf, originText, remoteMilestoneUrl, stayingFields } from '@/components/app/milestoneView'
import { MilestoneDeleteControl, MilestoneSyncControl } from '@/components/tasks/sync/MilestoneSyncActions'
import { getAppPayload } from '@/lib/getAppPayload'
import { projectMilestonesView } from '@/tasks/sync/milestones'
import { milestoneProgress } from '@/tasks/query'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Milestone' }

export default async function MilestonePage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params
  if (!/^\d{1,15}$/.test(raw)) notFound()
  const payload = await getAppPayload()
  const today = localDay()
  const m = await milestoneProgress(payload, Number(raw), today)
  if (!m) notFound()
  const [remote, milestoneTasksRes] = await Promise.all([
    projectMilestonesView(payload, m.project),
    payload.find({
      collection: 'tasks',
      where: { milestone: { equals: Number(raw) } },
      select: { ref: true, title: true, status: true, step: true, startDate: true, dueDate: true, blockedBy: true },
      sort: ['dueDate', 'id'],
      limit: 200,
      pagination: false,
      depth: 0,
    }),
  ])
  const timelineTasks: TimelineTaskInput[] = milestoneTasksRes.docs.map((t) => ({
    id: Number(t.id),
    ref: typeof t.ref === 'number' ? t.ref : null,
    title: String(t.title),
    status: String(t.status ?? 'todo'),
    step: typeof (t as { step?: unknown }).step === 'string' ? String((t as { step?: unknown }).step) : null,
    startDate: t.startDate ?? null,
    dueDate: t.dueDate ?? null,
    blockedBy: Array.isArray((t as { blockedBy?: unknown }).blockedBy)
      ? ((t as { blockedBy?: unknown[] }).blockedBy ?? []).map((b) => Number(typeof b === 'object' && b ? (b as { id: number }).id : b)).filter((n) => Number.isSafeInteger(n) && n > 0)
      : [],
  }))
  const closed = m.state === 'closed'
  const view = remote.milestones[m.id]
  const origin = originOf(view)
  const url = origin.kind === 'github' ? remoteMilestoneUrl(origin.repo, origin.number) : null
  const counts = countsText(view?.source?.counts)
  const clash = clashText(view?.clashes ?? [])
  const read = view?.source?.readAt ? new Date(view.source.readAt) : null
  const words = remote.connection ? originText(view, remote.connection.repos.length).replace(/\.$/, '') : ''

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
      <section aria-labelledby="mg-h" data-testid="milestone-origin-section" style={{ marginBottom: 12 }}>
        <Title order={2} size="h3" id="mg-h" mb="xs">
          {origin.kind === 'github' ? <TrackerMark size={16} /> : null} Where it comes from
        </Title>
        {remote.connection ? (
          <>
            <Text size="sm" data-testid="milestone-origin-text">
              {url ? (
                <a className="gg-link" href={url} target="_blank" rel="noopener noreferrer">
                  {words}
                </a>
              ) : (
                words
              )}
              .{counts ? ` ${counts}.` : ''}
              {read && Number.isFinite(read.getTime()) ? ` Read ${read.toLocaleString()}.` : ''}
            </Text>
            {origin.kind === 'gone' ? <Hint>It was deleted on GitHub. It stays here, with its tasks, and nothing is sent.</Hint> : null}
            {clash ? (
              <Text size="sm" mt={4} data-testid="milestone-clash">
                {clash}
              </Text>
            ) : null}
            {stayingFields(view).map(([f, v]) => (
              <Text key={f} size="sm" mt={4} data-testid={`milestone-stays-${f}`}>
                {remote.canWrite
                  ? `${FIELD_WORD[f]}: changed here (was ${v.remote ?? 'empty'} on ${remote.trackerName ?? 'GitHub'}) — kept local until you Send.`
                  : `${FIELD_WORD[f]}: stays in GameGrid. Your value differs from ${remote.trackerName ?? 'GitHub'}’s and nothing is sent.`}
              </Text>
            ))}
            {conflictFields(view).map(([f, v]) => (
              <div key={f} style={{ marginTop: 8, maxWidth: 560 }}>
                <Text size="sm" fw={600}>
                  {FIELD_WORD[f]}: you and {remote.trackerName ?? 'GitHub'} both changed it
                </Text>
                <MilestoneChoice milestoneId={m.id} field={f} mine={v.local} theirs={v.remote} />
              </div>
            ))}
            <MilestoneSyncControl
              milestoneId={m.id}
              trackerName={remote.trackerName ?? 'GitHub'}
              view={view}
              canWrite={Boolean(remote.canWrite)}
              grantedRepos={remote.grantedRepos ?? []}
            />
          </>
        ) : (
          <Text size="sm" data-testid="milestone-no-connection">
            Only in GameGrid: there is no GitHub connection in this project.{' '}
            <Link className="gg-link" href="/settings#h-gh">
              Connect GitHub
            </Link>
          </Text>
        )}
      </section>
      <Link className="gg-link" href={`/tasks?c=${encodeURIComponent(`milestone:is:${m.id}`)}`} data-testid="milestone-all-tasks">
        Show all its tasks
      </Link>
      <section aria-labelledby="mt-h" style={{ marginTop: 16 }}>
        <Title order={2} size="h3" id="mt-h" mb="xs">
          Timeline
        </Title>
        <MilestoneTimeline milestoneDueOn={m.dueOn} today={today} tasks={timelineTasks} />
      </section>
      <section aria-labelledby="mo-h">
        <Title order={2} size="h3" id="mo-h" mt="md" mb="xs">
          Overdue tasks
        </Title>
        <TaskMiniList tasks={m.overdue.tasks} total={m.overdue.count} empty="Nothing is overdue." testId="milestone-overdue" today={today} />
      </section>
      <section aria-labelledby="mdel-h" style={{ marginTop: 24 }}>
        <Title order={2} size="h3" id="mdel-h" mb="xs">
          Delete
        </Title>
        <MilestoneDeleteControl
          milestoneId={m.id}
          title={m.title}
          trackerName={remote.trackerName ?? 'GitHub'}
          syncedRepos={view?.repos ?? []}
          canWrite={Boolean(remote.canWrite)}
          grantedRepos={remote.grantedRepos ?? []}
        />
      </section>
    </>
  )
}
