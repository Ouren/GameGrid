'use client'

import React from 'react'

export function WelcomeStep({ rerun }: { rerun: boolean }) {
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
      <p style={{ margin: 0, color: 'var(--gg-wiz-muted)' }}>
        Click Next to continue, or click Skip setup to open GameGrid right away.
      </p>
    </div>
  )
}
