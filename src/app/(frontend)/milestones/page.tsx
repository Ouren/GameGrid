import { Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import { EmptyState } from '@/components/app/EmptyState'
import { MilestoneProgress } from '@/components/app/MilestoneProgress'
import { Hint, PageHeader } from '@/components/app/PageHeader'
import { TaskMilestoneEditor } from '@/components/app/TaskMilestoneEditor'
import { loadMilestones } from '@/components/app/loadMilestones'
import { dueText } from '@/components/app/tasksView'
import { TrackerMark } from '@/components/app/TrackerMark'
import { conflictFields, originOf, originText, remoteMilestoneUrl, stayingFields } from '@/components/app/milestoneView'
import { getRequestProject } from '@/runtime/workspaceContext'
import { MilestoneSyncControl } from '@/components/tasks/sync/MilestoneSyncActions'
import { getAppPayload } from '@/lib/getAppPayload'
import { projectMilestonesView } from '@/tasks/sync/milestones'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Milestones' }

export default async function MilestonesPage() {
  const payload = await getAppPayload()
  const project = await getRequestProject(payload)
  const rows = await loadMilestones(payload, project.id)
  const remote = await projectMilestonesView(payload, project.id)
  const repoCount = remote.connection?.repos.length ?? 0
  return (
    <>
      <PageHeader
        icon="milestone"
        title="Milestones"
        hint={<>Milestones of &ldquo;{project.name}&rdquo;. Open one to see its tasks, or add and change them under Manage milestones.</>}
      />
      {remote.connection ? null : (
        <Text size="sm" c="dimmed" mb="sm" data-testid="milestones-no-connection">
          No GitHub connection in this project — milestones stay local to GameGrid (
          <Link prefetch={false} className="gg-link" href="/settings#h-gh">
            GitHub settings
          </Link>
          ).
        </Text>
      )}
      <TaskMilestoneEditor key={project.id} projectId={project.id} trackerName={remote.trackerName ?? 'GitHub'} defaultOpen={rows.length === 0} />
      {rows.length ? (
        <Table aria-label="Milestones" maw={900} data-testid="milestones">
          <TableThead>
            <TableTr>
              <TableTh scope="col">Milestone</TableTh>
              <TableTh scope="col">State</TableTh>
              {remote.connection ? <TableTh scope="col">From</TableTh> : null}
              <TableTh scope="col">Due</TableTh>
              <TableTh scope="col" title="Tasks that are done, out of all tasks in the milestone">
                Progress
              </TableTh>
            </TableTr>
          </TableThead>
          <TableTbody>
            {rows.map((m) => (
              <TableTr key={m.id} data-testid="milestone-row">
                <TableTd style={{ overflowWrap: 'anywhere' }}>
                  <Link prefetch={false} className="gg-link" href={`/milestones/${m.id}`}>
                    {m.title}
                  </Link>
                </TableTd>
                <TableTd>{m.state === 'closed' ? 'Closed' : 'Open'}</TableTd>
                {remote.connection ? (
                  <TableTd data-testid="milestone-origin">
                    {(() => {
                      const view = remote.milestones[m.id]
                      const o = originOf(view)
                      const url = o.kind === 'github' ? remoteMilestoneUrl(o.repo, o.number) : null
                      const words = originText(view, repoCount).replace(/\.$/, '')
                      return (
                        <>
                          {o.kind === 'github' ? <TrackerMark size={14} /> : null}{' '}
                          {url ? (
                            <a className="gg-link" href={url} target="_blank" rel="noopener noreferrer">
                              {words}
                            </a>
                          ) : (
                            <Text span size="sm" c={o.kind === 'gone' ? undefined : 'dimmed'}>
                              {words}
                            </Text>
                          )}
                          {conflictFields(view).length ? (
                            <Text span size="xs" fw={700} ml={6} style={{ color: 'var(--gg-warn)' }} data-testid="milestone-differs">
                              Differs from {remote.trackerName ?? 'GitHub'}
                            </Text>
                          ) : stayingFields(view).length ? (
                            <Text span size="xs" ml={6} c="dimmed" data-testid="milestone-unsent">
                              Unsent changes
                            </Text>
                          ) : null}
                          {view?.unsureCreates?.length ? (
                            <Text span size="xs" fw={700} ml={6} style={{ color: 'var(--gg-warn)' }} data-testid="milestone-unsure-badge">
                              <span aria-hidden="true">▲ </span>May already exist on {remote.trackerName ?? 'GitHub'}
                            </Text>
                          ) : null}
                          <MilestoneSyncControl
                            milestoneId={m.id}
                            trackerName={remote.trackerName ?? 'GitHub'}
                            view={view}
                            canWrite={Boolean(remote.canWrite)}
                            grantedRepos={remote.grantedRepos ?? []}
                            compact
                          />
                        </>
                      )
                    })()}
                  </TableTd>
                ) : null}
                {/* A closed milestone is never "overdue". */}
                <TableTd>{dueText(m.dueOn, m.state === 'closed' ? 'done' : 'todo') || 'No date'}</TableTd>
                <TableTd>
                  <MilestoneProgress done={m.done} total={m.total} label={m.title} />
                </TableTd>
              </TableTr>
            ))}
          </TableTbody>
        </Table>
      ) : (
        <>
          <EmptyState icon="milestone" testId="milestones-empty">
            No milestones yet.
          </EmptyState>
          <Hint>
            {remote.connection
              ? `Add one above, or create it on ${remote.trackerName ?? 'GitHub'}: its milestones are read in by themselves.`
              : 'Add one above, then choose it on a task to track progress here.'}
          </Hint>
        </>
      )}
    </>
  )
}
