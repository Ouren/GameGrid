import { Table, TableTbody, TableTd, TableTh, TableThead, TableTr } from '@mantine/core'
import Link from 'next/link'
import { getPayload } from 'payload'
import React from 'react'

import { EmptyState } from '@/components/app/EmptyState'
import { MilestoneProgress } from '@/components/app/MilestoneProgress'
import { Hint, PageHeader } from '@/components/app/PageHeader'
import { loadMilestones } from '@/components/app/loadMilestones'
import { currentProject } from '@/components/app/serverHelpers'
import { dueText } from '@/components/app/tasksView'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Milestones' }

export default async function MilestonesPage() {
  const project = await currentProject()
  const payload = await getPayload({ config: await config })
  const rows = await loadMilestones(payload, project.id)
  return (
    <>
      <PageHeader
        icon="milestone"
        title="Milestones"
        hint={
          <>
            Milestones of &ldquo;{project.name}&rdquo;. Add or change them in{' '}
            <Link className="gg-link" href="/settings#h-tasks">
              Settings, Tasks
            </Link>
            .
          </>
        }
      />
      {rows.length ? (
        <Table aria-label="Milestones" maw={900} data-testid="milestones">
          <TableThead>
            <TableTr>
              <TableTh scope="col">Milestone</TableTh>
              <TableTh scope="col">State</TableTh>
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
                  <Link className="gg-link" href={`/milestones/${m.id}`}>
                    {m.title}
                  </Link>
                </TableTd>
                <TableTd>{m.state === 'closed' ? 'Closed' : 'Open'}</TableTd>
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
          <Hint>Add one in Settings, Tasks (linked above), then choose it on a task to track progress here.</Hint>
        </>
      )}
    </>
  )
}
