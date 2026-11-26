'use client'

/**
 * Focus goes back to the button that opened an inline confirm or form once it closes (UX review of
 * T2 S3, item 4). The opener is usually unmounted while the confirm shows, so the focus waits for the
 * effect after it is drawn again.
 */
import type React from 'react'
import { useEffect, useRef } from 'react'

export function useReturnFocus<T extends HTMLElement = HTMLButtonElement>(open: boolean) {
  const ref = useRef<T>(null)
  const was = useRef(open)
  useEffect(() => {
    if (was.current && !open) ref.current?.focus()
    was.current = open
  }, [open])
  return ref
}

/** Escape cancels an inline confirm. */
export const escapeCancels = (cancel: () => void) => (e: React.KeyboardEvent) => {
  if (e.key === 'Escape') {
    e.stopPropagation()
    cancel()
  }
}
