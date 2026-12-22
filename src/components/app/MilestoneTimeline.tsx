'use client'

import { Badge, Group, Paper, Stack, Text } from '@mantine/core'
import Link from 'next/link'
import React, { useMemo } from 'react'

import { STATUS_COLOR, statusWord } from './tasksView'
import { computeTimelineLayout, type TimelineTaskInput } from './timelineUtils'

const ROW_H = 38

export type { TimelineTaskInput }

/** CSS Grid + inline SVG Milestone Timeline displaying scheduled bars, dependencies, and unscheduled tasks. */
export function MilestoneTimeline({
  milestoneDueOn,
  today,
  tasks,
}: {
  milestoneDueOn?: string | null
  today: string
  tasks: TimelineTaskInput[]
}) {
  const layout = useMemo(
    () => computeTimelineLayout({ tasks, today, milestoneDueOn }),
    [tasks, today, milestoneDueOn],
  )

  if (tasks.length === 0) {
    return (
      <Text size="sm" c="dimmed" data-testid="milestone-timeline-empty">
        No tasks assigned to this milestone yet.
      </Text>
    )
  }

  const chartH = Math.max(ROW_H, layout.scheduled.length * ROW_H)

  return (
    <Stack gap="sm" data-testid="milestone-timeline">
      {layout.scheduled.length > 0 ? (
        <Paper withBorder radius="md" p="sm" style={{ overflowX: 'auto' }}>
          <div style={{ minWidth: 640 }}>
            {/* Date ruler header */}
            <div style={{ display: 'grid', gridTemplateColumns: '220px 1fr', gap: 12, marginBottom: 6 }}>
              <Text size="xs" c="dimmed" fw={600}>
                Task
              </Text>
              <div style={{ position: 'relative', height: 20, borderBottom: '1px solid var(--mantine-color-default-border)' }}>
                {layout.ticks.map((t, i) => (
                  <span
                    key={`${t.day}-${i}`}
                    className="gg-num"
                    style={{
                      position: 'absolute',
                      left: `${t.pct}%`,
                      transform: i === layout.ticks.length - 1 ? 'translateX(-100%)' : i === 0 ? 'none' : 'translateX(-50%)',
                      fontSize: 11,
                      color: 'var(--mantine-color-dimmed)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {t.label}
                  </span>
                ))}
              </div>
            </div>

            {/* Task rows + chart bars + dependency connectors */}
            <div style={{ display: 'grid', gridTemplateColumns: '220px 1fr', gap: 12, position: 'relative' }}>
              <div>
                {layout.scheduled.map((t) => (
                  <div
                    key={t.id}
                    style={{
                      height: ROW_H,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      borderBottom: '1px solid var(--mantine-color-default-border)',
                      overflow: 'hidden',
                    }}
                  >
                    <Link prefetch={false}
                      className="gg-link"
                      href={`/tasks/${t.id}`}
                      style={{
                        fontSize: 13,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                      }}
                      title={t.title}
                    >
                      {t.ref ? `GGT-${t.ref} ` : ''}
                      {t.title}
                    </Link>
                    {t.blocked ? (
                      <Badge size="xs" color="orange" variant="light" title="Blocked by unfinished upstream task(s)">
                        Blocked
                      </Badge>
                    ) : null}
                  </div>
                ))}
              </div>

              <div style={{ position: 'relative', height: chartH }}>
                {/* Vertical Today and Milestone Due markers */}
                {layout.todayPct !== null ? (
                  <div
                    title={`Today (${today})`}
                    style={{
                      position: 'absolute',
                      top: 0,
                      bottom: 0,
                      left: `${layout.todayPct}%`,
                      borderLeft: '2px dashed var(--mantine-primary-color-filled)',
                      zIndex: 1,
                      pointerEvents: 'none',
                    }}
                  />
                ) : null}
                {layout.milestoneDuePct !== null ? (
                  <div
                    title={`Milestone due (${milestoneDueOn})`}
                    style={{
                      position: 'absolute',
                      top: 0,
                      bottom: 0,
                      left: `${layout.milestoneDuePct}%`,
                      borderLeft: '2px solid var(--gg-warn, #f08c00)',
                      zIndex: 1,
                      pointerEvents: 'none',
                    }}
                  />
                ) : null}

                {/* SVG dependency connectors */}
                {layout.edges.length > 0 ? (
                  <svg
                    viewBox={`0 0 1000 ${chartH}`}
                    preserveAspectRatio="none"
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      width: '100%',
                      height: '100%',
                      pointerEvents: 'none',
                      zIndex: 2,
                    }}
                  >
                    {layout.edges.map((e) => {
                      const x1 = e.fromPct * 10
                      const y1 = e.fromRow * ROW_H + ROW_H / 2
                      const x2 = e.toPct * 10
                      const y2 = e.toRow * ROW_H + ROW_H / 2
                      const midX = (x1 + x2) / 2
                      return (
                        <path
                          key={`${e.fromTaskId}-${e.toTaskId}`}
                          d={`M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`}
                          fill="none"
                          stroke="var(--mantine-color-dimmed)"
                          strokeWidth="1.5"
                          opacity={0.75}
                        />
                      )
                    })}
                  </svg>
                ) : null}

                {/* Horizontal task bars */}
                {layout.scheduled.map((t) => {
                  const color = STATUS_COLOR[t.status] ?? 'blue'
                  return (
                    <div
                      key={t.id}
                      style={{
                        position: 'relative',
                        height: ROW_H,
                        display: 'flex',
                        alignItems: 'center',
                        borderBottom: '1px solid var(--mantine-color-default-border)',
                      }}
                    >
                      <Link prefetch={false}
                        href={`/tasks/${t.id}`}
                        title={`${t.title} · ${statusWord(t.status)}${t.startDate ? ` · Start ${t.startDate}` : ''}${t.dueDate ? ` · Due ${t.dueDate}` : ''}`}
                        style={{
                          position: 'absolute',
                          left: `${t.startPct}%`,
                          width: `${t.widthPct}%`,
                          height: 22,
                          borderRadius: 4,
                          background: `var(--mantine-color-${color}-light)`,
                          border: `1px solid var(--mantine-color-${color}-filled)`,
                          color: 'var(--mantine-color-text)',
                          fontSize: 11,
                          fontWeight: 600,
                          paddingInline: 6,
                          display: 'flex',
                          alignItems: 'center',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          textDecoration: 'none',
                          zIndex: 3,
                        }}
                      >
                        {t.step ? `${t.step}: ` : ''}
                        {statusWord(t.status)}
                      </Link>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </Paper>
      ) : null}

      {layout.unscheduled.length > 0 ? (
        <Stack gap={4} data-testid="milestone-timeline-unscheduled">
          <Text size="xs" c="dimmed" fw={600}>
            Unscheduled tasks ({layout.unscheduled.length} without start/due dates)
          </Text>
          <Group gap="xs" wrap="wrap">
            {layout.unscheduled.map((t) => (
              <Link prefetch={false}
                key={t.id}
                href={`/tasks/${t.id}`}
                style={{ textDecoration: 'none' }}
              >
                <Badge
                  variant="light"
                  color={t.blocked ? 'orange' : (STATUS_COLOR[t.status] ?? 'gray')}
                  size="sm"
                >
                  {t.ref ? `GGT-${t.ref} ` : ''}
                  {t.title}
                  {t.blocked ? ' · Blocked' : ''}
                </Badge>
              </Link>
            ))}
          </Group>
        </Stack>
      ) : null}
    </Stack>
  )
}
