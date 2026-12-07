'use client'

import { Drawer } from '@mantine/core'
import React from 'react'

import type { LayoutRegion } from '@/prefs/constants'

interface SplitPaneDrawerProps {
  opened: boolean
  onClose: () => void
  onExited?: () => void
  side: 'left' | 'right'
  label: string
  reduce: boolean
  region: LayoutRegion
  slot: (el: HTMLDivElement | null) => void
}

export function SplitPaneDrawer({ opened, onClose, onExited, side, label, reduce, region, slot }: SplitPaneDrawerProps) {
  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position={side}
      size="min(86vw, 380px)"
      title={label}
      trapFocus
      returnFocus
      closeOnEscape
      // Mantine's scroll lock follows the React tree, not the DOM: with the side content portalled in, it would
      // cancel every wheel turn and swipe over it. The app shell is a fixed-height layout, so no lock is needed.
      lockScroll={false}
      transitionProps={{ duration: reduce ? 0 : 200, onExited }}
      overlayProps={{ backgroundOpacity: 0.35 }}
      data-testid={`drawer-${region}`}
      closeButtonProps={{ 'aria-label': `Close ${label}` }}
    >
      <div ref={slot} />
    </Drawer>
  )
}
