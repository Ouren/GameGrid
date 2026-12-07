import React from 'react'

import { PageHeader } from '@/components/app/PageHeader'
import { TasksWorkspace } from '@/components/app/TaskBrowser'
import { loadTaskOptions } from '@/components/app/loadTaskDetail'
import { fieldDefsFor, loadProjectTrackerInfo } from '@/components/app/serverHelpers'
import { getRequestProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Tasks' }

export default async function TasksPage() {
  const payload = await getAppPayload()
  const project = await getRequestProject(payload)
  const projectId = project.id
  const [options, defs, tracker] = await Promise.all([loadTaskOptions(payload, projectId), fieldDefsFor(payload, 'tasks'), loadProjectTrackerInfo(payload, projectId)])
  return (
    <>
      <PageHeader icon="tasks" title="Tasks" hint="Plan and track the work in the current project, as a list or a board." />
      <TasksWorkspace projectId={projectId} options={options} defs={defs} tracker={tracker} />
    </>
  )
}
