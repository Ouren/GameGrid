import { Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import { getPayload } from 'payload'
import React from 'react'

import { AddSourceForm } from '@/components/app/AddSourceForm'
import { GitRepos } from '@/components/app/GitRepos'
import { RuntimeStatus } from '@/components/app/RuntimeStatus'
import { currentProject } from '@/components/app/serverHelpers'
import { SourceProject } from '@/components/app/SourceProject'
import config from '@/payload.config'
import { currentOs } from '@/storage/paths'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Sources' }

export default async function SourcesPage() {
  const os = currentOs()
  const payload = await getPayload({ config: await config })
  const sources = await payload.find({ collection: 'folder-sources', limit: 0, pagination: false, depth: 0, sort: 'name' })
  const project = await currentProject()
  // Read after currentProject(), which creates the first project when there is none.
  const projects = (await payload.find({ collection: 'projects', limit: 0, pagination: false, depth: 0, sort: 'name', select: { name: true } })).docs.map((p) => ({ id: Number(p.id), name: String(p.name) }))
  const projectOf = (v: unknown): number | null => (v === null || v === undefined ? null : Number(typeof v === 'object' ? (v as { id: number }).id : v))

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
              <TableTh scope="col">Project</TableTh>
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
                    <SourceProject sourceId={String(s.id)} sourceName={s.name} projectId={projectOf(s.project)} projects={projects} />
                  </TableTd>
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
      <AddSourceForm os={os} project={project} />
      <Title order={2} size="h3" mt="xl" mb="sm">
        Git repositories
      </Title>
      <GitRepos />
    </>
  )
}
