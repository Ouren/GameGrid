import { Title } from '@mantine/core'
import React from 'react'

import { SettingsForm } from '@/components/app/SettingsForm'
import { debugState } from '@/runtime/logs'

// The environment is read per request, not at build time.
export const dynamic = 'force-dynamic'

export const metadata = { title: 'Settings' }

export default function SettingsPage() {
  return (
    <>
      <Title order={1} mb="md">
        Settings
      </Title>
      <SettingsForm debugForced={debugState().forced} />
    </>
  )
}
