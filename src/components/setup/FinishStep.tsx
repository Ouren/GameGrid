'use client'

import React from 'react'

import type { Prefs } from '@/prefs/schema'

type ThemeChoice = Prefs['appearance']['theme']
type StyleChoice = Prefs['appearance']['style']
type DensityChoice = Prefs['density']

export interface WizardSummary {
  profileName: string
  theme: ThemeChoice
  style?: StyleChoice
  density: DensityChoice
  projectName: string
  projectDescription: string
  folders: { id: number | string; name: string }[]
  githubEnabled: boolean
  githubSignedIn: boolean
  githubLogin?: string
  githubRepos: string[]
}

const THEME_LABELS: Record<ThemeChoice, string> = {
  system: 'Match system',
  light: 'Light',
  dark: 'Dark',
}

const STYLE_LABELS: Record<StyleChoice, string> = {
  classic: 'Classic',
  tournament: 'Tournament',
  modern: 'Modern',
}

const DENSITY_LABELS: Record<DensityChoice, string> = {
  compact: 'Compact',
  comfortable: 'Comfortable',
  spacious: 'Spacious',
}

export function FinishStep({ summary, error }: { summary: WizardSummary; error: string | null }) {
  const folderText =
    summary.folders.length === 0
      ? 'None added yet (add folders anytime from Sources)'
      : summary.folders.map((f) => f.name).join(', ')

  const githubText = !summary.githubEnabled
    ? 'Not selected'
    : !summary.githubSignedIn
      ? 'Selected, not signed in yet (finish anytime in Settings)'
      : summary.githubRepos.length > 0
        ? `Signed in as ${summary.githubLogin ?? 'GitHub'} — ${summary.githubRepos.join(', ')}`
        : `Signed in as ${summary.githubLogin ?? 'GitHub'} — no repositories linked yet`

  return (
    <div data-testid="setup-step-finish" style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13, lineHeight: 1.5 }}>
      <p style={{ margin: 0 }}>Your workspace is ready. Review your choices below, or click Back to make changes.</p>

      <div className="gg-wiz-sunken" data-testid="setup-summary">
        <table className="gg-wiz-summary">
          <tbody>
            <tr>
              <th scope="row">Profile</th>
              <td>
                <strong>{summary.profileName}</strong> ({THEME_LABELS[summary.theme]}, {STYLE_LABELS[summary.style ?? 'classic']}, {DENSITY_LABELS[summary.density]})
              </td>
            </tr>
            <tr>
              <th scope="row">Project</th>
              <td>
                <strong>{summary.projectName}</strong>
                {summary.projectDescription ? ` — ${summary.projectDescription}` : ''}
              </td>
            </tr>
            <tr>
              <th scope="row">Folders</th>
              <td>{folderText}</td>
            </tr>
            <tr>
              <th scope="row">GitHub</th>
              <td>{githubText}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {error ? (
        <p role="alert" style={{ margin: 0, color: 'var(--mantine-color-error)' }}>
          {error}
        </p>
      ) : null}

      <p style={{ margin: 0, color: 'var(--gg-wiz-muted)' }}>
        Click Finish to close this wizard and open Overview.
      </p>
    </div>
  )
}
