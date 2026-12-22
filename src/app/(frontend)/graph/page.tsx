import Link from 'next/link'
import React from 'react'

import { EmptyState } from '@/components/app/EmptyState'
import { NoProjectFolders } from '@/components/app/NoProjectFolders'
import { PageHeader } from '@/components/app/PageHeader'
import { WorkspaceGraphClient } from '@/components/app/WorkspaceGraphClient'
import { getRequestProject } from '@/runtime/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { loadWorkspaceGraphIndex } from '@/model/dependencyGraph'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Dependency graph' }

export default async function WorkspaceGraphPage({
  searchParams,
}: {
  searchParams: Promise<{ fileId?: string }>
}) {
  const sp = await searchParams
  const payload = await getAppPayload()
  const project = await getRequestProject(payload)
  const index = await loadWorkspaceGraphIndex(payload, project.id, { requestedFileId: sp.fileId })

  return (
    <>
      <PageHeader
        icon="wireframe"
        title="Dependency graph"
        hint={`Explore upstream impact and downstream links across indexed files in ${project.name}.`}
      >
        <Link prefetch={false} className="gg-link" href="/files">
          Back to files
        </Link>
      </PageHeader>
      {!index.hasFolders ? (
        <NoProjectFolders />
      ) : index.files.length === 0 ? (
        <EmptyState icon="wireframe" testId="workspace-graph-empty">
          No indexed asset files are present in this project yet.
        </EmptyState>
      ) : (
        <WorkspaceGraphClient key={project.id} files={index.files} initialFileId={index.initialFileId} />
      )}
    </>
  )
}
