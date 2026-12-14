'use client'

import { Button, Text, Tooltip } from '@mantine/core'
import { useMediaQuery, useReducedMotion } from '@mantine/hooks'
import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Group as PanelGroup, Panel, Separator, useGroupRef, usePanelRef } from 'react-resizable-panels'

import { LAYOUT_BOUNDS, type LayoutRegion } from '@/prefs/constants'
import { registerFlush } from '@/prefs/flushRegistry'
import { usePrefs } from '@/prefs/PrefsProvider'

const SplitPaneDrawer = dynamic(() => import('./SplitPaneDrawer').then((m) => m.SplitPaneDrawer), { ssr: false })

import { openModalCount, useModalPause } from './runtimeActivity'

/** The window width (in CSS px) below which side panels become slide-out drawers. */
export const DRAWER_BREAKPOINT = 1280
const NARROW_QUERY = `(max-width: ${DRAWER_BREAKPOINT - 1}px)`
const RAIL_PX = 36

interface Entry {
  side: 'left' | 'right'
  toggle: () => void
}
const registry = new Map<LayoutRegion, Entry>()

/** `[` toggles the sidebar, `]` the right-hand panel of the page (on the file browser, its folder tree). Not while typing or while a dialog is open. */
export function useLayoutShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '[' && e.key !== ']') return
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return
      // With a drawer or dialog open, a second one must not open behind it. Esc closes the open one.
      if (openModalCount() > 0) return
      const t = e.target as HTMLElement | null
      if (t && (t.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"]') || t.isContentEditable)) return
      if (e.key === '[') registry.get('sidebar')?.toggle()
      else {
        const right = [...registry.entries()].find(([, v]) => v.side === 'right')?.[0] ?? (registry.has('tree') ? 'tree' : undefined)
        if (right) registry.get(right)?.toggle()
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

const never = () => () => undefined

/**
 * One DOM node that holds the side panel's content for as long as the SplitPane lives. The content is
 * rendered into it once (a portal), and the node is moved between the panel and the drawer, so drafts and
 * form input survive collapsing, closing the drawer and crossing the breakpoint.
 */
function useContentHost(fill: boolean) {
  const isClient = useSyncExternalStore(
    never,
    () => true,
    () => false,
  )
  const host = useMemo(() => {
    if (!isClient) return null
    const el = document.createElement('div')
    el.style.minHeight = '100%'
    // The sidebar's content can then reach the bottom, where its last block sits.
    if (fill) {
      el.style.display = 'flex'
      el.style.flexDirection = 'column'
    }
    return el
  }, [isClient, fill])
  const slot = useCallback(
    (el: HTMLDivElement | null) => {
      if (el && host && host.parentNode !== el) el.appendChild(host)
    },
    [host],
  )
  return { host, slot }
}

interface Props {
  region: LayoutRegion
  side: 'left' | 'right'
  /** What the side panel is called: "Sidebar", "Folders", "Details", "Notes and tasks". */
  label: string
  /** CSS height of the split. Default: fill the parent. */
  height?: string
  sideChildren: React.ReactNode
  /** A small picture shown on the collapsed rail, above the label. */
  railMark?: React.ReactNode
  children: React.ReactNode
}

/**
 * A main area with one resizable, collapsible side panel (react-resizable-panels). Below 1280 px the side
 * panel becomes a slide-out drawer. Size and collapsed state are saved per profile in the preferences (after
 * the drag ends, debounced). The drag handle is a separator: focus it, then Arrow keys resize, Home and End
 * go to the smallest and largest size, Enter (or a double click) resets it.
 *
 * Neither the main content nor the side content is ever remounted by a change of mode: the main panel keeps
 * its place in the tree (only the side panel and handle come and go around it), and the side content lives in
 * its own node (see useContentHost).
 */
export function SplitPane({ region, side, label, height, sideChildren, railMark, children }: Props) {
  const { prefs, set } = usePrefs()
  const saved = prefs.layout[region]
  const b = LAYOUT_BOUNDS[region]
  const narrow = useMediaQuery(NARROW_QUERY, false) ?? false
  const osReduce = useReducedMotion()
  const reduce = prefs.motion === 'reduce' || (prefs.motion === 'system' && osReduce)
  const pathname = usePathname()
  const { host, slot } = useContentHost(region === 'sidebar')

  const [drawer, setDrawer] = useState(false)
  // A drawer exists only in a narrow window. Widening closes it, so it neither stays "open" nor holds the pause.
  if (!narrow && drawer) setDrawer(false)
  const [collapsed, setCollapsed] = useState(saved.collapsed)
  const panel = usePanelRef()
  const group = useGroupRef()
  const openerRef = useRef<HTMLButtonElement>(null)
  const returnFocusTo = useRef<HTMLElement | null>(null)
  const sideId = `${region}-side`
  const mainId = `${region}-main`
  const key = side === 'left' ? '[' : ']'

  const savedRef = useRef(saved)
  useEffect(() => {
    savedRef.current = saved
  })
  useModalPause(narrow && drawer)
  useEffect(() => {
    returnFocusTo.current = null
    const t = setTimeout(() => setDrawer(false), 0)
    return () => clearTimeout(t)
  }, [pathname])

  const layoutFor = useCallback((size: number) => ({ [sideId]: size, [mainId]: 100 - size }), [sideId, mainId])

  // The last width the panel had while open. expand() on its own can reopen at the minimum (after a drag or a
  // keyboard collapse, or after a narrow window), and that would then be saved over the person's size.
  const openSize = useRef(saved.size)

  /**
   * The "apply the saved width" step that is still waiting (see the follow effect below). On a busy machine it
   * can run after the person has already resized the panel, before their new width is saved, and put the old
   * width back. So anything the person does to the panel cancels it: theirs is the newer width.
   */
  const follow = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelFollow = useCallback(() => {
    if (follow.current) clearTimeout(follow.current)
    follow.current = null
  }, [])

  const toggle = () => {
    if (narrow) {
      if (!drawer) {
        returnFocusTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : openerRef.current
      }
      setDrawer((o) => !o)
      return
    }
    const p = panel.current
    if (!p) return
    cancelFollow()
    if (p.isCollapsed()) {
      const size = openSize.current
      p.expand()
      group.current?.setLayout(layoutFor(size))
    } else p.collapse()
  }
  const toggleRef = useRef(toggle)
  useEffect(() => {
    toggleRef.current = toggle
  })
  useEffect(() => {
    registry.set(region, { side, toggle: () => toggleRef.current() })
    return () => {
      registry.delete(region)
    }
  }, [region, side])

  // Save after the drag (or a collapse) ends, once, not on every frame.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** The save that is waiting for its timer. */
  const pending = useRef<(() => void) | null>(null)
  const dropPending = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    pending.current = null
  }, [])
  const runPending = useCallback(() => {
    const due = pending.current
    dropPending()
    due?.()
  }, [dropPending])
  useEffect(() => {
    // Quitting runs no cleanup: the desktop app asks for what is waiting through the registry.
    const unregister = registerFlush(runPending)
    return () => {
      unregister()
      dropPending()
    }
  }, [runPending, dropPending])
  const onLayoutChanged = (layout: Record<string, number>, meta?: { isUserInteraction: boolean }) => {
    if (meta?.isUserInteraction) cancelFollow()
    dropPending()
    // A narrow window has nothing to remember. The window is asked directly too: on the first render the
    // media query hook still says "wide", and that mount layout must not overwrite a saved collapsed panel.
    if (narrow || window.matchMedia(NARROW_QUERY).matches || layout[sideId] === undefined) return
    const isCollapsed = panel.current?.isCollapsed() ?? false
    setCollapsed(isCollapsed)
    const size = Math.round(layout[sideId] * 10) / 10
    if (!isCollapsed) openSize.current = Math.min(b.max, Math.max(b.min, size))
    pending.current = () => {
      const cur = savedRef.current
      const next = isCollapsed ? { size: cur.size, collapsed: true } : { size: Math.min(b.max, Math.max(b.min, size)), collapsed: false }
      if (next.collapsed !== cur.collapsed || Math.abs(next.size - cur.size) > 0.2) set('layout', { [region]: next } as never)
    }
    timer.current = setTimeout(runPending, 400)
  }

  // Follow the saved layout when it changes from outside (Reset layout, a profile switch) and when the side
  // panel comes back after a narrow window. A tick later, so the panel has registered with its group.
  useEffect(() => {
    if (narrow) {
      // A save still waiting from the wide layout is dropped with it.
      dropPending()
      return
    }
    follow.current = setTimeout(() => {
      const p = panel.current
      const g = group.current
      if (!p || !g) return
      // Someone is holding the handle (the library marks it). Their release decides the width; setting it under a
      // pointer that is holding still would stick, and their drag would be lost.
      if (document.getElementById(`resize-${region}`)?.dataset.separator === 'active') return
      try {
        if (saved.collapsed) {
          openSize.current = saved.size
          if (!p.isCollapsed()) p.collapse()
          return
        }
        // expand() brings back the size from before the collapse, so the saved size is applied after it.
        const wasCollapsed = p.isCollapsed()
        if (wasCollapsed) p.expand()
        const cur = g.getLayout()[sideId]
        if (wasCollapsed || (cur !== undefined && Math.abs(cur - saved.size) > 1)) g.setLayout(layoutFor(saved.size))
      } catch {
        // The group is not measurable yet; the next change applies it.
      }
    }, 0)
    return cancelFollow
  }, [saved.size, saved.collapsed, narrow, panel, group, sideId, region, layoutFor, dropPending, cancelFollow])

  const reset = () => {
    cancelFollow()
    const p = panel.current
    if (p?.isCollapsed()) p.expand()
    group.current?.setLayout(layoutFor(b.def))
  }

  const toggleButton = (open: boolean) => (
    <Tooltip label={`${open ? 'Collapse' : 'Expand'} ${label} (${key})`} withArrow>
      <button type="button" data-testid={`collapse-${region}`} aria-expanded={open} aria-keyshortcuts={key} aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`} onClick={toggle} className="gg-railbtn">
        <span aria-hidden="true">{(side === 'left') === open ? '«' : '»'}</span>
      </button>
    </Tooltip>
  )

  const sideBody = collapsed ? (
    <div className="gg-rail gg-side" data-testid={`rail-${region}`} data-side-region={region}>
      {toggleButton(false)}
      {railMark}
      <span className="gg-railtext">{label}</span>
    </div>
  ) : (
    <div className="gg-side" data-side-region={region} style={{ height: '100%', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <div style={{ display: 'flex', justifyContent: region === 'sidebar' ? 'flex-end' : 'space-between', alignItems: 'center', padding: '2px 4px 2px 10px' }}>
        {/* The sidebar is plain to see: only its collapse button is drawn, which names it. */}
        <Text size="xs" fw={600} className={region === 'sidebar' ? 'gg-sr' : undefined}>
          {label}
        </Text>
        {toggleButton(true)}
      </div>
      <div ref={slot} style={{ flex: 1, minHeight: 0, overflow: 'auto', position: 'relative', padding: '0 10px 10px' }} />
    </div>
  )

  const sidePanel = (
    <Panel id={sideId} panelRef={panel} defaultSize={`${saved.size}%`} minSize={`${b.min}%`} maxSize={`${b.max}%`} collapsible collapsedSize={RAIL_PX} onResize={() => setCollapsed(panel.current?.isCollapsed() ?? false)}>
      {sideBody}
    </Panel>
  )
  const separator = (
    <Separator
      id={`resize-${region}`}
      className="gg-sep"
      // The library's own double click goes back to the Panel's defaultSize, which here is the saved size, so
      // it would change nothing. Ours resets to the region's real default, the same as Enter.
      disableDoubleClick
      onDoubleClick={reset}
      aria-label={`Resize ${label}. Arrow keys resize, Home and End go to the smallest and largest size, Enter resets.`}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          reset()
        }
      }}
    />
  )
  const left = !narrow && side === 'left'
  const right = !narrow && side === 'right'

  return (
    <div style={{ height: height ?? '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }} data-layout={narrow ? 'drawer' : 'split'} data-region={region}>
      {narrow ? (
        <div style={{ padding: '4px 8px' }}>
          <Button
            ref={openerRef}
            size="compact-md"
            variant="default"
            data-testid={`drawer-open-${region}`}
            aria-haspopup="dialog"
            aria-keyshortcuts={key}
            onClick={() => {
              returnFocusTo.current = openerRef.current
              setDrawer(true)
            }}
          >
            <span aria-hidden="true">{'☰'}</span>&nbsp;{label}
          </Button>
        </div>
      ) : null}
      <div style={{ flex: 1, minHeight: 0 }}>
        <PanelGroup orientation="horizontal" id={`layout-${region}`} groupRef={group} defaultLayout={narrow ? undefined : layoutFor(saved.size)} onLayoutChanged={onLayoutChanged} style={{ height: '100%' }}>
          {/* Five fixed slots: the main panel is always the third child, so it is never remounted. */}
          {left ? sidePanel : null}
          {left ? separator : null}
          <Panel id={mainId} minSize="30%">
            <div style={{ height: '100%', overflow: 'auto', minWidth: 0, position: 'relative' }}>{children}</div>
          </Panel>
          {right ? separator : null}
          {right ? sidePanel : null}
        </PanelGroup>
      </div>
      {narrow ? (
        <SplitPaneDrawer
          opened={drawer}
          onClose={() => setDrawer(false)}
          onExited={() => {
            const target = returnFocusTo.current
            returnFocusTo.current = null
            if (target?.isConnected) target.focus()
          }}
          side={side}
          label={label}
          reduce={reduce}
          region={region}
          slot={slot}
        />
      ) : null}
      {host ? createPortal(sideChildren, host) : null}
    </div>
  )
}
