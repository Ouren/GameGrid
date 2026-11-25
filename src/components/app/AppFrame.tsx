'use client'

import { NavLink, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import React from 'react'

import { ProfileBar, ProfileGate } from './ProfileGate'
import { ProjectSelector } from './ProjectSelector'
import { useShellPauseGuard, useUserActivity } from './runtimeActivity'
import { SplitPane, useLayoutShortcuts } from './SplitPane'

const NAV = [
  { href: '/', label: 'Overview' },
  { href: '/sources', label: 'Sources' },
  { href: '/files', label: 'Files' },
  { href: '/assets', label: 'Assets' },
  { href: '/versions', label: 'Versions' },
  { href: '/tasks', label: 'Tasks' },
  { href: '/settings', label: 'Settings' },
]

export function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '/'
  useUserActivity()
  // Not in the hidden poster window: it must not resume work the app window has paused.
  useShellPauseGuard(!pathname.startsWith('/posters/'))
  useLayoutShortcuts()
  const active = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href))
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
      <SplitPane region="sidebar" side="left" label="Sidebar" sideChildren={nav}>
        <main id="main" tabIndex={-1} style={{ padding: 16, outline: 'none' }}>
          <ProfileGate>{children}</ProfileGate>
        </main>
      </SplitPane>
    </div>
  )
}
