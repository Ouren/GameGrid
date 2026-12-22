'use client'

import { Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import { formatCountCompact } from '@/model/fileSpecs'
import type { VersionSpecPoint } from '@/model/versionProgression'
import { usePrefs } from '@/prefs/PrefsProvider'

import { formatSize } from './format'
import { ReviewBadge, type ReviewStatusUi } from './ReviewBadge'

function formatSignedSize(delta: number | null, mode: 'iec' | 'si'): { text: string; color?: string } {
  if (delta === null || delta === 0) return { text: '—' }
  const prefix = delta > 0 ? '+' : '-'
  const absText = formatSize(Math.abs(delta), mode)
  return {
    text: `${prefix}${absText}`,
    color: delta < 0 ? 'teal' : 'orange',
  }
}

function formatSignedCount(delta: number | null): { text: string; color?: string } {
  if (delta === null || delta === 0) return { text: '—' }
  const prefix = delta > 0 ? '+' : '-'
  return {
    text: `${prefix}${formatCountCompact(Math.abs(delta))}`,
    color: delta < 0 ? 'teal' : 'orange',
  }
}

export function VersionProgressionCard({ points }: { points: readonly VersionSpecPoint[] }) {
  const { prefs } = usePrefs()
  const sizeMode = prefs.units.fileSize

  const hasContent = points.length >= 2 || points.some((p) => p.totalBytes > 0 || p.totalTriangles > 0 || p.totalVramBytes > 0)
  if (!hasContent || points.length === 0) return null

  return (
    <Table aria-label="Version footprint progression" withRowBorders maw={760} data-testid="version-progression-card">
      <TableThead>
        <TableTr>
          <TableTh scope="col">Version</TableTh>
          <TableTh scope="col">Review</TableTh>
          <TableTh scope="col" className="gg-num">Files</TableTh>
          <TableTh scope="col" className="gg-num">Disk Size (Δ)</TableTh>
          <TableTh scope="col" className="gg-num">Triangles (Δ)</TableTh>
          <TableTh scope="col" className="gg-num">Est. VRAM (Δ)</TableTh>
        </TableTr>
      </TableThead>
      <TableTbody>
        {points.map((p) => {
          const sizeDelta = formatSignedSize(p.deltaBytes, sizeMode)
          const triDelta = formatSignedCount(p.deltaTriangles)
          const vramDelta = formatSignedSize(p.deltaVramBytes, sizeMode)
          const status = (p.reviewStatus === 'approved' || p.reviewStatus === 'needs-changes' ? p.reviewStatus : 'pending') as ReviewStatusUi
          return (
            <TableTr key={p.versionId} data-testid={`version-prog-row-${p.number}`}>
              <TableTd>
                <Link prefetch={false} className="gg-link" href={`/versions/${p.versionId}`}>
                  v{p.number}
                </Link>
              </TableTd>
              <TableTd>
                <ReviewBadge status={status} />
              </TableTd>
              <TableTd className="gg-num">{p.fileCount}</TableTd>
              <TableTd className="gg-num">
                {formatSize(p.totalBytes, sizeMode)}{' '}
                {sizeDelta.text !== '—' ? (
                  <Text span size="xs" c={sizeDelta.color}>
                    ({sizeDelta.text})
                  </Text>
                ) : null}
              </TableTd>
              <TableTd className="gg-num">
                {p.totalTriangles > 0 ? formatCountCompact(p.totalTriangles) : '—'}{' '}
                {triDelta.text !== '—' ? (
                  <Text span size="xs" c={triDelta.color}>
                    ({triDelta.text})
                  </Text>
                ) : null}
              </TableTd>
              <TableTd className="gg-num">
                {p.totalVramBytes > 0 ? formatSize(p.totalVramBytes, sizeMode) : '—'}{' '}
                {vramDelta.text !== '—' ? (
                  <Text span size="xs" c={vramDelta.color}>
                    ({vramDelta.text})
                  </Text>
                ) : null}
              </TableTd>
            </TableTr>
          )
        })}
      </TableTbody>
    </Table>
  )
}
