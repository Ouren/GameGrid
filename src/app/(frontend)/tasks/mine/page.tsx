import { Text } from '@mantine/core'
import { getPayload } from 'payload'
import React, { Suspense } from 'react'

import { PageHeader } from '@/components/app/PageHeader'
import { TaskBrowser } from '@/components/app/TaskBrowser'
import { NewTask } from '@/components/app/TaskList'
import { loadTaskOptions } from '@/components/app/loadTaskDetail'
import { currentProfileId, currentProjectId, fieldDefsFor } from '@/components/app/serverHelpers'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'My tasks' }

export default async function MyTasksPage() {
  const payload = await getPayload({ config: await config })
  const me = await currentProfileId(payload)
  const projectId = await currentProjectId(payload)
  const [options, defs] = await Promise.all([loadTaskOptions(payload, projectId), fieldDefsFor(payload, 'tasks')])
  return (
    <>
      <PageHeader icon="person" title="My tasks" hint="Tasks assigned to you, in every project." />
      {me === null ? (
        <Text size="sm" role="alert">
          Could not tell which profile you are.
        </Text>
      ) : (
        <>
          <NewTask
            projectId={projectId}
            assets={options.assets.map((a) => ({ id: a.id, label: a.name }))}
            versions={options.versions.map((v) => ({ id: v.id, label: v.name }))}
            profiles={options.profiles.map((p) => ({ id: p.id, label: p.name }))}
            milestones={options.milestones.map((m) => ({ id: m.id, label: m.name }))}
            labels={options.labels.map((l) => ({ id: l.id, label: l.name, color: l.color }))}
            defs={defs}
            defaultAssignees={[me]}
          />
          <Suspense fallback={null}>
            <TaskBrowser mine projectId={projectId} options={options} />
          </Suspense>
        </>
      )}
    </>
  )
}
