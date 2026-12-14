'use client'

import { Button } from '@mantine/core'
import React from 'react'

import { MAX_PINNED_WORK, type PinWorkKind, type PinnedWorkItem } from '@/prefs/constants'
import { usePrefs } from '@/prefs/PrefsProvider'

export function PinWorkButton({ kind, id, label, href }: { kind: PinWorkKind; id: number; label: string; href: string }) {
  const { prefs, set } = usePrefs()
  const items = prefs.pinnedWork ?? []
  const pinned = items.some((x) => x.kind === kind && x.id === id)

  const toggle = () => {
    const rest = items.filter((x) => !(x.kind === kind && x.id === id))
    const next: PinnedWorkItem[] = pinned
      ? rest
      : [{ kind, id, label: label.trim().slice(0, 80) || `${kind} #${id}`, href }, ...rest].slice(0, MAX_PINNED_WORK)
    set('pinnedWork', next as never)
  }

  return (
    <Button
      size="compact-sm"
      variant={pinned ? 'filled' : 'default'}
      aria-pressed={pinned}
      onClick={toggle}
      data-testid="pin-work-button"
      title={pinned ? 'Remove from Overview workbench' : 'Pin to Overview workbench'}
    >
      {pinned ? 'Pinned' : 'Pin to workbench'}
    </Button>
  )
}
