import { Box, Group, Paper, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import { formatBytes } from '@/audits/util'
import type { FootprintBucket, ProjectFootprint } from '@/model/projectFootprint'

const BUCKET_COLOR: Readonly<Record<FootprintBucket, string>> = {
  images: '#228be6',
  models: '#15aabf',
  audio: '#40c057',
  video: '#fab005',
  engine: '#7950f2',
  other: '#868e96',
}

/** Displays tracked storage breakdown, duplicate savings, and heaviest asset files on `/audits`. */
export function ProjectFootprintCard({ footprint }: { footprint: ProjectFootprint }) {
  if (footprint.totalFiles === 0) return null

  return (
    <Paper withBorder p="md" mb="md" radius="sm" data-testid="project-footprint-card">
      <Stack gap="xs">
        <Group justify="space-between" align="baseline" wrap="wrap" gap="xs">
          <Title order={2} size="h4">
            Storage footprint
          </Title>
          <Text size="sm" c="dimmed" data-testid="project-footprint-summary">
            {formatBytes(footprint.totalBytes)} across {footprint.totalFiles.toLocaleString('en-US')} tracked assets
            {footprint.duplicateReclaimableBytes > 0 ? (
              <>
                {' · '}
                <Link prefetch={false} className="gg-link" href="/audits?audit=duplicates">
                  {formatBytes(footprint.duplicateReclaimableBytes)} reclaimable across {footprint.duplicateGroups} duplicate{' '}
                  {footprint.duplicateGroups === 1 ? 'group' : 'groups'}
                </Link>
              </>
            ) : null}
          </Text>
        </Group>

        {footprint.totalBytes > 0 && (
          <div
            aria-hidden="true"
            style={{
              display: 'flex',
              height: 8,
              width: '100%',
              borderRadius: 4,
              overflow: 'hidden',
              background: 'var(--mantine-color-default-border)',
            }}
          >
            {footprint.byCategory.map((c) => (
              <div
                key={c.category}
                title={`${c.label}: ${formatBytes(c.bytes)} (${c.sharePct}%)`}
                style={{
                  width: `${Math.max(c.sharePct, 0.5)}%`,
                  background: BUCKET_COLOR[c.category],
                }}
              />
            ))}
          </div>
        )}

        <Group gap="md" wrap="wrap">
          {footprint.byCategory.map((c) => (
            <Group key={c.category} gap={6} align="center">
              <Box
                aria-hidden="true"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 2,
                  background: BUCKET_COLOR[c.category],
                }}
              />
              <Text size="xs">
                {c.label}: {formatBytes(c.bytes)} ({c.files.toLocaleString('en-US')})
              </Text>
            </Group>
          ))}
        </Group>

        {footprint.largestFiles.length > 0 && (
          <details>
            <summary style={{ cursor: 'pointer', fontSize: 13 }}>
              Largest tracked files ({footprint.largestFiles.length})
            </summary>
            <Table mt="xs" striped highlightOnHover>
              <TableThead>
                <TableTr>
                  <TableTh>File</TableTh>
                  <TableTh>Path</TableTh>
                  <TableTh>Type</TableTh>
                  <TableTh ta="right">Size</TableTh>
                </TableTr>
              </TableThead>
              <TableTbody>
                {footprint.largestFiles.map((f) => (
                  <TableTr key={f.id}>
                    <TableTd>
                      <Link prefetch={false} className="gg-link" href={`/files/${f.id}`}>
                        {f.name}
                      </Link>
                    </TableTd>
                    <TableTd style={{ overflowWrap: 'anywhere' }}>{f.relPath}</TableTd>
                    <TableTd>{f.assetType}</TableTd>
                    <TableTd ta="right">{formatBytes(f.size)}</TableTd>
                  </TableTr>
                ))}
              </TableTbody>
            </Table>
          </details>
        )}
      </Stack>
    </Paper>
  )
}
