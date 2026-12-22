'use client'

import { NavLink } from '@mantine/core'
import Link from 'next/link'
import React, { useSyncExternalStore } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'

import { GameIcon, type GameIconName } from './GameIcon'
import { backHref, recallList, subscribeListMemory } from './listMemory'

/** The lists that remember their last query in this window: the sidebar's link to them opens them as they were left. */
const REMEMBERING = ['/files', '/tasks', '/versions']

/** One entry of the sidebar. */
export function NavItemLink({ href, label, hint, icon, on }: { href: string; label: string; hint: string; icon: GameIconName; on: boolean }) {
  const { prefs } = usePrefs()
  const scope = prefs.currentProject ?? 0
  const to = useSyncExternalStore(
    subscribeListMemory,
    () => (REMEMBERING.includes(href) ? backHref(href, recallList(href, scope)) : href),
    () => href,
  )
  return <NavLink className="gg-navlink" component={Link} prefetch={false} href={to} label={label} title={hint} leftSection={<GameIcon name={icon} size={18} />} active={on} aria-current={on ? 'page' : undefined} />
}
