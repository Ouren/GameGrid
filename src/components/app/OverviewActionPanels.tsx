/** Actionable Overview panels: Needs your review, recent Review queues, and workspace quick jumps. */
import { Badge, Group, Paper, SimpleGrid, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import type { OverviewActionData } from '@/model/overviewSummary'

import { GameIcon } from './GameIcon'
import { ReviewBadge } from './ReviewBadge'

export function OverviewActionPanels({ data, hasFolders }: { data: OverviewActionData; hasFolders: boolean }) {
  const showReview = data.needsReview.length > 0
  const showQueues = data.playlists.length > 0 || hasFolders
  if (!showReview && !showQueues) return null

  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md" mt="md" data-testid="overview-action-panels">
      <Paper withBorder bg="var(--gg-card)" radius="md" p="sm" data-testid="overview-needs-review">
        <Group justify="space-between" mb="xs">
          <Group gap="xs">
            <GameIcon name="version" size={20} />
            <Title order={2} size="h4">
              Needs your review
            </Title>
          </Group>
          <Link prefetch={false} className="gg-link" href="/versions?review=pending" style={{ fontSize: 'var(--mantine-font-size-xs)' }}>
            All pending
          </Link>
        </Group>
        {data.needsReview.length === 0 ? (
          <Text size="sm" c="dimmed">
            No pending versions right now.
          </Text>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {data.needsReview.map((v) => (
              <li key={v.id} style={{ padding: '4px 0', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Link prefetch={false} className="gg-link" href={`/versions/${v.id}`} style={{ fontWeight: 500 }}>
                  {v.assetName} v{v.number}
                </Link>
                {v.step ? (
                  <Badge size="xs" variant="light">
                    {v.step}
                  </Badge>
                ) : null}
                <ReviewBadge status={v.reviewStatus} />
              </li>
            ))}
          </ul>
        )}
      </Paper>

      <Paper withBorder bg="var(--gg-card)" radius="md" p="sm" data-testid="overview-review-queues">
        <Group justify="space-between" mb="xs">
          <Group gap="xs">
            <GameIcon name="asset" size={20} />
            <Title order={2} size="h4">
              Review queues &amp; views
            </Title>
          </Group>
          <Link prefetch={false} className="gg-link" href="/review" style={{ fontSize: 'var(--mantine-font-size-xs)' }}>
            All queues
          </Link>
        </Group>
        {data.playlists.length === 0 ? (
          <Text size="sm" c="dimmed" mb="xs">
            No review queues yet.{' '}
            <Link prefetch={false} className="gg-link" href="/review">
              Create one
            </Link>
            .
          </Text>
        ) : (
          <ul style={{ listStyle: 'none', margin: '0 0 8px', padding: 0 }}>
            {data.playlists.map((p) => (
              <li key={p.id} style={{ padding: '4px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
                <Link prefetch={false} className="gg-link" href={`/review/${p.id}`} style={{ fontWeight: 500 }}>
                  {p.name}
                </Link>
                <Badge size="xs" variant="default">
                  {p.kind === 'dynamic' ? 'dynamic' : `${p.count ?? 0} versions`}
                </Badge>
              </li>
            ))}
          </ul>
        )}
        <Group gap="sm" pt={6} style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
          <Link prefetch={false} className="gg-link" href="/assets?view=matrix" style={{ fontSize: 'var(--mantine-font-size-xs)' }}>
            Asset matrix
          </Link>
          <Link prefetch={false} className="gg-link" href="/readiness" style={{ fontSize: 'var(--mantine-font-size-xs)' }}>
            Readiness
          </Link>
          <Link prefetch={false} className="gg-link" href="/milestones" style={{ fontSize: 'var(--mantine-font-size-xs)' }}>
            Milestones
          </Link>
        </Group>
      </Paper>
    </SimpleGrid>
  )
}
