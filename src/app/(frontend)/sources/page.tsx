import { Group, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Title } from '@mantine/core'
import { getPayload } from 'payload'
import React from 'react'

import { AddSourceForm } from '@/components/app/AddSourceForm'
import { EmptyState } from '@/components/app/EmptyState'
import { GithubSignInState } from '@/components/app/GithubSignInState'
import { GitRepos } from '@/components/app/GitRepos'
import { Hint, PageHeader } from '@/components/app/PageHeader'
import { RemoveSourceButton } from '@/components/app/RemoveSourceButton'
import { RuntimeStatus } from '@/components/app/RuntimeStatus'
import { currentProject } from '@/components/app/serverHelpers'
import { ShortPath } from '@/components/app/ShortPath'
import { SourceLinked } from '@/components/app/SourceLinked'
import { GIT_SECTION_ID } from '@/components/app/sourceLinks'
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
      <PageHeader icon="source" title="Sources" hint="The folders on this computer that GameGrid watches and indexes, and the Git repositories it knows about." />
      {sources.docs.length === 0 ? (
        <div style={{ marginBottom: 24 }}>
          <EmptyState icon="source">No folders yet.</EmptyState>
          <Hint>Use the Add folder form below. Its files are then indexed and shown on the Files page.</Hint>
        </div>
      ) : (
        <>
        <Table mb="sm" aria-label="Folder sources" data-testid="sources-table">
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
                  <TableTd>{maps[os] ? <ShortPath path={maps[os]} /> : 'not set for this OS'}</TableTd>
                  <TableTd>
                    <SourceProject sourceId={String(s.id)} sourceName={s.name} projectId={projectOf(s.project)} projects={projects} />
                  </TableTd>
                  <TableTd>
                    <Group gap="xs" wrap="wrap" align="center" justify="space-between">
                      <RuntimeStatus sourceId={String(s.id)} beside={<SourceLinked sourceId={String(s.id)} />} />
                      <RemoveSourceButton sourceId={String(s.id)} sourceName={s.name} />
                    </Group>
                  </TableTd>
                </TableTr>
              )
            })}
          </TableTbody>
        </Table>
        <div style={{ marginBottom: 24 }}>
          {sources.docs.some((s) => projectOf(s.project) === null) ? <Hint>A folder marked Unassigned belongs to no project. Choose a project for it so that project&rsquo;s naming rules and audits look at its files.</Hint> : null}
        </div>
        </>
      )}
      <Title order={2} size="h3" mb="sm">
        Add folder
      </Title>
      <AddSourceForm os={os} project={project} />
      <Title order={2} size="h3" mt="xl" mb="sm" id={GIT_SECTION_ID} style={{ scrollMarginTop: 72 }}>
        Git repositories
      </Title>
      <GithubSignInState />
      <GitRepos />
    </>
  )
}
