import '@mantine/core/styles.css'
import './styles.css'

import { ColorSchemeScript, mantineHtmlProps } from '@mantine/core'
import { cookies } from 'next/headers'
import { getPayload } from 'payload'
import React from 'react'

import { AppFrame } from '@/components/app/AppFrame'
import { ColumnResizer } from '@/components/app/ColumnResizer'
import { MARK_SRC } from '@/components/app/Logo'
import config from '@/payload.config'
import { PrefsProvider } from '@/prefs/PrefsProvider'
import { parsePrefs } from '@/prefs/schema'
import { PROFILE_COOKIE, getCurrentProfile } from '@/profiles'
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
  let raw: unknown = {}
  try {
    const jar = await cookies()
    const wanted = jar.get(PROFILE_COOKIE)?.value
    const payload = await getPayload({ config: await config })
    const profile = await getCurrentProfile({ headers: new Headers(wanted ? { cookie: `${PROFILE_COOKIE}=${encodeURIComponent(wanted)}` } : {}) }, payload)
    profileId = String(profile.id)
    raw = profile.preferences
  } catch {
    // Preferences must never stop the app from starting: fall back to the defaults.
  }
  const prefs = parsePrefs(raw)
  // The logger has no access to profiles: this is where it learns the current profile's debug switch.
  setDebugLogging(prefs.diagnostics.debugLogging)
  const debug = debugState()
  const theme = prefs.appearance.theme
  const force = theme === 'system' ? undefined : theme

  return (
    <html lang="en" {...mantineHtmlProps} data-mantine-color-scheme={force} data-density={prefs.density} data-motion={prefs.motion === 'reduce' ? 'reduce' : undefined}>
      <head>
        <ColorSchemeScript defaultColorScheme="auto" forceColorScheme={force} />
      </head>
      <body>
        <PrefsProvider initialPrefs={prefs} profileId={profileId}>
          <AppFrame debugForced={debug.forced}>{props.children}</AppFrame>
          <ColumnResizer />
        </PrefsProvider>
      </body>
    </html>
  )
}
