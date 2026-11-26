'use client'

import { Tooltip, type TooltipProps } from '@mantine/core'
import React from 'react'

/**
 * The app's tooltip: shows on hover and on keyboard focus, and describes (never names) its control, so
 * an icon-only control still needs an aria-label. The child must be one element that takes a ref.
 * Use it from client components only. A disabled control gets no events: wrap it in a <span>.
 */
export function Tip({ label, position = 'top', children, ...rest }: { label: React.ReactNode; position?: TooltipProps['position']; children: React.ReactElement } & Pick<TooltipProps, 'disabled'>) {
  return (
    <Tooltip label={label} position={position} withArrow multiline maw={260} openDelay={350} events={{ hover: true, focus: true, touch: false }} {...rest}>
      {children}
    </Tooltip>
  )
}
