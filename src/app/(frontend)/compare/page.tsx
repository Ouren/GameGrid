import { Group, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import type { Payload } from 'payload'
import React from 'react'

import { PerfDeltaStrip } from '@/components/app/BudgetStrip'
import { compareHref } from '@/components/app/compareTargets'
import { CompareWithPrefs } from '@/components/app/CompareWithPrefs'
import { EmptyState } from '@/components/app/EmptyState'
import { formatSize } from '@/components/app/format'
import { PageHeader } from '@/components/app/PageHeader'
import { diffMetadata } from '@/components/app/metadataDiff'
import type { MetaBlock } from '@/components/app/metadataDiff'
import { ReviewBadge } from '@/components/app/ReviewBadge'
import { currentPrefs } from '@/components/app/serverHelpers'
import { EXPORT_LINKS_ANALYZER } from '@/indexer/exportLinks'
import { getAppPayload } from '@/lib/getAppPayload'
import { versionsForFile } from '@/model'
import { diffFileSpecs, extractFileSpecs } from '@/model/fileSpecs'
import { getPreviewSource } from '@/preview'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Compare' }

const idOf = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number }).id : v)

/** Everything one side shows; null when there is no such file. */
async function loadSide(payload: Payload, raw: unknown, wanted: unknown) {
  if (typeof raw !== 'string' || !/^\d{1,15}$/.test(raw)) return null
  const id = Number(raw)
  const file = await payload.findByID({ collection: 'files', id, depth: 0 }).catch(() => null)
  if (!file) return null
  const [versions, meta, source] = await Promise.all([
    versionsForFile(payload, id),
    payload.find({ collection: 'file-metadata', where: { fileRecordId: { equals: String(id) } }, sort: 'analyzer', limit: 0, pagination: false, depth: 0 }),
    file.class === 'code' ? Promise.resolve({ kind: 'none' as const, reason: 'Code files are never previewed.' }) : getPreviewSource(payload, id, { inCompare: true }),
  ])
  // The version the user compared from, if it holds the file; else the newest one that does.
  const chosen = versions.find((v) => String(v.id) === wanted)
  const version = chosen ?? versions[0] ?? null
  const asset = version ? await payload.findByID({ collection: 'assets', id: idOf(version.asset), depth: 0, select: { name: true } }).catch(() => null) : null
  const blocks: MetaBlock[] = meta.docs.filter((m) => !m.error && m.analyzer !== EXPORT_LINKS_ANALYZER).map((m) => ({ analyzer: m.analyzer, data: m.data }))
  const versionName = version ? `${asset?.name ?? 'Asset'} v${version.number}` : null
  return { id, file, version, versionName, blocks, failed: meta.docs.filter((m) => m.error && m.analyzer !== EXPORT_LINKS_ANALYZER).map((m) => m.analyzer), source, chosen: chosen ? Number(chosen.id) : undefined }
}

type Side = NonNullable<Awaited<ReturnType<typeof loadSide>>>

const labelOf = (s: Side, letter: string) => `${letter}: ${s.file.name}${s.versionName ? ` (${s.versionName})` : ''}`
const mono = { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 12 }

export default async function ComparePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const payload = await getAppPayload()
  const [a, b] = await Promise.all([loadSide(payload, params.a, params.va), loadSide(payload, params.b, params.vb)])

  if (!a || !b) {
    return (
      <Stack gap="sm">
        <PageHeader icon="compare" title="Compare" hint="Compare two files and their analysis values side by side." />
        <EmptyState
          icon="compare"
          testId="compare-missing"
          action={
            <Group gap="sm">
              <Link className="gg-link" href="/files">
                Files
              </Link>
              <Link className="gg-link" href="/versions">
                Versions
              </Link>
            </Group>
          }
        >
          Pick two files from Files or a version to compare them.
        </EmptyState>
      </Stack>
    )
  }

  const units = (await currentPrefs(payload)).units
  const sides = [a, b]
  // An analyzer that failed on one side is left out of both, so its other values do not read as differences.
  const bad = new Set([...a.failed, ...b.failed])
  const usable = (blocks: MetaBlock[]) => blocks.filter((x) => !bad.has(x.analyzer))
  const diff = diffMetadata(usable(a.blocks), usable(b.blocks))
  const perfDeltas = diffFileSpecs(
    extractFileSpecs({ ext: a.file.ext, assetType: a.file.assetType, size: a.file.size }, a.blocks),
    extractFileSpecs({ ext: b.file.ext, assetType: b.file.assetType, size: b.file.size }, b.blocks),
  )
  const failed = sides.flatMap((s, i) => s.failed.map((name) => `${i === 0 ? 'A' : 'B'} (${name})`))
  const rows: [string, (s: Side) => React.ReactNode][] = [
    [
      'Name',
      (s) => (
        <>
          <Link className="gg-link" href={`/files/${s.id}`}>
            {s.file.name}
          </Link>
          <Text size="xs" c="dimmed">
            {s.file.relPath}
          </Text>
        </>
      ),
    ],
    [
      'Version',
      (s) =>
        s.version ? (
          <Link className="gg-link" href={`/versions/${s.version.id}`}>
            {s.versionName}
          </Link>
        ) : (
          'not in a version'
        ),
    ],
    ['Review', (s) => (s.version ? <ReviewBadge status={s.version.reviewStatus ?? 'pending'} /> : 'not in a version')],
    ['Size', (s) => formatSize(s.file.size, units.fileSize)],
    ['On disk', (s) => s.file.status],
  ]

  return (
    <Stack gap="lg" data-testid="compare-page">
      <PageHeader icon="compare" title="Compare" hint="Compare two files and their analysis values side by side.">
        <Link className="gg-link" href={compareHref(b.id, a.id, { va: b.chosen, vb: a.chosen })} data-testid="compare-swap">
          Swap A and B
        </Link>
      </PageHeader>

      <Table aria-label="The two files" data-testid="compare-summary" layout="fixed">
        <TableThead>
          <TableTr>
            <TableTh w={110}>
              <span className="gg-sr">Property</span>
            </TableTh>
            <TableTh scope="col">A</TableTh>
            <TableTh scope="col">B</TableTh>
          </TableTr>
        </TableThead>
        <TableTbody>
          {rows.map(([label, show]) => (
            <TableTr key={label}>
              <TableTh scope="row">{label}</TableTh>
              <TableTd>{show(a)}</TableTd>
              <TableTd>{show(b)}</TableTd>
            </TableTr>
          ))}
        </TableTbody>
      </Table>

      <CompareWithPrefs key={`${a.id}-${b.id}`} a={{ source: a.source, label: labelOf(a, 'A') }} b={{ source: b.source, label: labelOf(b, 'B') }} />

      {perfDeltas.length > 0 ? <PerfDeltaStrip deltas={perfDeltas} label="Performance delta (A → B)" /> : null}

      <section aria-labelledby="diff-h">
        <Title order={2} size="h3" id="diff-h" mb="xs">
          Analysis differences
        </Title>
        {failed.length ? (
          <Text size="sm" c="red" mb="xs">
            Left out for both files, because one could not be read: {failed.join(', ')}.
          </Text>
        ) : null}
        {diff.rows.length === 0 ? (
          <EmptyState icon="compare" compact>
            No analysis data for these files.
          </EmptyState>
        ) : (
          <>
            <Text size="sm" mb="xs" data-testid="compare-diff-count">
              {diff.changed === 0 ? 'No differences.' : `${diff.changed} ${diff.changed === 1 ? 'value differs' : 'values differ'}, listed first.`}
              {diff.truncated ? ` Only the first ${diff.rows.length} rows are shown.` : ''}
            </Text>
            <Table aria-label="Analysis values of A and B" data-testid="compare-diff" withTableBorder>
              <TableThead>
                <TableTr>
                  <TableTh scope="col">Value</TableTh>
                  <TableTh scope="col">A</TableTh>
                  <TableTh scope="col">B</TableTh>
                </TableTr>
              </TableThead>
              <TableTbody>
                {diff.rows.map((r) => (
                  <TableTr key={r.key} data-testid="compare-diff-row" data-key={r.key} data-changed={r.changed ? 'true' : 'false'} bg={r.changed ? 'var(--mantine-color-default-hover)' : undefined}>
                    <TableTh scope="row" style={{ ...mono, fontWeight: r.changed ? 700 : 400 }}>
                      {r.changed ? (
                        <>
                          <span aria-hidden="true">{'≠'} </span>
                          <span className="gg-sr">Changed: </span>
                        </>
                      ) : null}
                      {r.key}
                    </TableTh>
                    <TableTd style={mono}>{r.a ?? <em>missing</em>}</TableTd>
                    <TableTd style={mono}>{r.b ?? <em>missing</em>}</TableTd>
                  </TableTr>
                ))}
              </TableTbody>
            </Table>
          </>
        )}
      </section>
    </Stack>
  )
}
