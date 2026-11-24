'use client'

import { useEffect, useRef } from 'react'

/**
 * Tells the background job queue what the user is doing (B9), so it can stay out of the way:
 *  - POST /runtime/activity { modal } while a dialog is open (queue pauses for 'modal'),
 *  - POST /runtime/activity { active: true } on input bursts, at most once a second,
 *  - POST /runtime/focus { fileId, visible } so what is on screen gets thumbnails first.
 * Every call is fire-and-forget. A route that is missing (404/405) switches that channel off.
 */
const off = new Set<string>()

export function post(path: string, body: unknown): void {
  if (off.has(path) || typeof fetch === 'undefined') return
  void fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true })
    .then((r) => {
      if (r.status === 404 || r.status === 405) off.add(path)
    })
    .catch(() => undefined)
}

/** Pauses background work while `open` is true (a dialog is showing). */
export function useModalPause(open: boolean): void {
  useEffect(() => {
    if (!open) return
    post('/runtime/activity', { modal: true })
    return () => post('/runtime/activity', { modal: false })
  }, [open])
}

/** Reports input bursts (keys, pointer, wheel), throttled to once a second. */
export function useUserActivity(): void {
  const last = useRef(0)
  useEffect(() => {
    const note = () => {
      const now = Date.now()
      if (now - last.current < 1000) return
      last.current = now
      post('/runtime/activity', { active: true })
    }
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'input'] as const
    for (const e of events) window.addEventListener(e, note, { passive: true })
    return () => {
      for (const e of events) window.removeEventListener(e, note)
    }
  }, [])
}

/** Reports the open file (detail page) and clears it on leave. */
export function useFocusFile(fileId: number | null): void {
  useEffect(() => {
    if (fileId === null) return
    post('/runtime/focus', { fileId })
    return () => post('/runtime/focus', { fileId: null })
  }, [fileId])
}

/** Reports the ids on screen (file browser), after 250 ms of quiet. */
export function useVisibleFiles(ids: (number | string)[] | null): void {
  const key = ids ? ids.join(',') : null
  useEffect(() => {
    if (key === null) return
    const t = setTimeout(() => post('/runtime/focus', { visible: key ? key.split(',').map(Number) : [] }), 250)
    return () => clearTimeout(t)
  }, [key])
  useEffect(() => () => post('/runtime/focus', { visible: [] }), [])
}

/** Mount once on a page to report the open file. */
export function FocusReporter({ fileId }: { fileId: number }) {
  useFocusFile(fileId)
  return null
}
