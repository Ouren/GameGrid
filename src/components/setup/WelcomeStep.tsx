'use client'

import React from 'react'

import { LoadDemoButton } from '@/components/app/LoadDemoButton'

export function WelcomeStep({
  rerun,
  onBeforeLoadDemo,
  onDemoLoaded,
  onDemoBusyChange,
  busy = false,
}: {
  rerun: boolean
  onBeforeLoadDemo?: () => Promise<boolean>
  onDemoLoaded?: () => Promise<void>
  onDemoBusyChange?: (busy: boolean) => void
  busy?: boolean
}) {
  return (
    <div data-testid="setup-step-welcome" style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13, lineHeight: 1.5 }}>
      <p style={{ margin: 0 }}>
        {rerun
          ? 'This wizard walks through your profile, project settings, local folders, and optional services.'
          : 'This wizard helps you set up your workspace on this computer before you open GameGrid.'}
      </p>
      <p style={{ margin: 0 }}>
        GameGrid stores everything locally and keeps your folders read-only — it indexes files and checks health rules without modifying or moving anything on disk.
      </p>
      <div className="gg-wiz-sunken">
        <strong>Here is what you can configure:</strong>
        <ol style={{ margin: '6px 0 2px', paddingLeft: 20 }}>
          <li>Your local profile name, theme, and layout density</li>
          <li>Your first project and an optional game folder</li>
          <li>Optional external services, starting with GitHub</li>
        </ol>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <LoadDemoButton
          unstyled
          className="gg-wiz-btn"
          disabled={busy}
          beforeLoad={onBeforeLoadDemo}
          onLoaded={onDemoLoaded ? () => onDemoLoaded() : undefined}
          onBusyChange={onDemoBusyChange}
          testId="setup-load-demo"
        />
        <span style={{ color: 'var(--gg-wiz-muted)' }}>
          Loads the Starforge Arena sample project with textures, a 3D model, audio, and review items.
        </span>
      </div>
      <p style={{ margin: 0, color: 'var(--gg-wiz-muted)' }}>
        Click Next to continue, or click Skip setup to open GameGrid right away.
      </p>
    </div>
  )
}
