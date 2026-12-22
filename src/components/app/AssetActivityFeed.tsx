'use client'

import { Badge, Group, SegmentedControl, Stack, Text } from '@mantine/core'
import Link from 'next/link'
import React, { useMemo, useState } from 'react'

import type { AssetActivityEvent, AssetActivityKind } from '@/model/assetActivity'

type FilterKind = 'all' | AssetActivityKind

const KIND_LABELS: Record<AssetActivityKind, string> = {
  version: 'Version',
  review: 'Review',
  publish: 'Publish',
  note: 'Note',
  task: 'Task',
}

const KIND_COLORS: Record<AssetActivityKind, string> = {
  version: 'blue',
  review: 'orange',
  publish: 'green',
  note: 'gray',
  task: 'indigo',
}

export function AssetActivityFeed({ events }: { events: AssetActivityEvent[] }) {
  const [filter, setFilter] = useState<FilterKind>('all')

  const visible = useMemo(
    () => (filter === 'all' ? events : events.filter((e) => e.kind === filter)),
    [events, filter],
  )

  return (
    <Stack gap="sm" data-testid="asset-activity-feed">
      <SegmentedControl
        size="xs"
        aria-label="Filter asset activity"
        value={filter}
        onChange={(v) => setFilter(v as FilterKind)}
        data={[
          { value: 'all', label: `All (${events.length})` },
          { value: 'review', label: 'Reviews' },
          { value: 'publish', label: 'Publishes' },
          { value: 'version', label: 'Versions' },
          { value: 'note', label: 'Notes' },
          { value: 'task', label: 'Tasks' },
        ]}
      />

      {visible.length === 0 ? (
        <Text size="sm" c="dimmed">
          No activity recorded for this filter.
        </Text>
      ) : (
        <Stack gap={6}>
          {visible.map((ev) => (
            <div
              key={ev.id}
              data-testid="asset-activity-row"
              data-kind={ev.kind}
              style={{
                padding: '8px 10px',
                border: '1px solid var(--mantine-color-default-border)',
                borderRadius: 4,
                background: 'var(--gg-panel)',
              }}
            >
              <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                <Group gap="xs" wrap="wrap">
                  <Badge size="xs" variant="light" color={KIND_COLORS[ev.kind]}>
                    {KIND_LABELS[ev.kind]}
                  </Badge>
                  {ev.href ? (
                    <Link prefetch={false} className="gg-link" href={ev.href} style={{ fontSize: 13, fontWeight: 600 }}>
                      {ev.title}
                    </Link>
                  ) : (
                    <Text size="sm" fw={600}>
                      {ev.title}
                    </Text>
                  )}
                  {ev.badge ? (
                    <Badge size="xs" variant="default">
                      {ev.badge}
                    </Badge>
                  ) : null}
                </Group>
                <Text size="xs" c="dimmed" className="gg-num">
                  {ev.at.slice(0, 16).replace('T', ' ')}
                </Text>
              </Group>
              {ev.detail ? (
                <Text size="xs" c="dimmed" mt={4}>
                  {ev.detail}
                </Text>
              ) : null}
            </div>
          ))}
        </Stack>
      )}
    </Stack>
  )
}
