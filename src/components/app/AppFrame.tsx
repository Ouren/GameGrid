'use client'

import { Button, Kbd, Text, Title } from '@mantine/core'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import React from 'react'

const CommandPalette = dynamic(() => import('./CommandPalette').then((m) => m.CommandPalette), { ssr: false })

import { ClassicStatusBar } from './ClassicStatusBar'
import { type GameIconName } from './GameIcon'
import { Mark, Wordmark } from './Logo'
import { NavItemLink } from './NavItemLink'
import { ProfileFoot, ProfileGate } from './ProfileGate'
import { ProjectSelector } from './ProjectSelector'
import { useShellPauseGuard, useUserActivity } from './runtimeActivity'
import { SplitPane, useLayoutShortcuts } from './SplitPane'
import { TaskSyncShellIndicator } from './TaskSyncShellIndicator'
import { usePrefs } from '@/prefs/PrefsProvider'

interface NavItem {
  href: string
  label: string
  icon: GameIconName
  hint: string
}

const OVERVIEW: NavItem = { href: '/', label: 'Overview', icon: 'home', hint: 'Your library at a glance' }
/** Settings sits apart, below the project and profile it applies to. */
const SETTINGS: NavItem = { href: '/settings', label: 'Settings', icon: 'settings', hint: 'Appearance, viewport, tasks and more' }

const THEME_CYCLE = ['light', 'dark', 'system'] as const
const THEME_LABELS: Record<(typeof THEME_CYCLE)[number], string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'System',
}

const GROUPS: { id: string; label: string; items: NavItem[] }[] = [
  {
    id: 'library',
    label: 'Library',
    items: [
  { href: '/sources', label: 'Sources', icon: 'source', hint: 'The folders GameGrid indexes' },
  { href: '/files', label: 'Files', icon: 'files', hint: 'Browse and search every indexed file' },
  { href: '/assets', label: 'Assets', icon: 'asset', hint: 'The things your game is made of' },
  { href: '/versions', label: 'Versions', icon: 'version', hint: 'All versions and their review status' },
  { href: '/review', label: 'Review', icon: 'play', hint: 'Review queues with 3D camera poses and draw-over notes' },
    ],
  },
  {
    id: 'plan',
    label: 'Plan',
    items: [
  { href: '/tasks', label: 'Tasks', icon: 'tasks', hint: 'All tasks, as a list or a board' },
  { href: '/tasks/mine', label: 'My tasks', icon: 'person', hint: 'Open, due and blocked tasks assigned to you' },
  { href: '/milestones', label: 'Milestones', icon: 'milestone', hint: 'Goals, due dates and progress' },
    ],
  },
  {
    id: 'check',
    label: 'Check',
    items: [
  { href: '/audits', label: 'Audits', icon: 'audit', hint: 'Check naming, portability, duplicates and file sizes' },
  { href: '/readiness', label: 'Readiness', icon: 'health', hint: 'Level approval progress and transitive performance budgets' },
  { href: '/history', label: 'Recent changes', icon: 'history', hint: 'What changed, newest first' },
    ],
  },
]

export function AppFrame({ children, debugForced = false }: { children: React.ReactNode; debugForced?: boolean }) {
  const pathname = usePathname() ?? '/'
  const { prefs, set, saveError } = usePrefs()
  const debugOn = debugForced || prefs.diagnostics.debugLogging
  const currentTheme = prefs.appearance.theme
  const nextTheme = THEME_CYCLE[(THEME_CYCLE.indexOf(currentTheme) + 1) % THEME_CYCLE.length]!
  const STYLE_CYCLE = ['classic', 'tournament', 'modern'] as const
  const STYLE_LABELS = { classic: 'Classic', tournament: 'Tournament', modern: 'Modern' } as const
  const currentStyle = prefs.appearance.style ?? 'classic'
  const nextStyle = STYLE_CYCLE[(STYLE_CYCLE.indexOf(currentStyle) + 1) % STYLE_CYCLE.length]!
  const [paletteLoaded, setPaletteLoaded] = React.useState(false)
  const [paletteOpen, setPaletteOpen] = React.useState(false)
  const openPalette = React.useCallback(() => {
    setPaletteLoaded(true)
    setPaletteOpen(true)
  }, [])
  React.useEffect(() => {
    if (pathname.startsWith('/posters/') || pathname === '/setup') return
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteLoaded(true)
        setPaletteOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pathname])
  useUserActivity()
  // Not in the hidden poster window: it must not resume work the app window has paused.
  useShellPauseGuard(!pathname.startsWith('/posters/'))
  useLayoutShortcuts()
  // "Tasks" is not also lit on "My tasks", which has its own entry.
  const active = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href) && !(href === '/tasks' && pathname.startsWith('/tasks/mine')))
  // The hidden poster window and Setup Wizard get no shell, profile gate or navigation.
  if (pathname.startsWith('/posters/') || pathname === '/setup') return <>{children}</>

  const link = (n: NavItem) => (
    <NavItemLink key={n.href} href={n.href} label={n.label} hint={n.hint} icon={n.icon} on={active(n.href)} />
  )

  const nav = (
    <nav aria-label="Main" style={{ display: 'flex', flexDirection: 'column', flex: '1 0 auto' }}>
      <Title order={3} mb="xs">
        <Wordmark />
      </Title>
      <div className="gg-proj-slot">
        <ProjectSelector />
      </div>
      <Button
        variant="default"
        size="xs"
        fullWidth
        justify="space-between"
        mb="sm"
        data-testid="palette-trigger"
        onClick={openPalette}
        rightSection={<Kbd size="xs">Ctrl+K</Kbd>}
      >
        Jump to…
      </Button>
      {link(OVERVIEW)}
      {GROUPS.map((g) => (
        <div key={g.id} className="gg-navgroup" role="group" aria-labelledby={'gg-nav-' + g.id}>
          <div className="gg-navlabel" id={'gg-nav-' + g.id}>
            {g.label}
          </div>
          {g.items.map(link)}
        </div>
      ))}
      <div style={{ marginTop: 'auto', paddingTop: 12 }}>
        <TaskSyncShellIndicator />
        <ProfileFoot />
        <Button
          type="button"
          variant="subtle"
          color="gray"
          size="xs"
          fullWidth
          justify="space-between"
          data-testid="shell-theme-toggle"
          aria-label={`Theme: ${THEME_LABELS[currentTheme]}. Switch to ${THEME_LABELS[nextTheme]}.`}
          title={`Switch theme to ${THEME_LABELS[nextTheme]}`}
          rightSection={<span>{THEME_LABELS[currentTheme]}</span>}
          onClick={() => set('appearance', { theme: nextTheme })}
        >
          Theme
        </Button>
        <Button
          type="button"
          variant="subtle"
          color="gray"
          size="xs"
          fullWidth
          justify="space-between"
          data-testid="shell-style-toggle"
          aria-label={`Style: ${STYLE_LABELS[currentStyle]}. Switch to ${STYLE_LABELS[nextStyle]}.`}
          title={`Switch style to ${STYLE_LABELS[nextStyle]}`}
          rightSection={<span>{STYLE_LABELS[currentStyle]}</span>}
          onClick={() => set('appearance', { style: nextStyle })}
        >
          Style
        </Button>
        {saveError ? (
          <Text size="xs" c="orange" role="status" mt={4} px={6} data-testid="prefs-save-error">
            Settings couldn&rsquo;t save — will retry on next change.
          </Text>
        ) : null}
        <div className="gg-navgroup">{link(SETTINGS)}</div>
      </div>
    </nav>
  )

  const chromePx = (debugOn ? 72 : 32) + (currentStyle !== 'modern' ? 24 : 0)

  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
      <a href="#main" className="gg-skip">
        Skip to main content
      </a>
      {debugOn ? (
        <Link prefetch={false} href="/settings#h-diag" className="gg-debug" data-testid="debug-indicator" data-forced={debugForced ? 'true' : undefined}>
          <span aria-hidden="true">{'●'}</span> Debug logging on{debugForced ? ' (forced)' : ''}
        </Link>
      ) : null}
      <div style={{ flex: 1, minHeight: 0 }}>
        <SplitPane region="sidebar" side="left" label="Sidebar" sideChildren={nav} railMark={<Mark />}>
          <main id="main" tabIndex={-1} style={{ padding: 16, paddingBottom: debugOn ? 56 : 16, outline: 'none', '--gg-chrome': `${chromePx}px` } as React.CSSProperties}>
            <ProfileGate>{children}</ProfileGate>
          </main>
        </SplitPane>
      </div>
      <ClassicStatusBar />
      {paletteLoaded ? <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} /> : null}
    </div>
  )
}
