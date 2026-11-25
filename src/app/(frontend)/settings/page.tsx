import { Title } from '@mantine/core'
import React from 'react'

import { SettingsForm } from '@/components/app/SettingsForm'

export const metadata = { title: 'Settings' }

export default function SettingsPage() {
  return (
    <>
      <Title order={1} mb="md">
        Settings
      </Title>
      <SettingsForm />
    </>
  )
}
