import Link from 'next/link'
import React from 'react'

import { EmptyState } from '@/components/app/EmptyState'
import { NoProjectFolders } from '@/components/app/NoProjectFolders'
import { PageHeader } from '@/components/app/PageHeader'
import { WorkspaceGraphClient, type WorkspaceGraphFileItem } from '@/components/app/WorkspaceGraphClient'
import { getRequestProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { SIDECAR_KINDS } from '@/model/references'
import { chunked } from '@/model/tx'
import { projectSources } from '@/naming/active'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Dependency graph' }

const MAX_REF_ROWS = 5000
const MAX_SIDEBAR_FILES = 500

interface FileRow {
  id: string | number
  name?: string | null
  relPath?: string | null
  assetType?: string | null
}

interface RefRow {
  sourceFileId?: string | null
  targetFileId?: string | null
}

const toQueryId = (id: string): number | string => (/^\d+$/.test(id) ? Number(id) : id)

export default async function WorkspaceGraphPage({
  searchParams,
}: {
  searchParams: Promise<{ fileId?: string }>
}) {
  const sp = await searchParams
  const requestedFileId = sp.fileId && /^\d{1,15}$/.test(sp.fileId) ? String(Number(sp.fileId)) : null

  const payload = await getAppPayload()
  const project = await getRequestProject(payload)
  const sources = await projectSources(payload, project.id)

  if (sources.length === 0) {
    return (
      <>
        <PageHeader
          icon="wireframe"
          title="Dependency graph"
          hint={`Explore upstream impact and downstream links across files in ${project.name}.`}
        >
          <Link className="gg-link" href="/files">
            Back to files
          </Link>
        </PageHeader>
        <NoProjectFolders />
      </>
    )
  }

  const sourceIds = sources.map((s) => String(s.id))

  // Count non-sidecar references first so files with active links are always prioritized.
  const incomingCounts = new Map<string, number>()
  const outgoingCounts = new Map<string, number>()
  const refsRes = await payload.find({
    collection: 'file-references',
    where: { kind: { not_in: [...SIDECAR_KINDS] } },
    select: { sourceFileId: true, targetFileId: true },
    limit: MAX_REF_ROWS,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  for (const row of refsRes.docs as RefRow[]) {
    if (row.sourceFileId) {
      const src = String(row.sourceFileId)
      outgoingCounts.set(src, (outgoingCounts.get(src) ?? 0) + 1)
    }
    if (row.targetFileId) {
      const dst = String(row.targetFileId)
      incomingCounts.set(dst, (incomingCounts.get(dst) ?? 0) + 1)
    }
  }

  const refFileIds = [...new Set([...incomingCounts.keys(), ...outgoingCounts.keys()])].sort(
    (a, b) =>
      (incomingCounts.get(b) ?? 0) + (outgoingCounts.get(b) ?? 0) -
      ((incomingCounts.get(a) ?? 0) + (outgoingCounts.get(a) ?? 0)),
  )
  if (requestedFileId) {
    const existingIdx = refFileIds.indexOf(requestedFileId)
    if (existingIdx > 0) refFileIds.splice(existingIdx, 1)
    if (existingIdx !== 0) refFileIds.unshift(requestedFileId)
  }

  const fileMap = new Map<string, FileRow>()

  for (const part of chunked(refFileIds.slice(0, MAX_SIDEBAR_FILES))) {
    const res = await payload.find({
      collection: 'files',
      where: {
        and: [
          { sourceId: { in: sourceIds } },
          { status: { equals: 'present' } },
          { class: { not_equals: 'code' } },
          { id: { in: part.map(toQueryId) } },
        ],
      },
      select: { name: true, relPath: true, assetType: true },
      limit: part.length,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const doc of res.docs as FileRow[]) {
      fileMap.set(String(doc.id), doc)
    }
  }

  if (fileMap.size < MAX_SIDEBAR_FILES) {
    const remaining = MAX_SIDEBAR_FILES - fileMap.size
    const extraRes = await payload.find({
      collection: 'files',
      where: {
        and: [
          { sourceId: { in: sourceIds } },
          { status: { equals: 'present' } },
          { class: { not_equals: 'code' } },
        ],
      },
      sort: 'relPath',
      select: { name: true, relPath: true, assetType: true },
      limit: remaining,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    for (const doc of extraRes.docs as FileRow[]) {
      const id = String(doc.id)
      if (!fileMap.has(id) && fileMap.size < MAX_SIDEBAR_FILES) {
        fileMap.set(id, doc)
      }
    }
  }

  const items: WorkspaceGraphFileItem[] = [...fileMap.entries()].map(([id, doc]) => {
    const incomingCount = incomingCounts.get(id) ?? 0
    const outgoingCount = outgoingCounts.get(id) ?? 0
    const relPath = String(doc.relPath ?? '')
    return {
      id,
      name: String(doc.name || relPath || id),
      relPath,
      assetType: String(doc.assetType ?? 'other'),
      incomingCount,
      outgoingCount,
      totalRefs: incomingCount + outgoingCount,
    }
  })

  items.sort(
    (a, b) =>
      b.totalRefs - a.totalRefs ||
      a.relPath.localeCompare(b.relPath) ||
      a.name.localeCompare(b.name),
  )

  const initialFileId =
    requestedFileId && items.some((item) => item.id === requestedFileId)
      ? requestedFileId
      : (items[0]?.id ?? null)

  return (
    <>
      <PageHeader
        icon="wireframe"
        title="Dependency graph"
        hint={`Explore upstream impact and downstream links across indexed files in ${project.name}.`}
      >
        <Link className="gg-link" href="/files">
          Back to files
        </Link>
      </PageHeader>
      {items.length === 0 ? (
        <EmptyState icon="wireframe" testId="workspace-graph-empty">
          No indexed asset files are present in this project yet.
        </EmptyState>
      ) : (
        <WorkspaceGraphClient files={items} initialFileId={initialFileId} />
      )}
    </>
  )
}
