'use client'

import Link from 'next/link'
import React from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'

import { useOptionalRuntimeStatus, type SourceStatus } from './RuntimeStatusProvider'

const THEME_CYCLE = ['light', 'dark', 'system'] as const
const THEME_LABELS: Record<(typeof THEME_CYCLE)[number], string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'System',
}

function summarizeSources(sources: readonly SourceStatus[], reached: boolean): string {
  if (!reached) return 'Backend reconnecting…'
  if (sources.length === 0) return 'Ready'
  let error = 0
  let scanning = 0
  let analyzing = 0
  let waiting = 0
  let offline = 0
  let watching = 0
  let filesSeen = 0
  for (const s of sources) {
    if (s.state === 'error') error++
    if (s.phase === 'scanning') scanning++
    if (s.phase === 'analyzing') analyzing++
    if (s.pendingAnalysis > 0) waiting += s.pendingAnalysis
    if (s.state === 'offline') offline++
    if (s.state === 'watching') watching++
    if (typeof s.filesSeen === 'number') filesSeen += s.filesSeen
  }
  if (error > 0) return `Error (${error} ${error === 1 ? 'source' : 'sources'})`
  if (scanning > 0) return `Scanning (${scanning}) · ${filesSeen} ${filesSeen === 1 ? 'file' : 'files'}`
  if (waiting > 0 || analyzing > 0) return `Analysing ${waiting > 0 ? waiting : analyzing}…`
  if (offline > 0 && watching === 0) return `Offline (${offline})`
  if (watching > 0) return `Watching · ${filesSeen} ${filesSeen === 1 ? 'file' : 'files'}`
  return `${sources.length} ${sources.length === 1 ? 'source' : 'sources'} · ${filesSeen} ${filesSeen === 1 ? 'file' : 'files'}`
}

/**
 * 24px recessed 2000s workstation status bar along the bottom of the app shell when Classic style
 * is active. Shows genuine live watcher status, color scheme switcher, and quick tools access.
 */
export function ClassicStatusBar() {
  const { prefs, set } = usePrefs()
  const statusStore = useOptionalRuntimeStatus()
  const style = prefs.appearance.style ?? 'classic'
  if (style === 'modern') return null
  const palette = prefs.appearance.tournamentPalette ?? 'gold'
  const styleLabel =
    style === 'tournament' ? `Tournament (${palette === 'ice' ? 'Ice' : 'Gold'})` : 'Classic'

  const currentTheme = prefs.appearance.theme
  const nextTheme = THEME_CYCLE[(THEME_CYCLE.indexOf(currentTheme) + 1) % THEME_CYCLE.length]!
  const watcherText = statusStore ? summarizeSources(statusStore.sources, statusStore.reached) : 'Ready'
  const pinnedCount = (prefs.pinnedWork ?? []).length

  return (
    <footer className="gg-classic-statusbar" data-testid="classic-statusbar" aria-label="Workspace status">
      <div className="gg-classic-status-pane gg-classic-status-grow" data-testid="classic-status-watcher">
        <span className="gg-classic-status-text">{watcherText}</span>
      </div>
      <div className="gg-classic-status-pane">
        <button
          type="button"
          className="gg-classic-status-btn"
          onClick={() => set('appearance', { theme: nextTheme })}
          title={`Switch theme to ${THEME_LABELS[nextTheme]}`}
          aria-label={`${styleLabel} style, ${THEME_LABELS[currentTheme]} theme. Click to switch to ${THEME_LABELS[nextTheme]}.`}
        >
          {styleLabel} · {THEME_LABELS[currentTheme]}
        </button>
      </div>
      <div className="gg-classic-status-pane gg-classic-status-links">
        {pinnedCount > 0 ? (
          <>
            <Link prefetch={false} href="/" className="gg-classic-status-link" data-testid="classic-status-pinned">
              {pinnedCount} pinned
            </Link>
            <span aria-hidden="true">·</span>
          </>
        ) : null}
        <Link prefetch={false} href="/settings#h-tools" className="gg-classic-status-link">
          My tools
        </Link>
        <span aria-hidden="true">·</span>
        <span>Ctrl+K</span>
      </div>
    </footer>
  )
}
