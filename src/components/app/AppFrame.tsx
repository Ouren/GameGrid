'use client'

import { NavLink, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import React from 'react'

import { ProfileBar, ProfileGate } from './ProfileGate'
import { ProjectSelector } from './ProjectSelector'
import { useShellPauseGuard, useUserActivity } from './runtimeActivity'
import { SplitPane, useLayoutShortcuts } from './SplitPane'
import { usePrefs } from '@/prefs/PrefsProvider'

const NAV = [
  { href: '/', label: 'Overview' },
  { href: '/sources', label: 'Sources' },
  { href: '/files', label: 'Files' },
  { href: '/assets', label: 'Assets' },
  { href: '/versions', label: 'Versions' },
  { href: '/tasks', label: 'Tasks' },
  { href: '/tasks/mine', label: 'My tasks' },
  { href: '/milestones', label: 'Milestones' },
  { href: '/audits', label: 'Audits' },
  { href: '/history', label: 'Recent changes' },
  { href: '/settings', label: 'Settings' },
]

export function AppFrame({ children, debugForced = false }: { children: React.ReactNode; debugForced?: boolean }) {
  const pathname = usePathname() ?? '/'
  const { prefs } = usePrefs()
  const debugOn = debugForced || prefs.diagnostics.debugLogging
  useUserActivity()
  // Not in the hidden poster window: it must not resume work the app window has paused.
  useShellPauseGuard(!pathname.startsWith('/posters/'))
  useLayoutShortcuts()
  // "Tasks" is not also lit on "My tasks", which has its own entry.
  const active = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href) && !(href === '/tasks' && pathname.startsWith('/tasks/mine')))
  // The hidden poster window gets no shell, profile gate or navigation.
  if (pathname.startsWith('/posters/')) return <>{children}</>

  const nav = (
    <nav aria-label="Main" style={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}>
      <Title order={3} mb="md">
        GameGrid
      </Title>
      {NAV.map((n) => (
        <NavLink key={n.href} component={Link} href={n.href} label={n.label} active={active(n.href)} aria-current={active(n.href) ? 'page' : undefined} />
      ))}
      <ProjectSelector />
      <ProfileBar />
      <Text size="xs" c="dimmed" mt="auto">
        Single user, runs on this machine.
      </Text>
    </nav>
  )

  return (
    <div style={{ height: '100vh' }}>
      <a href="#main" className="gg-skip">
        Skip to main content
      </a>
      {debugOn ? (
        <Link href="/settings#h-diag" className="gg-debug" data-testid="debug-indicator" data-forced={debugForced ? 'true' : undefined}>
          <span aria-hidden="true">{'●'}</span> Debug logging on{debugForced ? ' (forced)' : ''}
        </Link>
      ) : null}
      <SplitPane region="sidebar" side="left" label="Sidebar" sideChildren={nav}>
        <main id="main" tabIndex={-1} style={{ padding: 16, paddingBottom: debugOn ? 56 : 16, outline: 'none' }}>
          <ProfileGate>{children}</ProfileGate>
        </main>
      </SplitPane>
    </div>
  )
}
