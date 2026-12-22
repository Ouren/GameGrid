import React from 'react'

import { EmptyState } from '@/components/app/EmptyState'
import { NoProjectFolders } from '@/components/app/NoProjectFolders'
import { PageHeader } from '@/components/app/PageHeader'
import { ProjectBuildGateCard } from '@/components/app/ProjectBuildGateCard'
import { ReadinessView } from '@/components/app/ReadinessView'
import { TelemetryCard } from '@/components/app/TelemetryCard'
import { getRequestProject, projectHasFolders } from '@/runtime/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { evaluateProjectBuildGate } from '@/model/buildGate'
import { createLevelReadinessContext, evaluateLevelReadiness, listProjectLevels, type LevelReadinessReport } from '@/model/readiness'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Readiness' }

export default async function ReadinessPage({
  searchParams,
}: {
  searchParams: Promise<{ level?: string }>
}) {
  const sp = await searchParams
  const payload = await getAppPayload()
  const project = await getRequestProject(payload)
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
  const sharedReadiness = levels.length > 0 ? await createLevelReadinessContext(payload, project.id) : undefined
  const reportsByLevelId = new Map<number, LevelReadinessReport | null>()
  const buildGate = levels.length > 0
    ? await evaluateProjectBuildGate(payload, project.id, { levels, sharedReadiness, reportsByLevelId })
    : null
  const report = chosen
    ? reportsByLevelId.has(chosen.id)
      ? (reportsByLevelId.get(chosen.id) ?? null)
      : await evaluateLevelReadiness(payload, project.id, chosen.id, sharedReadiness)
    : null

  return (
    <>
      <PageHeader icon="audit" title="Readiness" hint={<>Transitive dependency review status and performance budgets for {project.name}.</>} />
      {levels.length === 0 ? (
        <EmptyState icon="audit" testId="readiness-empty">
          No scenes or levels (.tscn, .umap, .map, GameMaker rooms) are indexed in this project yet.
        </EmptyState>
      ) : (
        <>
          <ProjectBuildGateCard gate={buildGate} projectName={project.name} />
          <ReadinessView levels={levels} report={report} />
        </>
      )}
      <TelemetryCard projectId={Number(project.id)} />
    </>
  )
}
