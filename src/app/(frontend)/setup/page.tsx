import './setup.css'

import React from 'react'

import { getRequestProfile, getRequestProject } from '@/components/app/workspaceContext'
import { SetupWizard } from '@/components/setup/SetupWizard'
import { notifyFirstPageRendered } from '@/desktop/bootSignals'
import { getAppPayload } from '@/lib/getAppPayload'
import { listProfiles } from '@/profiles'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'Setup Wizard' }

export default async function SetupPage(props: { searchParams?: Promise<{ rerun?: string; mode?: string }> }) {
  const params = (await props.searchParams) ?? {}
  const rerun = params.rerun === '1'
  const mode =
    params.mode === 'new-project'
      ? 'new-project'
      : params.mode === 'project-setup'
        ? 'project-setup'
        : undefined
  const payload = await getAppPayload()
  const [profileCtx, currentProject, profiles, projectsRes] = await Promise.all([
    getRequestProfile(payload),
    getRequestProject(payload),
    listProfiles(payload),
    payload.find({ collection: 'projects', limit: 200, sort: 'id', depth: 0, select: { name: true, description: true } }),
  ])
  const foldersRes = await payload.find({
    collection: 'folder-sources',
    where: { project: { equals: currentProject.id } },
    limit: 100,
    sort: 'id',
    depth: 0,
    select: { name: true },
  })
  const currentProjectDoc = projectsRes.docs.find((d) => Number(d.id) === Number(currentProject.id))
  notifyFirstPageRendered()

  return (
    <SetupWizard
      rerun={rerun}
      mode={mode}
      os={process.platform}
      appVersion={process.env.NEXT_PUBLIC_GG_VERSION ?? ''}
      initialProfile={{ id: profileCtx.profileId, name: String(profileCtx.profile.name) }}
      profilesCount={profiles.length}
      initialProject={{
        id: currentProject.id,
        name: currentProject.name,
        description: typeof currentProjectDoc?.description === 'string' ? currentProjectDoc.description : '',
      }}
      existingProjectNames={projectsRes.docs.map((d) => String(d.name ?? ''))}
      initialFolders={foldersRes.docs.map((f) => ({ id: f.id, name: String(f.name ?? '') }))}
    />
  )
}
