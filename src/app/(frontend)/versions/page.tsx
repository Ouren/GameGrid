import { Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { getPayload } from 'payload'
import React from 'react'

import { ReviewBadge } from '@/components/app/ReviewBadge'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export default async function VersionsPage() {
  const payload = await getPayload({ config: await config })
  const res = await payload.find({ collection: 'versions', sort: '-id', limit: 200, depth: 1 })

  return (
    <>
      <Title order={1} mb="md">
        Versions
      </Title>
      {res.docs.length === 0 ? (
        <Text>No versions yet. A version groups the files of one revision of an asset.</Text>
      ) : (
        <Table aria-label="Versions" data-testid="versions-table">
          <TableThead>
            <TableTr>
              <TableTh scope="col">Asset</TableTh>
              <TableTh scope="col">Version</TableTh>
              <TableTh scope="col">Review</TableTh>
              <TableTh scope="col">Files</TableTh>
            </TableTr>
          </TableThead>
          <TableTbody>
            {res.docs.map((v) => (
              <TableTr key={v.id} data-testid="version-row" data-version-id={v.id}>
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
                <TableTd>{(v.files ?? []).length}</TableTd>
              </TableTr>
            ))}
          </TableTbody>
        </Table>
      )}
    </>
  )
}
