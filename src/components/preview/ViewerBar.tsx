'use client'

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'

export interface ViewerShortcut {
  /** Key chord or pointer action label (e.g. "Space", "Drag", "← / →"). */
  keys: string
  /** Short description of what the key or gesture does. */
  action: string
}

export interface ViewerShortcutsPopoverProps {
  /** Shortcut key/action rows displayed inside the disclosure popover. */
  shortcuts: readonly ViewerShortcut[]
  /** Heading shown inside the popover (default: "Keyboard shortcuts"). */
  title?: string
  /** Accessible name for the `?` trigger button (default: "Keyboard shortcuts"). */
  label?: string
  /** Optional supplementary notes displayed below the shortcut list inside the popover. */
  notes?: readonly string[]
  /** Visual variant: 'inline' for 2D/media bars, 'overlay' for dark 3D canvas overlays. */
  variant?: 'inline' | 'overlay'
  /** Horizontal alignment of the popover relative to its anchor ('start' | 'end'). */
  align?: 'start' | 'end'
  /** Positioning anchor: 'trigger' (wrapper around button) or 'bar' (parent ViewerBar). */
  anchor?: 'trigger' | 'bar'
  /** When true (or when variant === 'overlay'), marks wrapper, trigger, and popover with data-vp-overlay="". */
  overlay?: boolean
  /** Optional data-testid for the `?` trigger button. */
  triggerTestId?: string
  /** Optional data-testid for the open popover dialog. */
  popoverTestId?: string
}

export interface ViewerBarProps {
  /** Accessible group label for the toolbar. */
  ariaLabel: string
  /** Visual mode: 'inline' (2D/media viewers) or 'overlay' (floating over a 3D canvas). */
  variant?: 'inline' | 'overlay'
  /** Additional CSS class names (e.g. 'gg-vp-tools' for ViewportControls). */
  className?: string
  /** Optional data-testid for the bar container. */
  testId?: string
  /** Optional inline styles merged onto the bar container. */
  style?: CSSProperties
  /** Shortcut rows rendered in a compact `?` popover at the end of the bar. */
  shortcuts?: readonly ViewerShortcut[]
  /** Heading shown inside the shortcut popover. */
  shortcutsTitle?: string
  /** Accessible name for the `?` trigger button. */
  shortcutsLabel?: string
  /** Optional notes displayed inside the shortcut popover. */
  shortcutsNotes?: readonly string[]
  /** Horizontal alignment of the shortcut popover ('start' | 'end'). Defaults to 'start' for overlay, 'end' for inline. */
  shortcutsAlign?: 'start' | 'end'
  /** Optional data-testid for the `?` trigger button. */
  shortcutsTriggerTestId?: string
  /** Optional data-testid for the open shortcut popover dialog. */
  shortcutsPopoverTestId?: string
  /** Controls rendered inside the bar. */
  children?: ReactNode
}

const INLINE_BAR_STYLE: CSSProperties = {
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
  padding: '6px 8px',
  background: 'var(--gg-card, transparent)',
  border: '1px solid var(--mantine-color-default-border, #5c6370)',
  borderRadius: 6,
  fontSize: 13,
}

const POPOVER_ISOLATED_KEYS = new Set([
  ' ',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  '[',
  ']',
  '+',
  '=',
  '-',
  '_',
  '0',
])

function isNativeSpaceControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'A'
}

/**
 * Compact `?` disclosure button and popover for viewer keyboard shortcuts and mouse controls.
 * Isolates `Space` and `Escape` while open so keys inside the popover never trigger playback
 * or dismiss parent views, and carries `data-vp-overlay=""` when used over a 3D canvas.
 */
export function ViewerShortcutsPopover({
  shortcuts,
  title = 'Keyboard shortcuts',
  label = 'Keyboard shortcuts',
  notes,
  variant = 'inline',
  align = variant === 'overlay' ? 'start' : 'end',
  anchor = 'trigger',
  overlay,
  triggerTestId = 'viewer-shortcuts-trigger',
  popoverTestId = 'viewer-shortcuts-popover',
}: ViewerShortcutsPopoverProps) {
  const [open, setOpen] = useState(false)
  const popoverId = useId()
  const wrapperRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const isOverlay = overlay ?? variant === 'overlay'

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false)
    if (returnFocus) triggerRef.current?.focus()
  }, [])

  // Focus the popover container when opened so Escape/Space are immediately scoped inside it.
  useEffect(() => {
    if (!open) return
    popoverRef.current?.focus()
  }, [open])

  // Close on outside click or fallback document Escape when focus moved elsewhere.
  useEffect(() => {
    if (!open) return
    const onOutsideDown = (e: Event) => {
      const target = e.target as Node | null
      if (!target) return
      if (wrapperRef.current?.contains(target)) return
      setOpen(false)
    }
    const onDocKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      const focusInside = Boolean(wrapperRef.current?.contains(document.activeElement))
      close(focusInside)
    }
    document.addEventListener('pointerdown', onOutsideDown)
    document.addEventListener('mousedown', onOutsideDown)
    document.addEventListener('keydown', onDocKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onOutsideDown)
      document.removeEventListener('mousedown', onOutsideDown)
      document.removeEventListener('keydown', onDocKeyDown)
    }
  }, [open, close])

  if (shortcuts.length === 0) return null

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === ' ') {
      // Never let Space on the `?` trigger bubble up to a viewer's play/pause shortcut.
      e.stopPropagation()
      e.nativeEvent.stopPropagation()
      return
    }
    if (open && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      e.nativeEvent.stopPropagation()
      close(true)
    }
  }

  const onPopoverKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      e.nativeEvent.stopPropagation()
      close(true)
      return
    }
    if (e.key === ' ') {
      e.stopPropagation()
      e.nativeEvent.stopPropagation()
      if (!isNativeSpaceControl(e.target)) e.preventDefault()
      return
    }
    if (POPOVER_ISOLATED_KEYS.has(e.key)) {
      e.stopPropagation()
      e.nativeEvent.stopPropagation()
    }
  }

  const triggerStyle: CSSProperties = isOverlay
    ? { minWidth: 30, justifyContent: 'center', fontWeight: 700 }
    : {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: 26,
        minHeight: 26,
        padding: '1px 7px',
        fontSize: 12,
        fontWeight: 700,
        lineHeight: 1,
        borderRadius: 4,
        cursor: 'pointer',
        color: 'var(--mantine-color-text, inherit)',
        background: open ? 'var(--gg-tint, var(--mantine-primary-color-light, transparent))' : 'transparent',
        border: open
          ? '2px solid var(--mantine-primary-color-filled, #3b6fd6)'
          : '1px solid var(--mantine-color-default-border, #5c6370)',
      }

  const popoverStyle: CSSProperties = isOverlay
    ? {
        position: 'absolute',
        top: 'calc(100% + 6px)',
        ...(align === 'start' ? { left: 0 } : { right: 0 }),
        zIndex: 20,
        boxSizing: 'border-box',
        width: 'min(272px, calc(100cqw - 16px))',
        maxWidth: 'calc(100vw - 32px)',
        padding: '10px 12px',
        color: '#f1f3f5',
        background: 'rgba(16, 18, 22, 0.94)',
        border: '1px solid #5c6370',
        borderRadius: 8,
        boxShadow: '0 6px 20px rgba(0, 0, 0, 0.45)',
        fontSize: 12,
        textAlign: 'left',
      }
    : {
        position: 'absolute',
        top: 'calc(100% + 6px)',
        ...(align === 'start' ? { left: 0 } : { right: 0 }),
        zIndex: 30,
        boxSizing: 'border-box',
        minWidth: 220,
        width: 'max-content',
        maxWidth: 'min(320px, 100%)',
        padding: '10px 12px',
        color: 'var(--mantine-color-text, inherit)',
        background: 'var(--gg-card, var(--mantine-color-body, #1a1b1e))',
        border: '1px solid var(--mantine-color-default-border, #5c6370)',
        borderRadius: 8,
        boxShadow: '0 6px 20px rgba(0, 0, 0, 0.25)',
        fontSize: 12,
        textAlign: 'left',
      }

  const kbdStyle: CSSProperties = isOverlay
    ? {
        display: 'inline-block',
        padding: '1px 5px',
        borderRadius: 4,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 11,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        color: '#f1f3f5',
        background: '#252932',
        border: '1px solid #5c6370',
      }
    : {
        display: 'inline-block',
        padding: '1px 5px',
        borderRadius: 4,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 11,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        background: 'var(--mantine-color-default-hover, rgba(128, 128, 128, 0.16))',
        border: '1px solid var(--mantine-color-default-border, #5c6370)',
      }

  const closeBtnStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 22,
    minHeight: 22,
    padding: '0 4px',
    fontSize: 14,
    lineHeight: 1,
    color: 'inherit',
    background: 'transparent',
    border: isOverlay ? '1px solid #5c6370' : '1px solid var(--mantine-color-default-border, #5c6370)',
    borderRadius: 4,
    cursor: 'pointer',
  }

  return (
    <span
      ref={wrapperRef}
      data-vp-overlay={isOverlay ? '' : undefined}
      style={
        anchor === 'trigger'
          ? { position: 'relative', display: 'inline-flex', alignItems: 'center' }
          : { display: 'inline-flex', alignItems: 'center' }
      }
    >
      <button
        ref={triggerRef}
        type="button"
        className={isOverlay ? 'gg-vp-btn' : undefined}
        data-testid={triggerTestId}
        data-vp-overlay={isOverlay ? '' : undefined}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? popoverId : undefined}
        title={label}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onTriggerKeyDown}
        style={triggerStyle}
      >
        <span aria-hidden="true">?</span>
      </button>
      {open ? (
        <div
          ref={popoverRef}
          id={popoverId}
          role="dialog"
          aria-label={title}
          tabIndex={-1}
          data-testid={popoverTestId}
          data-vp-overlay={isOverlay ? '' : undefined}
          onKeyDown={onPopoverKeyDown}
          style={popoverStyle}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
            <strong style={{ fontSize: 12 }}>{title}</strong>
            <button
              type="button"
              aria-label="Close keyboard shortcuts"
              onClick={() => close(true)}
              style={closeBtnStyle}
            >
              ×
            </button>
          </div>
          <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 10px', margin: 0 }}>
            {shortcuts.map((s) => (
              <div key={`${s.keys}-${s.action}`} style={{ display: 'contents' }}>
                <dt style={{ margin: 0 }}>
                  <kbd style={kbdStyle}>{s.keys}</kbd>
                </dt>
                <dd style={{ margin: 0 }}>{s.action}</dd>
              </div>
            ))}
          </dl>
          {notes && notes.length > 0 ? (
            <div
              style={{
                marginTop: 8,
                paddingTop: 6,
                borderTop: isOverlay ? '1px solid #3b404b' : '1px solid var(--mantine-color-default-border, #5c6370)',
                fontSize: 11,
                opacity: 0.9,
                display: 'grid',
                gap: 4,
              }}
            >
              {notes.map((n) => (
                <p key={n} style={{ margin: 0 }}>
                  {n}
                </p>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </span>
  )
}

/**
 * Shared viewer control bar chrome used across 3D overlays (`variant="overlay"`) and 2D/media
 * viewers (`variant="inline"`), with an optional compact `?` keyboard-shortcut popover.
 */
export function ViewerBar({
  ariaLabel,
  variant = 'inline',
  className,
  testId,
  style,
  shortcuts,
  shortcutsTitle,
  shortcutsLabel,
  shortcutsNotes,
  shortcutsAlign,
  shortcutsTriggerTestId,
  shortcutsPopoverTestId,
  children,
}: ViewerBarProps) {
  const isOverlay = variant === 'overlay'
  const mergedClassName = isOverlay ? ['gg-vp-bar', className].filter(Boolean).join(' ') : className
  const mergedStyle = isOverlay ? style : style ? { ...INLINE_BAR_STYLE, ...style } : INLINE_BAR_STYLE

  return (
    <div
      className={mergedClassName}
      data-vp-overlay={isOverlay ? '' : undefined}
      data-testid={testId}
      role="group"
      aria-label={ariaLabel}
      style={mergedStyle}
    >
      {children}
      {shortcuts && shortcuts.length > 0 ? (
        <span
          data-vp-overlay={isOverlay ? '' : undefined}
          style={isOverlay ? { display: 'inline-flex', alignItems: 'center' } : { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center' }}
        >
          <ViewerShortcutsPopover
            shortcuts={shortcuts}
            title={shortcutsTitle}
            label={shortcutsLabel}
            notes={shortcutsNotes}
            variant={variant}
            overlay={isOverlay}
            anchor="bar"
            align={shortcutsAlign ?? (isOverlay ? 'start' : 'end')}
            triggerTestId={shortcutsTriggerTestId}
            popoverTestId={shortcutsPopoverTestId}
          />
        </span>
      ) : null}
    </div>
  )
}
