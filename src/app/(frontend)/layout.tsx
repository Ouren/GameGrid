import '@mantine/core/styles.css'
import './styles.css'

import { ColorSchemeScript, MantineProvider, mantineHtmlProps } from '@mantine/core'
import React from 'react'

import { AppFrame } from '@/components/app/AppFrame'

export const metadata = {
  description: 'Local-first production tracker for games.',
  title: 'GameGrid',
}

export default function RootLayout(props: { children: React.ReactNode }) {
  return (
    <html lang="en" {...mantineHtmlProps}>
      <head>
        <ColorSchemeScript defaultColorScheme="auto" />
      </head>
      <body>
        <MantineProvider defaultColorScheme="auto">
          <AppFrame>{props.children}</AppFrame>
        </MantineProvider>
      </body>
    </html>
  )
}
