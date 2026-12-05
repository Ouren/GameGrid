'use client'

import { Text } from '@mantine/core'
import React, { useMemo } from 'react'

import { Hint } from '@/components/app/PageHeader'
import { changeText, type ChangeEntry, type TaskOptions } from '@/components/app/taskDetailView'
import { ReplacedDescription } from '@/components/tasks/github/ReplacedDescription'
import { describeTracker, type TrackerKind } from '@/tasks/providers/tracker'
import type { TaskHistoryEvent } from '@/tasks/sync/screenTypes'

import { dedupeTrackerHistory, historyEventText } from './commentSyncView'
import { useOptionalTaskSync } from './TaskSync'

export interface TrackerHistoryOverride {
  trackerKind?: TrackerKind
  trackerName: string
  events: TaskHistoryEvent[]
}

const EMPTY_HISTORY: readonly TaskHistoryEvent[] = []

/**
 * Renders the task's local Change log alongside a clearly separated, read-only tracker issue history
 * section (docs/integrations/comments-sync.md). Deduplicates events GameGrid itself just sent, never
 * mixes tracker events into GameGrid's own rows, and clears automatically when unlinked.
 */
export function TaskChangeLog({
  log,
  logTotal,
  options,
  historyOverride,
}: {
  log: ChangeEntry[]
  logTotal: number
  options: TaskOptions
  historyOverride?: TrackerHistoryOverride
}) {
  const taskSync = useOptionalTaskSync()
  const linked = Boolean(taskSync?.linked)
  const tracker = linked ? (taskSync?.sync?.tracker ?? null) : null
  const trackerKind: TrackerKind = historyOverride?.trackerKind ?? tracker?.kind ?? 'github'
  const trackerName = historyOverride?.trackerName ?? tracker?.name ?? describeTracker(trackerKind).name
  const rawHistory = historyOverride ? historyOverride.events : linked ? (taskSync?.sync?.history ?? EMPTY_HISTORY) : EMPTY_HISTORY
  const remoteHistory = useMemo(() => dedupeTrackerHistory(rawHistory, log), [rawHistory, log])

  return (
    <>
      {log.length ? (
        <ol data-testid="task-log" style={{ margin: 0, paddingLeft: 18 }}>
          {log.map((e) => (
            <li key={e.id} data-testid="task-log-row" data-field={e.field} style={{ overflowWrap: 'anywhere', marginBottom: 4 }}>
              <Text size="sm">{changeText(e, options)}</Text>
              {e.field === 'description' ? <ReplacedDescription from={e.from} /> : null}
              <Text size="xs" c="dimmed">
                {e.who ? `${e.who} · ` : ''}
                {e.source && e.source !== 'local' && e.source !== 'sent' ? (
                  <span data-testid={e.source === 'github' ? 'task-log-from-github' : 'task-log-from-tracker'}>
                    from {describeTracker(e.source).name} ·{' '}
                  </span>
                ) : null}
                <time dateTime={e.at}>{Number.isFinite(Date.parse(e.at)) ? new Date(e.at).toLocaleString() : e.at}</time>
              </Text>
            </li>
          ))}
        </ol>
      ) : remoteHistory.length === 0 ? (
        <>
          <Text size="sm" data-testid="task-log-empty">
            No changes recorded.
          </Text>
          <Hint>Later changes to this task are listed here.</Hint>
        </>
      ) : null}

      {logTotal > log.length ? (
        <Text size="xs">
          Showing the newest {log.length} of {logTotal}.
        </Text>
      ) : null}

      {remoteHistory.length > 0 ? (
        <div data-testid="task-tracker-history" style={{ marginTop: log.length ? 12 : 0 }}>
          <Text size="xs" fw={700} c="dimmed" mb={4}>
            Issue history from {trackerName} (read-only)
          </Text>
          <ol data-testid="task-tracker-history-list" style={{ margin: 0, paddingLeft: 18 }}>
            {remoteHistory.map((ev) => (
              <li
                key={ev.id}
                data-testid="task-tracker-history-row"
                data-event={ev.event}
                style={{ overflowWrap: 'anywhere', marginBottom: 4 }}
              >
                <Text size="sm">{historyEventText(ev)}</Text>
                <Text size="xs" c="dimmed">
                  {ev.actor ? `@${ev.actor} · ` : ''}
                  <span data-testid={trackerKind === 'github' ? 'task-history-from-github' : 'task-history-from-tracker'}>
                    from {trackerName} ·{' '}
                  </span>
                  <time dateTime={ev.at}>{Number.isFinite(Date.parse(ev.at)) ? new Date(ev.at).toLocaleString() : ev.at}</time>
                </Text>
              </li>
            ))}
          </ol>
          {rawHistory.length >= 200 ? (
            <Text size="xs" c="dimmed" mt={4} data-testid="task-tracker-history-cap">
              Showing up to the newest 200 events from {trackerName}.
            </Text>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
