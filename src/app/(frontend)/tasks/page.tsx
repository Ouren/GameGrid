import { getPayload } from 'payload'
import React, { Suspense } from 'react'

import { PageHeader } from '@/components/app/PageHeader'
import { NewTask } from '@/components/app/TaskList'
import { TaskBrowser } from '@/components/app/TaskBrowser'
import { loadTaskOptions } from '@/components/app/loadTaskDetail'
import { currentProjectId, fieldDefsFor } from '@/components/app/serverHelpers'
import config from '@/payload.config'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Tasks' }

export default async function TasksPage() {
  const payload = await getPayload({ config: await config })
  const projectId = await currentProjectId(payload)
  const [options, defs] = await Promise.all([loadTaskOptions(payload, projectId), fieldDefsFor(payload, 'tasks')])
  return (
    <>
      <PageHeader icon="tasks" title="Tasks" hint="Plan and track the work in the current project, as a list or a board." />
      <NewTask projectId={projectId} assets={options.assets.map((a) => ({ id: a.id, label: a.name }))} versions={options.versions.map((v) => ({ id: v.id, label: v.name }))} profiles={options.profiles.map((p) => ({ id: p.id, label: p.name }))} milestones={options.milestones.map((m) => ({ id: m.id, label: m.name }))} labels={options.labels.map((l) => ({ id: l.id, label: l.name, color: l.color }))} defs={defs} />
      <Suspense fallback={null}>
        <TaskBrowser key={projectId} projectId={projectId} options={options} />
      </Suspense>
    </>
  )
}
