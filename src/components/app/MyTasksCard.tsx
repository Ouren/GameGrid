import { Group, Paper, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import { mineHref } from '@/prefs/mineHref'

import { GameIcon } from './GameIcon'
import type { MiniTask } from './TaskMiniList'

export interface MyBuckets {
  open: { count: number; tasks: MiniTask[] }
  dueSoon: { count: number; tasks: MiniTask[] }
  overdue: { count: number; tasks: MiniTask[] }
  blocked: { count: number; tasks: MiniTask[] }
}

/** Each count opens My tasks filtered to the same tasks (myTasks() in src/tasks/query.ts counts them). */
const BUCKETS = [
  { key: 'overdue', title: 'Overdue', empty: 'Nothing is overdue.', glyph: '▲', href: mineHref([{ field: 'due', op: 'is', value: 'overdue' }]) },
  { key: 'dueSoon', title: 'Due in the next 7 days', empty: 'Nothing is due in the next 7 days.', glyph: '△', href: mineHref([{ field: 'due', op: 'is', value: 'soon' }]) },
  { key: 'blocked', title: 'Blocked', empty: 'Nothing is blocked.', glyph: '■', href: mineHref([{ field: 'status', op: 'is', value: 'blocked' }]) },
  { key: 'open', title: 'Open', empty: 'No open tasks are assigned to you.', glyph: '○', href: mineHref() },
] as const

/** The home page's summary: four counts, each named and each a link to those tasks, and the way to the full page. */
export function MyTasksCard({ buckets }: { buckets: MyBuckets }) {
  return (
    <Paper component="section" withBorder bg="var(--gg-card)" radius="md" p="sm" aria-labelledby="mt-h" data-testid="my-tasks-card">
      <Group gap="xs" mb="xs">
        <GameIcon name="tasks" size={24} />
        <Title order={2} size="h3" id="mt-h">
          My tasks
        </Title>
      </Group>
      <div className="gg-tiles">
        {BUCKETS.map((b) => (
          // The count stays the last text in the tile: the link reads "Overdue: 3".
          <Link prefetch={false} key={b.key} href={b.href} className={`gg-tile${b.key === 'overdue' && buckets[b.key].count > 0 ? ' gg-tile-alert' : ''}`} style={{ color: 'inherit', textDecoration: 'none' }} data-testid={`my-tasks-count-${b.key}`}>
            <span className="gg-tile-label">
              <span aria-hidden="true">{b.glyph} </span>
              {b.title}:
            </span>{' '}
            <strong className="gg-tile-count">{buckets[b.key].count}</strong>
          </Link>
        ))}
      </div>
      <Text size="sm" mt="xs">
        <Link prefetch={false} className="gg-link" href="/tasks/mine">
          Open My tasks
        </Link>
      </Text>
    </Paper>
  )
}
