import { Text, Title } from '@mantine/core'
import { getPayload } from 'payload'
import React, { Suspense } from 'react'

import { DEFAULT_LIMITS, SIZE_KINDS, limitsFor } from '@/audits/largeFiles'
import { AuditsView } from '@/components/app/AuditsView'
import { NoProjectFolders } from '@/components/app/NoProjectFolders'
import { currentProject, projectHasFolders } from '@/components/app/serverHelpers'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Audits' }

export default async function AuditsPage() {
  const project = await currentProject()
  const payload = await getPayload({ config: await config })
  const doc = await payload.findByID({ collection: 'projects', id: project.id, depth: 0, disableErrors: true })
  const settings = (doc?.settings && typeof doc.settings === 'object' && !Array.isArray(doc.settings) ? doc.settings : {}) as Record<string, unknown>
  const inUse = limitsFor(settings, {})
  const sizeLimits = SIZE_KINDS.map((kind) => ({ kind, fallback: DEFAULT_LIMITS[kind], saved: inUse[kind] === DEFAULT_LIMITS[kind] ? null : inUse[kind] }))
  const hasFolders = await projectHasFolders(payload, project.id)
  return (
    <>
      <Title order={1} mb={4}>
        Audits
      </Title>
      <Text mb="md" c="dimmed">
        Checks for the project {project.name}.
      </Text>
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
