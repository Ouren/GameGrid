'use client'

import { AppShell, NavLink, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import React from 'react'

import { ProfileBar, ProfileGate } from './ProfileGate'
import { useUserActivity } from './runtimeActivity'

const NAV = [
  { href: '/', label: 'Overview' },
  { href: '/sources', label: 'Sources' },
  { href: '/files', label: 'Files' },
  { href: '/versions', label: 'Versions' },
  { href: '/settings', label: 'Settings' },
]

export function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '/'
  useUserActivity()
  const active = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href))
  // The hidden poster window gets no shell, profile gate or navigation.
  if (pathname.startsWith('/posters/')) return <>{children}</>
  return (
    <AppShell navbar={{ width: 200, breakpoint: 0 }} padding="md">
      <a href="#main" className="gg-skip">
        Skip to main content
      </a>
      <AppShell.Navbar p="sm" component="nav" aria-label="Main">
        <Title order={3} mb="md">
          GameGrid
        </Title>
        {NAV.map((n) => (
          <NavLink
            key={n.href}
            component={Link}
            href={n.href}
            label={n.label}
            active={active(n.href)}
            aria-current={active(n.href) ? 'page' : undefined}
          />
        ))}
        <ProfileBar />
        <Text size="xs" c="dimmed" mt="auto">
          Single user, runs on this machine.
        </Text>
      </AppShell.Navbar>
      <AppShell.Main id="main" tabIndex={-1}>
        <ProfileGate>{children}</ProfileGate>
      </AppShell.Main>
    </AppShell>
  )
}
