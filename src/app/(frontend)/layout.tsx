import '@mantine/core/styles.css'
import '@/prefs/skin-tokens.css'
import './styles.css'

import { ColorSchemeScript, mantineHtmlProps } from '@mantine/core'
import React from 'react'

import { AppFrame } from '@/components/app/AppFrame'
import { ColumnResizer } from '@/components/app/ColumnResizer'
import { MARK_SRC } from '@/components/app/Logo'
import { RuntimeStatusProvider } from '@/components/app/RuntimeStatusProvider'
import { getRequestProfile } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { PrefsProvider } from '@/prefs/PrefsProvider'
import { DEFAULT_PREFS } from '@/prefs/constants'
import { debugState, setDebugLogging } from '@/runtime/logs'

export const metadata = {
  description: 'Local-first production tracker for games.',
  icons: { icon: { url: MARK_SRC, type: 'image/svg+xml' } },
  title: { default: 'GameGrid', template: '%s \u00b7 GameGrid' },
}

// The stored preferences are read on every request, so the first paint already has the right theme.
export const dynamic = 'force-dynamic'

export default async function RootLayout(props: { children: React.ReactNode }) {
  let profileId = 'default'
  let prefs = DEFAULT_PREFS
  try {
    const payload = await getAppPayload()
    const ctx = await getRequestProfile(payload)
    profileId = ctx.profileId
    prefs = ctx.prefs
  } catch {
    // Preferences must never stop the app from starting: fall back to the defaults.
  }
  // The logger has no access to profiles: this is where it learns the current profile's debug switch.
  setDebugLogging(prefs.diagnostics.debugLogging)
  const debug = debugState()
  const theme = prefs.appearance.theme
  const style = prefs.appearance.style ?? 'classic'
  const palette = style === 'tournament' ? (prefs.appearance.tournamentPalette ?? 'gold') : undefined
  const force = theme === 'system' ? undefined : theme

  return (
    <html lang="en" {...mantineHtmlProps} data-gg-theme={style} data-gg-palette={palette} data-mantine-color-scheme={force} data-density={prefs.density} data-motion={prefs.motion === 'reduce' ? 'reduce' : undefined}>
      <head>
        <ColorSchemeScript defaultColorScheme="auto" forceColorScheme={force} />
      </head>
      <body>
        <PrefsProvider initialPrefs={prefs} profileId={profileId}>
          {/* One /runtime/status store for every status row on the page. */}
          <RuntimeStatusProvider>
            <AppFrame debugForced={debug.forced}>{props.children}</AppFrame>
          </RuntimeStatusProvider>
          <ColumnResizer />
        </PrefsProvider>
      </body>
    </html>
  )
}
