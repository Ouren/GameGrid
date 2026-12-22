'use client'

import { Badge, Button, Group, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React, { useMemo, useState } from 'react'

import type { BreakdownStatus, SceneBreakdownResult } from '@/model/breakdown'

const STATUS_UI: Record<BreakdownStatus, { label: string; color: string }> = {
  missing: { label: 'Missing', color: 'red' },
  'needs-changes': { label: 'Needs changes', color: 'red' },
  'older-version': { label: 'Older version', color: 'orange' },
  'changed-since-publish': { label: 'Changed since publish', color: 'orange' },
  'stale-export': { label: 'Stale export', color: 'orange' },
  ok: { label: 'Up to date', color: 'green' },
}

export function SceneBreakdownCard({ breakdown }: { breakdown: SceneBreakdownResult }) {
  const [issuesOnly, setIssuesOnly] = useState(breakdown.issues > 0)
  const visible = useMemo(
    () => (issuesOnly ? breakdown.items.filter((i) => i.status !== 'ok') : breakdown.items),
    [breakdown.items, issuesOnly],
  )

  if (breakdown.total === 0) return null

  return (
    <section aria-labelledby="breakdown-h" data-testid="scene-breakdown-card">
      <Group justify="space-between" align="center" wrap="wrap" gap="xs" mb="xs">
        <div>
          <Title order={2} size="h3" id="breakdown-h">
            Scene breakdown
          </Title>
          <Text size="xs" c="dimmed" data-testid="scene-breakdown-summary">
            <span className="gg-num">{breakdown.issues}</span> issue{breakdown.issues === 1 ? '' : 's'} &middot;{' '}
            <span className="gg-num">{breakdown.counts.ok}</span> up to date
          </Text>
        </div>
        <Button
          size="compact-xs"
          variant={issuesOnly ? 'filled' : 'default'}
          aria-pressed={issuesOnly}
          onClick={() => setIssuesOnly((v) => !v)}
          data-testid="scene-breakdown-toggle"
        >
          {issuesOnly ? 'Show all' : 'Issues only'}
        </Button>
      </Group>

      {visible.length === 0 ? (
        <Text size="sm" c="dimmed">
          All {breakdown.total} dependencies are up to date.
        </Text>
      ) : (
        <Table aria-label="Scene dependency breakdown" withRowBorders>
          <TableThead>
            <TableTr>
              <TableTh>Dependency</TableTh>
              <TableTh>Status</TableTh>
              <TableTh>Details</TableTh>
            </TableTr>
          </TableThead>
          <TableTbody>
            {visible.slice(0, 100).map((item, idx) => {
              const ui = STATUS_UI[item.status]
              const badgeLabel =
                item.status === 'older-version' && item.latestVersionNumber ? `Newer v${item.latestVersionNumber}` : ui.label
              return (
                <TableTr key={`${item.targetPath}:${idx}`} data-testid="scene-breakdown-row" data-status={item.status}>
                  <TableTd>
                    {item.fileId ? (
                      <Link prefetch={false} className="gg-link" href={`/files/${item.fileId}`}>
                        {item.name}
                      </Link>
                    ) : (
                      item.name
                    )}
                    <Text size="xs" c="dimmed" ff="monospace">
                      {item.targetPath}
                    </Text>
                  </TableTd>
                  <TableTd>
                    <Badge size="xs" variant="light" color={ui.color}>
                      {badgeLabel}
                    </Badge>
                  </TableTd>
                  <TableTd>
                    <Stack gap={2}>
                      <Text size="xs">{item.reason}</Text>
                      {item.latestVersionId && item.latestVersionNumber ? (
                        <Link prefetch={false} className="gg-link" href={`/versions/${item.latestVersionId}`} style={{ fontSize: 12 }}>
                          Open v{item.latestVersionNumber}
                        </Link>
                      ) : null}
                    </Stack>
                  </TableTd>
                </TableTr>
              )
            })}
          </TableTbody>
        </Table>
      )}
    </section>
  )
}
