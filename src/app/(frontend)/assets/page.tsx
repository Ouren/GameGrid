import { Table, TableTbody, TableTd, TableTh, TableThead, TableTr } from '@mantine/core'
import Link from 'next/link'
import { getPayload } from 'payload'
import React from 'react'

import { EmptyState } from '@/components/app/EmptyState'
import { FileThumb, firstFileId } from '@/components/app/FileThumb'
import { PageHeader } from '@/components/app/PageHeader'
import { currentProjectId } from '@/components/app/serverHelpers'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Assets' }

export default async function AssetsPage() {
  const payload = await getPayload({ config: await config })
  const res = await payload.find({ collection: 'assets', where: { project: { equals: await currentProjectId(payload) } }, sort: 'name', limit: 500, depth: 0 })

  return (
    <>
      <PageHeader icon="asset" title="Assets" hint="The assets of the current project. An asset collects files into numbered versions that can be reviewed." />
      {res.docs.length === 0 ? (
        <EmptyState icon="asset">No assets yet. Select files in Files and choose &ldquo;Create asset&hellip;&rdquo;.</EmptyState>
      ) : (
        <Table aria-label="Assets" data-testid="assets-table">
          <TableThead>
            <TableTr>
              <TableTh scope="col" w={52}>
                Preview
              </TableTh>
              <TableTh scope="col">Name</TableTh>
              <TableTh scope="col">Type</TableTh>
              <TableTh scope="col">Status</TableTh>
              <TableTh scope="col">Files</TableTh>
            </TableTr>
          </TableThead>
          <TableTbody>
            {res.docs.map((a) => (
              <TableTr key={a.id} data-testid="asset-row" data-asset-id={a.id}>
                <TableTd>
                  <FileThumb id={firstFileId(a.files)} />
                </TableTd>
                <TableTd>
                  <Link className="gg-link" href={`/assets/${a.id}`} data-testid="asset-link">
                    {a.name}
                  </Link>
                </TableTd>
                <TableTd>{a.assetType}</TableTd>
                <TableTd>{a.status}</TableTd>
                <TableTd>{(a.files ?? []).length}</TableTd>
              </TableTr>
            ))}
          </TableTbody>
        </Table>
      )}
    </>
  )
}
