import { Text } from '@mantine/core'
import React from 'react'

import { PageHeader } from '@/components/app/PageHeader'
import { TasksWorkspace } from '@/components/app/TaskBrowser'
import { loadTaskOptions } from '@/components/app/loadTaskDetail'
import { fieldDefsFor, loadProjectTrackerInfo } from '@/components/app/serverHelpers'
import { getRequestProfile, getRequestProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'My tasks' }

export default async function MyTasksPage() {
  const payload = await getAppPayload()
  const [profileCtx, project] = await Promise.all([
    getRequestProfile(payload).catch(() => null),
    getRequestProject(payload),
  ])
  const me = profileCtx ? Number(profileCtx.profile.id) : null
  const projectId = project.id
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
