import { Text } from '@mantine/core'
import React from 'react'

/** The app's name and version, for bug reports. next.config.ts puts in package.json's version at build time. */
export function AppVersion() {
  return (
    <Text size="sm" fw={600} mb="xs" data-testid="app-version">
      GameGrid {process.env.NEXT_PUBLIC_GG_VERSION}
    </Text>
  )
}
