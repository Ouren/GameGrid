import { Stack, Title } from '@mantine/core'
import React from 'react'

import { MyTasksCard, type MyBuckets } from './MyTasksCard'
import { TaskMiniList } from './TaskMiniList'

export { MyTasksCard, type MyBuckets }

const BUCKETS = [
  { key: 'overdue', title: 'Overdue', empty: 'Nothing is overdue.' },
  { key: 'dueSoon', title: 'Due in the next 7 days', empty: 'Nothing is due in the next 7 days.' },
  { key: 'blocked', title: 'Blocked', empty: 'Nothing is blocked.' },
  { key: 'open', title: 'Open', empty: 'No open tasks are assigned to you.' },
] as const

export function MyTasksLists({ buckets, today }: { buckets: MyBuckets; today: string }) {
  return (
    <Stack gap="lg">
      {BUCKETS.map((b) => (
        <section key={b.key} aria-labelledby={`mine-${b.key}`}>
          <Title order={2} size="h3" id={`mine-${b.key}`} mb="xs">
            {b.title} ({buckets[b.key].count})
          </Title>
          <TaskMiniList tasks={buckets[b.key].tasks} total={buckets[b.key].count} empty={b.empty} testId={`mine-list-${b.key}`} today={today} />
        </section>
      ))}
    </Stack>
  )
}
