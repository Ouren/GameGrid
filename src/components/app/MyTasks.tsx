import { Group, Stack, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import { GameIcon } from './GameIcon'
import { TaskMiniList } from './TaskMiniList'
import type { MiniTask } from './TaskMiniList'

export interface MyBuckets {
  open: { count: number; tasks: MiniTask[] }
  dueSoon: { count: number; tasks: MiniTask[] }
  overdue: { count: number; tasks: MiniTask[] }
  blocked: { count: number; tasks: MiniTask[] }
}

const BUCKETS = [
  { key: 'overdue', title: 'Overdue', empty: 'Nothing is overdue.', glyph: '▲' },
  { key: 'dueSoon', title: 'Due in the next 7 days', empty: 'Nothing is due in the next 7 days.', glyph: '△' },
  { key: 'blocked', title: 'Blocked', empty: 'Nothing is blocked.', glyph: '■' },
  { key: 'open', title: 'Open', empty: 'No open tasks are assigned to you.', glyph: '○' },
] as const

/** The home page's summary: four counts, each named, and the way to the full page. */
export function MyTasksCard({ buckets }: { buckets: MyBuckets }) {
  return (
    <section aria-labelledby="mt-h" data-testid="my-tasks-card" style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 6, padding: 12, maxWidth: 820 }}>
      <Group gap="xs" mb="xs">
        <GameIcon name="tasks" size={24} />
        <Title order={2} size="h3" id="mt-h">
          My tasks
        </Title>
      </Group>
      <Group gap="lg">
        {BUCKETS.map((b) => (
          <Text key={b.key} size="sm" data-testid={`my-tasks-count-${b.key}`}>
            <span aria-hidden="true">{b.glyph} </span>
            {b.title}: <strong>{buckets[b.key].count}</strong>
          </Text>
        ))}
        <Link className="gg-link" href="/tasks/mine">
          Open My tasks
        </Link>
      </Group>
    </section>
  )
}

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
