import React from 'react'

import { AssetMatrix, AssetsViewToggle, type MatrixAssetRow, type MatrixTaskCell, type MatrixVersionCell } from '@/components/app/AssetMatrix'
import { AssetsTable, type AssetCatalogRow } from '@/components/app/AssetsTable'
import { AutoGroupButton } from '@/components/app/AutoGroupModal'
import { EmptyState } from '@/components/app/EmptyState'
import { firstFileId } from '@/components/app/FileThumb'
import { PageHeader } from '@/components/app/PageHeader'
import { getRequestProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { getProjectPipeline } from '@/model/pipeline'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Assets' }

const idOf = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number }).id : v)

export default async function AssetsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; type?: string }>
}) {
  const sp = await searchParams
  const view = sp.view === 'matrix' ? 'matrix' : 'list'
  const payload = await getAppPayload()
  const project = await getRequestProject(payload)

  const res = await payload.find({
    collection: 'assets',
    where: { project: { equals: project.id } },
    sort: 'name',
    limit: 500,
    depth: 0,
  })

  let matrixProps: {
    pipeline: Awaited<ReturnType<typeof getProjectPipeline>>
    assets: MatrixAssetRow[]
    tasks: MatrixTaskCell[]
    versions: MatrixVersionCell[]
  } | null = null

  if (view === 'matrix' && res.docs.length > 0) {
    const assetIds = res.docs.map((a) => Number(a.id))
    const [pipeline, taskDocs, versionDocs] = await Promise.all([
      getProjectPipeline(payload, project.id),
      payload.find({
        collection: 'tasks',
        where: { and: [{ project: { equals: project.id } }, { step: { exists: true } }] },
        select: { ref: true, title: true, asset: true, step: true, status: true, blockedBy: true },
        limit: 1000,
        pagination: false,
        depth: 0,
      }),
      payload.find({
        collection: 'versions',
        where: { and: [{ asset: { in: assetIds } }, { step: { exists: true } }] },
        select: { asset: true, step: true, number: true, reviewStatus: true },
        sort: '-number',
        limit: 1000,
        pagination: false,
        depth: 0,
      }),
    ])

    const tasks: MatrixTaskCell[] = []
    for (const t of taskDocs.docs) {
      const step = (t as { step?: unknown }).step
      const aid = t.asset != null ? idOf(t.asset) : 0
      if (typeof step !== 'string' || !step || !aid) continue
      const blockedByRaw = (t as { blockedBy?: unknown }).blockedBy
      tasks.push({
        id: Number(t.id),
        ref: typeof t.ref === 'number' ? t.ref : null,
        title: String(t.title),
        assetId: aid,
        step,
        status: String(t.status ?? 'todo'),
        blockedBy: Array.isArray(blockedByRaw)
          ? blockedByRaw.map((b) => idOf(b)).filter((n) => Number.isSafeInteger(n) && n > 0)
          : [],
      })
    }

    const versions: MatrixVersionCell[] = []
    for (const v of versionDocs.docs) {
      const step = (v as { step?: unknown }).step
      const aid = v.asset != null ? idOf(v.asset) : 0
      if (typeof step !== 'string' || !step || !aid) continue
      versions.push({
        id: Number(v.id),
        assetId: aid,
        step,
        number: Number(v.number ?? 1),
        reviewStatus: String(v.reviewStatus ?? 'pending'),
      })
    }

    matrixProps = {
      pipeline,
      assets: res.docs.map((a) => ({
        id: Number(a.id),
        name: String(a.name),
        assetType: String(a.assetType ?? 'other'),
        status: String(a.status ?? 'todo'),
      })),
      tasks,
      versions,
    }
  }

  const catalogRows: AssetCatalogRow[] = res.docs.map((a) => ({
    id: Number(a.id),
    name: String(a.name ?? ''),
    assetType: String(a.assetType ?? 'other'),
    status: String(a.status ?? 'todo'),
    fileCount: (a.files ?? []).length,
    thumbFileId: firstFileId(a.files),
  }))

  return (
    <>
      <PageHeader icon="asset" title="Assets" hint="The assets of the current project. An asset collects files into numbered versions that can be reviewed.">
        <AutoGroupButton />
      </PageHeader>
      <AssetsViewToggle view={view} />

      {res.docs.length === 0 ? (
        <EmptyState icon="asset" action={<AutoGroupButton testId="auto-group-empty-open" />}>
          No assets yet. Select files in Files and choose &ldquo;Create asset&hellip;&rdquo;, or auto-group matching files.
        </EmptyState>
      ) : view === 'matrix' && matrixProps ? (
        <AssetMatrix
          assets={matrixProps.assets}
          pipeline={matrixProps.pipeline}
          tasks={matrixProps.tasks}
          versions={matrixProps.versions}
          initialTypeFilter={sp.type ?? ''}
        />
      ) : (
        <AssetsTable rows={catalogRows} initialTypeFilter={sp.type ?? ''} />
      )}
    </>
  )
}
