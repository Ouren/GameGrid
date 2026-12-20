'use client'

import { useEffect, useRef, type RefObject } from 'react'

export interface SceneOutlinerItem {
  idx: number
  name: string
  type?: string
  depth: number
}

export interface SceneOutlinerProps {
  open: boolean
  onClose: (returnFocus: boolean) => void
  toggleRef: RefObject<HTMLButtonElement | null>
  testId: string
  ariaLabel: string
  items: readonly SceneOutlinerItem[]
  hiddenNodes: Record<number, boolean>
  onToggleVisible: (idx: number, visible: boolean) => void
  selectedIdx: number | null
  onSelect: (idx: number) => void
  /** Set true when floating over a 3D canvas with top viewport controls (`data-vp-overlay=""`). */
  overlay?: boolean
}

/**
 * Shared floating scene-tree outliner for 2D and 3D scene viewers.
 * Renders depth-indented nodes with per-node visibility toggles, selection highlight,
 * and Escape-to-close focus restoration back to `toggleRef`.
 */
export function SceneOutliner({
  open,
  onClose,
  toggleRef,
  testId,
  ariaLabel,
  items,
  hiddenNodes,
  onToggleVisible,
  selectedIdx,
  onSelect,
  overlay = false,
}: SceneOutlinerProps) {
  const asideRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const target = e.target instanceof Element ? e.target : null
      if (overlay && target?.closest('details.gg-vp-panel[open]')) return
      const inside = Boolean(asideRef.current && target && asideRef.current.contains(target))
      e.preventDefault()
      onClose(inside)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose, overlay])

  if (!open) return null

  return (
    <aside
      ref={asideRef}
      data-testid={testId}
      data-vp-overlay={overlay ? '' : undefined}
      className={overlay ? 'gg-vp-outliner' : undefined}
      aria-label={ariaLabel}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        e.stopPropagation()
        onClose(true)
        toggleRef.current?.focus()
      }}
      style={{
        position: 'absolute',
        top: overlay ? 56 : 8,
        left: 8,
        maxHeight: overlay ? 'calc(100% - 108px)' : 'calc(100% - 16px)',
        width: overlay ? 'min(240px, calc(100cqw - 16px))' : 'min(250px, calc(100% - 16px))',
        overflowY: 'auto',
        background: overlay ? 'rgba(18, 20, 24, 0.88)' : 'rgba(18, 20, 24, 0.9)',
        color: '#eef1f6',
        borderRadius: 6,
        padding: '6px 8px',
        fontSize: 12,
        zIndex: overlay ? 4 : undefined,
        border: '1px solid rgba(255,255,255,0.14)',
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: 4 }}>Scene tree</div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {items.map((item) => {
          const isHidden = hiddenNodes[item.idx] === true
          return (
            <li
              key={`${item.idx}-${item.name}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '2px 4px',
                paddingLeft: 4 + Math.min(item.depth, 6) * 10,
                borderRadius: 4,
                background: selectedIdx === item.idx ? 'rgba(90, 150, 255, 0.25)' : 'transparent',
              }}
            >
              <input
                type="checkbox"
                aria-label={`Toggle ${item.name} visibility`}
                checked={!isHidden}
                onChange={(e) => onToggleVisible(item.idx, e.target.checked)}
              />
              <button
                type="button"
                onClick={() => onSelect(item.idx)}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'inherit',
                  font: 'inherit',
                  padding: 0,
                  textAlign: 'left',
                  cursor: 'pointer',
                  flex: '1 1 auto',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  opacity: isHidden ? 0.5 : 1,
                }}
                title={`${item.name}${item.type ? ` (${item.type})` : ''}`}
              >
                {item.name}
                {item.type ? <span style={{ opacity: 0.65 }}> · {item.type}</span> : null}
              </button>
            </li>
          )
        })}
      </ul>
    </aside>
  )
}
