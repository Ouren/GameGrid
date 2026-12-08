import { Button, Group, NativeSelect, TextInput, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import { RememberList } from '@/components/app/BackLink'
import { EmptyState } from '@/components/app/EmptyState'
import { ExportSummary } from '@/components/app/ExportSummary'
import { FileThumb, firstFileId } from '@/components/app/FileThumb'
import { Hint, PageHeader } from '@/components/app/PageHeader'
import { ReviewBadge } from '@/components/app/ReviewBadge'
import { currentProjectId } from '@/components/app/serverHelpers'
import { getAppPayload } from '@/lib/getAppPayload'
import { buildVersionsWhere, VERSION_REVIEW_VALUES } from '@/model/versionQuery'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Versions' }

const REVIEWS = VERSION_REVIEW_VALUES
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''

export default async function VersionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams
  const review = (REVIEWS as readonly string[]).includes(first(sp.review)) ? first(sp.review) : ''
  const q = first(sp.q).trim().slice(0, 100)
  const hasFilters = Boolean(q || review)
  const payload = await getAppPayload()
  const projectId = await currentProjectId(payload)
  const built = await buildVersionsWhere(payload, { projectId, review, q })
  const res =
    built.empty || !built.where
      ? { docs: [], totalDocs: 0 }
      : await payload.find({ collection: 'versions', where: built.where, sort: '-id', limit: 200, depth: 1 })

  return (
    <>
      <RememberList list="/versions" />
      <PageHeader icon="version" title="Versions" hint="Each version groups the files of one revision of an asset. Open one to review, compare or publish it." />
      <form method="get" action="/versions" role="search" aria-label="Filter versions">
        <Group align="flex-end" gap="sm" mb="sm">
          <TextInput label="Asset name" name="q" defaultValue={q} data-testid="versions-filter-q" />
          <NativeSelect label="Review" name="review" defaultValue={review} data-testid="versions-filter-review" data={[{ value: '', label: 'Any review status' }, ...REVIEWS.map((r) => ({ value: r, label: r.replace('-', ' ') }))]} />
          <Button type="submit" data-testid="versions-filter-apply">
            Filter
          </Button>
        </Group>
      </form>
      <ExportSummary review={review || undefined} q={q || undefined} />
      <Text size="sm" mt="xs" mb="xs" data-testid="versions-count">
        {res.totalDocs} version{res.totalDocs === 1 ? '' : 's'}{res.totalDocs > res.docs.length ? ` (showing the newest ${res.docs.length})` : ''}
      </Text>
      {res.docs.length === 0 ? (
        hasFilters ? (
          <EmptyState
            icon="version"
            testId="versions-filtered-empty"
            action={
              <Button component={Link} href="/versions" variant="default" size="sm" data-testid="versions-clear-filters">
                Clear filters
              </Button>
            }
          >
            No matching versions.
          </EmptyState>
        ) : (
          <>
            <EmptyState icon="version" testId="versions-empty">
              No versions yet. A version groups the files of one revision of an asset.
            </EmptyState>
            <Hint>To make one, select files on the Files page, then choose Create asset… or Add as new version of….</Hint>
          </>
        )
      ) : (
        <Table aria-label="Versions" data-testid="versions-table">
          <TableThead>
            <TableTr>
              <TableTh scope="col" w={52}>
                Preview
              </TableTh>
              <TableTh scope="col">Asset</TableTh>
              <TableTh scope="col">Version</TableTh>
              <TableTh scope="col">Review</TableTh>
              <TableTh scope="col">Files</TableTh>
            </TableTr>
          </TableThead>
          <TableTbody>
            {res.docs.map((v) => (
              <TableTr key={v.id} data-testid="version-row" data-version-id={v.id}>
                <TableTd>
                  <FileThumb id={firstFileId(v.files)} />
                </TableTd>
                <TableTd>{typeof v.asset === 'object' && v.asset ? v.asset.name : `Asset ${v.asset}`}</TableTd>
                <TableTd>
                  <Link className="gg-link" href={`/versions/${v.id}`} data-testid="version-link">
                    v{v.number}
                    {v.description ? ` – ${v.description}` : ''}
                  </Link>
                </TableTd>
                <TableTd>
                  <ReviewBadge status={v.reviewStatus ?? 'pending'} testId="version-review-badge" />
                </TableTd>
                <TableTd className="gg-num">{(v.files ?? []).length}</TableTd>
              </TableTr>
            ))}
          </TableTbody>
        </Table>
      )}
    </>
  )
}
