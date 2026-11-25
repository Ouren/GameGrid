import { Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import { getPayload } from 'payload'
import React from 'react'

import { AddSourceForm } from '@/components/app/AddSourceForm'
import { GitRepos } from '@/components/app/GitRepos'
import { RuntimeStatus } from '@/components/app/RuntimeStatus'
import config from '@/payload.config'
import { currentOs } from '@/storage/paths'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Sources' }

export default async function SourcesPage() {
  const os = currentOs()
  const payload = await getPayload({ config: await config })
  const sources = await payload.find({ collection: 'folder-sources', limit: 0, pagination: false, depth: 0, sort: 'name' })

  return (
    <>
      <Title order={1} mb="md">
        Sources
      </Title>
      {sources.docs.length === 0 ? (
        <Text mb="lg">No folders yet.</Text>
      ) : (
        <Table mb="xl" aria-label="Folder sources" data-testid="sources-table">
          <TableThead>
            <TableTr>
              <TableTh scope="col">Name</TableTh>
              <TableTh scope="col">Folder (this computer)</TableTh>
              <TableTh scope="col">Status</TableTh>
            </TableTr>
          </TableThead>
          <TableTbody>
            {sources.docs.map((s) => {
              const maps = (s.mappings ?? {}) as Record<string, string>
              return (
                <TableTr key={s.id} data-testid="source-row">
                  <TableTd>{s.name}</TableTd>
                  <TableTd>{maps[os] ?? 'not set for this OS'}</TableTd>
                  <TableTd>
                    <RuntimeStatus sourceId={String(s.id)} />
                  </TableTd>
                </TableTr>
              )
            })}
          </TableTbody>
        </Table>
      )}
      <Title order={2} size="h3" mb="sm">
        Add folder
      </Title>
      <AddSourceForm os={os} />
      <Title order={2} size="h3" mt="xl" mb="sm">
        Git repositories
      </Title>
      <GitRepos />
    </>
  )
}
