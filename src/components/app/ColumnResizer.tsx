'use client'

import { usePathname } from 'next/navigation'
import { useEffect, useSyncExternalStore } from 'react'

/**
 * Every data table in the app gets draggable column edges, without each table knowing about it.
 * Mounted once in the root layout. It watches `main` for tables with a header row of two or more headings and
 * adds a keyboard-reachable separator to each heading except the last. Dragging trades width between the two
 * neighbours, so the table never grows past its container. Widths are kept per page and per table in this
 * browser's local storage, as percentages, so they follow the window. Double-click or Home on a handle puts the
 * table back to automatic widths. Nothing here reads files or the network.
 */

const MIN = 48
const STEP = 16
const KEY = 'gg.columns.v1'

type Saved = Record<string, number[]>

const read = (): Saved => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return typeof v === 'object' && v !== null ? (v as Saved) : {}
  } catch {
    return {}
  }
}
const write = (key: string, widths: number[] | null) => {
  try {
    const all = read()
    if (widths) all[key] = widths
    else delete all[key]
    localStorage.setItem(KEY, JSON.stringify(all))
  } catch {
    // Storage can be full or blocked: the widths then last for this page view only.
  }
}

const headings = (table: HTMLTableElement): HTMLTableCellElement[] => {
  const row = table.tHead?.rows[0]
  if (!row) return []
  const cells = [...row.cells]
  return cells.every((c) => c.colSpan === 1) ? cells : []
}

function apply(table: HTMLTableElement, cells: HTMLTableCellElement[], pct: number[]) {
  table.style.tableLayout = 'fixed'
  cells.forEach((c, i) => (c.style.width = `${pct[i]!.toFixed(2)}%`))
}

function clear(table: HTMLTableElement, cells: HTMLTableCellElement[]) {
  table.style.tableLayout = ''
  cells.forEach((c) => (c.style.width = ''))
}

const percents = (table: HTMLTableElement, cells: HTMLTableCellElement[]) => {
  const total = table.getBoundingClientRect().width || 1
  return cells.map((c) => (c.getBoundingClientRect().width / total) * 100)
}

function enhance(table: HTMLTableElement, key: string) {
  const cells = headings(table)
  if (cells.length < 2) return
  const saved = read()[key]
  if (!table.dataset.ggCols) {
    table.dataset.ggCols = '1'
    if (Array.isArray(saved) && saved.length === cells.length && saved.every((n) => typeof n === 'number' && n > 0)) apply(table, cells, saved)
  }
  cells.forEach((cell, i) => {
    if (i === cells.length - 1 || cell.querySelector(':scope > .gg-colresize')) return
    cell.classList.add('gg-colresize-th')
    const handle = document.createElement('span')
    handle.className = 'gg-colresize'
    handle.tabIndex = 0
    handle.setAttribute('role', 'separator')
    handle.setAttribute('aria-orientation', 'vertical')
    handle.setAttribute('aria-label', `Resize column ${cell.textContent?.trim() || i + 1}`)
    handle.setAttribute('data-testid', 'column-resize')

    // Move width between this column and the next one.
    const move = (start: number[], dxPx: number) => {
      const total = table.getBoundingClientRect().width || 1
      const a = (start[i]! / 100) * total
      const b = (start[i + 1]! / 100) * total
      const dx = Math.max(MIN - a, Math.min(b - MIN, dxPx))
      const next = [...start]
      next[i] = ((a + dx) / total) * 100
      next[i + 1] = ((b - dx) / total) * 100
      apply(table, cells, next)
      return next
    }
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      handle.setPointerCapture(e.pointerId)
      const origin = percents(table, cells)
      apply(table, cells, origin)
      const x0 = e.clientX
      let last = origin
      const onMove = (m: PointerEvent) => void (last = move(origin, m.clientX - x0))
      const onUp = () => {
        handle.removeEventListener('pointermove', onMove)
        handle.removeEventListener('pointerup', onUp)
        handle.removeEventListener('pointercancel', onUp)
        handle.classList.remove('is-dragging')
        write(key, last)
      }
      handle.classList.add('is-dragging')
      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('pointerup', onUp)
      handle.addEventListener('pointercancel', onUp)
    })
    handle.addEventListener('click', (e) => e.stopPropagation())
    handle.addEventListener('dblclick', (e) => {
      e.stopPropagation()
      clear(table, cells)
      write(key, null)
    })
    handle.addEventListener('keydown', (e) => {
      if (e.key === 'Home') {
        e.preventDefault()
        clear(table, cells)
        write(key, null)
        return
      }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      write(key, move(percents(table, cells), e.key === 'ArrowRight' ? STEP : -STEP))
    })
    cell.appendChild(handle)
  })
}

/** Adds column resizing to every table inside `main`. Renders nothing. */
export function ColumnResizer() {
  const path = usePathname()
  useEffect(() => {
    const page = (path ?? '').replace(/\d+/g, '#')
    let frame = 0
    const scan = () => {
      frame = 0
      document.querySelectorAll<HTMLTableElement>('main table').forEach((t, n) => enhance(t, `${page}|${t.getAttribute('aria-label') ?? n}`))
    }
    const queue = () => {
      if (!frame) frame = requestAnimationFrame(scan)
    }
    scan()
    const watch = new MutationObserver(queue)
    watch.observe(document.body, { childList: true, subtree: true })
    return () => {
      watch.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [path])
  return null
}

/**
 * The same idea for a list drawn as a CSS grid (the Files list): the widths of the resizable tracks, remembered under
 * `key` in this browser. `null` means the automatic widths. Tracks are written as fr values, so they follow the window.
 */
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

export function useGridColumns(key: string, count: number) {
  // The stored text is the snapshot, so React sees a stable value; the server and the first paint see none.
  const raw = useSyncExternalStore(
    subscribe,
    () => JSON.stringify(read()[key] ?? null),
    () => 'null',
  )
  const parsed: unknown = JSON.parse(raw)
  const widths = Array.isArray(parsed) && parsed.length === count && parsed.every((n) => typeof n === 'number' && n > 0) ? (parsed as number[]) : null
  const setWidths = (next: number[] | null) => {
    write(key, next)
    listeners.forEach((fn) => fn())
  }
  return { widths, setWidths }
}

/**
 * A separator at the right edge of grid column `index`. `measure` returns the current pixel widths of the resizable
 * tracks, so the first drag starts from what is on screen. Width moves between this column and the next.
 */
export function GridColumnHandle({ index, label, measure, widths, onChange }: { index: number; label: string; measure: () => number[]; widths: number[] | null; onChange: (next: number[] | null) => void }) {
  const shift = (start: number[], dx: number) => {
    const a = start[index]!
    const b = start[index + 1]!
    const d = Math.max(MIN - a, Math.min(b - MIN, dx))
    const next = [...start]
    next[index] = a + d
    next[index + 1] = b - d
    return next
  }
  return (
    <span
      className="gg-colresize"
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize column ${label}`}
      data-testid="column-resize"
      tabIndex={0}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={() => onChange(null)}
      onKeyDown={(e) => {
        if (e.key === 'Home') {
          e.preventDefault()
          onChange(null)
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          onChange(shift(widths ?? measure(), e.key === 'ArrowRight' ? STEP : -STEP))
        }
      }}
      onPointerDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
        const handle = e.currentTarget
        handle.setPointerCapture(e.pointerId)
        const start = measure()
        const x0 = e.clientX
        const onMove = (m: PointerEvent) => onChange(shift(start, m.clientX - x0))
        const onUp = () => {
          handle.removeEventListener('pointermove', onMove)
          handle.removeEventListener('pointerup', onUp)
          handle.removeEventListener('pointercancel', onUp)
        }
        handle.addEventListener('pointermove', onMove)
        handle.addEventListener('pointerup', onUp)
        handle.addEventListener('pointercancel', onUp)
      }}
    />
  )
}
