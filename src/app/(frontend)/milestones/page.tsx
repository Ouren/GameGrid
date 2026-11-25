import { Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { getPayload } from 'payload'
import React from 'react'

import { MilestoneProgress } from '@/components/app/MilestoneProgress'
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
      <Title order={1} mb="xs">
        Milestones
      </Title>
      <Text size="sm" mb="sm">
        Milestones of &ldquo;{project.name}&rdquo;. Add or change them in{' '}
        <Link className="gg-link" href="/settings#h-tasks">
          Settings, Tasks
        </Link>
        .
      </Text>
      {rows.length ? (
        <Table aria-label="Milestones" maw={900} data-testid="milestones">
          <TableThead>
            <TableTr>
              <TableTh scope="col">Milestone</TableTh>
              <TableTh scope="col">State</TableTh>
              <TableTh scope="col">Due</TableTh>
              <TableTh scope="col">Progress</TableTh>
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
        <Text size="sm" data-testid="milestones-empty">
          No milestones yet.
        </Text>
      )}
    </>
  )
}
