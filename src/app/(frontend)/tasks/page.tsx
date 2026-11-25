import { Button, Group, NativeSelect, Text, Title } from '@mantine/core'
import { getPayload } from 'payload'
import React from 'react'

import { TaskList } from '@/components/app/TaskList'
import { TASK_STATUS_LABEL } from '@/components/app/taskStatus'
import { loadTaskData } from '@/components/app/serverHelpers'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Tasks' }

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''

export default async function TasksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams
  const status = Object.keys(TASK_STATUS_LABEL).includes(first(sp.status)) ? first(sp.status) : ''
  const payload = await getPayload({ config: await config })
  const data = await loadTaskData(payload, { status: status || undefined })

  return (
    <>
      <Title order={1} mb="md">
        Tasks
      </Title>
      <form method="get" action="/tasks" role="search" aria-label="Filter tasks">
        <Group align="flex-end" gap="sm" mb="sm">
          <NativeSelect
            label="Status"
            name="status"
            defaultValue={status}
            data-testid="tasks-filter-status"
            data={[{ value: '', label: 'Any status' }, ...Object.entries(TASK_STATUS_LABEL).map(([value, label]) => ({ value, label }))]}
          />
          <Button type="submit" data-testid="tasks-filter-apply">
            Filter
          </Button>
        </Group>
      </form>
      <Text size="sm" mb="sm" role="status" data-testid="tasks-count">
        {data.tasks.length} task{data.tasks.length === 1 ? '' : 's'}
        {status ? ` (${TASK_STATUS_LABEL[status]})` : ''}
      </Text>
      <TaskList tasks={data.tasks} assets={data.assets} versions={data.versions} defs={data.defs} />
    </>
  )
}
