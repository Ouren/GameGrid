import { Text } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import { STATUS_GLYPH, dueText, statusWord } from './tasksView'

export interface MiniTask {
  id: number
  title: string
  status: string
  dueDate: string | null
}

/** A short read-only list of tasks, and how many more there are. */
export function TaskMiniList({ tasks, total, empty, testId, today }: { tasks: MiniTask[]; total: number; empty: string; testId: string; today?: string }) {
  if (!tasks.length) return <Text size="sm">{empty}</Text>
  return (
    <>
      <ul data-testid={testId} style={{ margin: 0, paddingLeft: 18 }}>
        {tasks.map((t) => (
          <li key={t.id} style={{ overflowWrap: 'anywhere' }}>
            <Link prefetch={false} className="gg-link" href={`/tasks/${t.id}`}>
              {t.title}
            </Link>{' '}
            <Text span size="sm">
              <span aria-hidden="true">{STATUS_GLYPH[t.status]} </span>
              {statusWord(t.status)}
              {t.dueDate ? `, ${dueText(t.dueDate, t.status, today)}` : ''}
            </Text>
          </li>
        ))}
      </ul>
      {total > tasks.length ? (
        <Text size="sm">
          Showing the first {tasks.length} of {total}.
        </Text>
      ) : null}
    </>
  )
}
