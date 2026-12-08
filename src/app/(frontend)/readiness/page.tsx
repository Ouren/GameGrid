import React from 'react'

import { EmptyState } from '@/components/app/EmptyState'
import { NoProjectFolders } from '@/components/app/NoProjectFolders'
import { PageHeader } from '@/components/app/PageHeader'
import { ReadinessView } from '@/components/app/ReadinessView'
import { currentProject, projectHasFolders } from '@/components/app/serverHelpers'
import { getAppPayload } from '@/lib/getAppPayload'
import { evaluateLevelReadiness, listProjectLevels } from '@/model/readiness'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Readiness' }

export default async function ReadinessPage({
  searchParams,
}: {
  searchParams: Promise<{ level?: string }>
}) {
  const sp = await searchParams
  const project = await currentProject()
  const payload = await getAppPayload()
  const hasFolders = await projectHasFolders(payload, project.id)
  if (!hasFolders) {
    return (
      <>
        <PageHeader icon="audit" title="Readiness" hint={<>Level approval progress and transitive budgets for {project.name}.</>} />
        <NoProjectFolders />
      </>
    )
  }

  const levels = await listProjectLevels(payload, project.id)
  const chosenId = sp.level ? Number(sp.level) : undefined
  const chosen = (chosenId && levels.find((l) => l.id === chosenId)) || levels[0] || null
  const report = chosen ? await evaluateLevelReadiness(payload, project.id, chosen.id) : null

  return (
    <>
      <PageHeader icon="audit" title="Readiness" hint={<>Transitive dependency review status and performance budgets for {project.name}.</>} />
      {levels.length === 0 ? (
        <EmptyState icon="audit" testId="readiness-empty">
          No scenes or levels (.tscn, .umap, .map, GameMaker rooms) are indexed in this project yet.
        </EmptyState>
      ) : (
        <ReadinessView levels={levels} report={report} />
      )}
    </>
  )
}
