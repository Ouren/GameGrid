import { getPayload } from 'payload'
import React from 'react'

import { PageHeader } from '@/components/app/PageHeader'
import { currentProject, projectHasFolders } from '@/components/app/serverHelpers'
import { SettingsForm } from '@/components/app/SettingsForm'
import config from '@/payload.config'
import { debugState } from '@/runtime/logs'

// The environment is read per request, not at build time.
export const dynamic = 'force-dynamic'

export const metadata = { title: 'Settings' }

export default async function SettingsPage() {
  const current = await currentProject()
  const payload = await getPayload({ config: await config })
  const project = { ...current, hasFolders: await projectHasFolders(payload, current.id) }
  return (
    <>
      <PageHeader icon="settings" title="Settings" hint="Your preferences, the current project's rules, custom fields, GitHub and diagnostics." />
      <SettingsForm debugForced={debugState().forced} project={project} />
    </>
  )
}
