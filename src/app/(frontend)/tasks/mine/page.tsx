import { Text } from '@mantine/core'
import { getPayload } from 'payload'
import React from 'react'

import { PageHeader } from '@/components/app/PageHeader'
import { TasksWorkspace } from '@/components/app/TaskBrowser'
import { loadTaskOptions } from '@/components/app/loadTaskDetail'
import { currentProfileId, currentProjectId, fieldDefsFor, loadProjectTrackerInfo } from '@/components/app/serverHelpers'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'My tasks' }

export default async function MyTasksPage() {
  const payload = await getPayload({ config: await config })
  const me = await currentProfileId(payload)
  const projectId = await currentProjectId(payload)
  const [options, defs, tracker] = await Promise.all([loadTaskOptions(payload, projectId), fieldDefsFor(payload, 'tasks'), loadProjectTrackerInfo(payload, projectId)])
  return (
    <>
      <PageHeader icon="person" title="My tasks" hint="Tasks assigned to you, in every project." />
      {me === null ? (
        <Text size="sm" role="alert">
          Could not tell which profile you are.
        </Text>
      ) : (
        <TasksWorkspace mine projectId={projectId} options={options} defs={defs} defaultAssignees={[me]} tracker={tracker} />
      )}
    </>
  )
}
