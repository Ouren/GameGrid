import React, { Suspense } from 'react'

import { DEFAULT_LIMITS, SIZE_KINDS, limitsFor } from '@/audits/largeFiles'
import { AuditsView } from '@/components/app/AuditsView'
import { NoProjectFolders } from '@/components/app/NoProjectFolders'
import { PageHeader } from '@/components/app/PageHeader'
import { ProjectFootprintCard } from '@/components/app/ProjectFootprintCard'
import { getRequestProject, projectHasFolders } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { loadProjectFootprint } from '@/model/projectFootprint'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Audits' }

export default async function AuditsPage() {
  const payload = await getAppPayload()
  const project = await getRequestProject(payload)
  const doc = await payload.findByID({ collection: 'projects', id: project.id, depth: 0, disableErrors: true })
  const settings = (doc?.settings && typeof doc.settings === 'object' && !Array.isArray(doc.settings) ? doc.settings : {}) as Record<string, unknown>
  const inUse = limitsFor(settings, {})
  const sizeLimits = SIZE_KINDS.map((kind) => ({ kind, fallback: DEFAULT_LIMITS[kind], saved: inUse[kind] === DEFAULT_LIMITS[kind] ? null : inUse[kind] }))
  const hasFolders = await projectHasFolders(payload, project.id)
  const footprint = hasFolders ? await loadProjectFootprint(payload, project.id).catch(() => null) : null
  return (
    <>
      <PageHeader icon="audit" title="Audits" hint={<>Checks for the project {project.name}.</>} />
      {footprint ? <ProjectFootprintCard footprint={footprint} /> : null}
      {hasFolders ? (
        <Suspense>
          <AuditsView key={project.id} projectId={project.id} sizeLimits={sizeLimits} />
        </Suspense>
      ) : (
        <NoProjectFolders />
      )}
    </>
  )
}
