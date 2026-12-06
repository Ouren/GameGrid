'use client'

import { usePathname } from 'next/navigation'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'
import { MAX_COLUMNS_PER_KEY, MAX_COLUMN_KEYS, MAX_COLUMN_KEY_LENGTH } from '@/prefs/constants'

/**
 * Every data table in the app gets draggable column edges, without each table knowing about it.
 * Mounted once in the root layout. It watches `main` for tables with a header row of two or more headings and
 * adds a keyboard-reachable separator to each heading except the last. Dragging trades width between the two
 * neighbours, so the table never grows past its container.
 *
 * Widths live in the profile's preferences (`columns`), per page and per table, as percentages. The server
 * renders them as a style rule on the first paint, so a table never jumps: this component writes the rule
 * during render from the stored preferences, and the browser applies it to the table whenever it appears.
 * Nothing is saved while the pointer moves, only when it is let go after a real drag; a click saves nothing.
 * Double-click or Home on a handle puts the table back to automatic widths. Nothing here reads files or the network.
 */

const MIN = 48
const STEP = 16
/** Pointer movement, in pixels, below which a press is a click and not a drag. */
const SLOP = 3

type Columns = Record<string, number[]>

/** A table's name for the saved widths: its label, or its test id. Tables with neither are resizable but not remembered. */
const tableName = (t: Element): string | null => {
  const label = t.getAttribute('aria-label')
  if (label) return `a:${label}`
  const id = t.getAttribute('data-testid')
  return id ? `t:${id}` : null
}
const pageOf = (path: string | null) => (path ?? '').replace(/\d+/g, '#')
const keyOf = (page: string, name: string) => `${page}|${name}`.slice(0, MAX_COLUMN_KEY_LENGTH)

/** One CSS string for a value from the preferences: nothing in it can end the string or the style element. */
const cssString = (s: string) => s.replace(/[\\"<>&\u0000-\u001f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)

/** The style rules for the saved widths of one page. Empty when nothing is saved for it. */
export function columnsCss(page: string, columns: Columns): string {
  const prefix = `${page}|`
  let css = ''
  for (const [key, widths] of Object.entries(columns)) {
    if (!key.startsWith(prefix) || !Array.isArray(widths)) continue
    const name = key.slice(prefix.length)
    const attr = name.startsWith('a:') ? 'aria-label' : name.startsWith('t:') ? 'data-testid' : null
    if (!attr) continue
    const list = widths.slice(0, MAX_COLUMNS_PER_KEY)
    // Only a table with exactly this many headings: a column that came or went (one shown only when connected)
    // must not shift the widths onto the wrong headings.
    const table = `main table[${attr}="${cssString(name.slice(2))}"]:has(>thead>tr:first-child>:nth-child(${list.length}):last-child)`
    css += `${table}{table-layout:fixed}\n`
    list.forEach((w, i) => {
      if (Number.isFinite(w) && w > 0) css += `${table}>thead>tr:first-child>:nth-child(${i + 1}){width:${w}% !important}\n`
    })
  }
  return css
}

const headings = (table: HTMLTableElement): HTMLTableCellElement[] => {
  const row = table.tHead?.rows[0]
  if (!row) return []
  const cells = [...row.cells]
  return cells.every((c) => c.colSpan === 1) ? cells : []
}

/** The heading's words, without arrows and other decoration hidden from a screen reader, and without our own handle. */
const headingText = (cell: HTMLElement) => {
  const copy = cell.cloneNode(true) as HTMLElement
  copy.querySelectorAll('[aria-hidden="true"], .gg-colresize').forEach((n) => n.remove())
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim()
}

const apply = (table: HTMLTableElement, cells: HTMLTableCellElement[], pct: number[]) => {
  table.style.tableLayout = 'fixed'
  cells.forEach((c, i) => {
    c.style.setProperty('width', `${pct[i]!.toFixed(2)}%`, 'important')
  })
}
const clearInline = (table: HTMLTableElement) => {
  table.style.tableLayout = ''
  delete table.dataset.ggSaved
  table.querySelectorAll<HTMLElement>(':scope > thead > tr:first-child > *').forEach((c) => c.style.removeProperty('width'))
}
const percents = (table: HTMLTableElement, cells: HTMLTableCellElement[]) => {
  const total = table.getBoundingClientRect().width || 1
  return cells.map((c) => (c.getBoundingClientRect().width / total) * 100)
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** Adds column resizing to every table inside `main`, and the style rule that restores saved widths. */
export function ColumnResizer() {
  const path = usePathname()
  const { prefs, setColumns } = usePrefs()
  const page = pageOf(path)
  const columns = prefs.columns
  const columnsKey = JSON.stringify(columns)
  const columnsRef = useRef(columns)

  /** Saves one table's widths (or forgets them), keeping the newest keys. */
  const save = useCallback(
    (key: string, widths: number[] | null) => {
      const next: Columns = { ...columnsRef.current }
      delete next[key]
      if (widths) next[key] = widths.map(round2)
      const keys = Object.keys(next)
      for (const old of keys.slice(0, Math.max(0, keys.length - MAX_COLUMN_KEYS))) delete next[old]
      setColumns(next)
    },
    [setColumns],
  )
  const saveRef = useRef(save)
  // Handlers made earlier read the newest values from these, set after each render.
  useEffect(() => {
    columnsRef.current = columns
    saveRef.current = save
  })

  // The saved rule takes over from widths set while dragging.
  useEffect(() => {
    document.querySelectorAll<HTMLTableElement>('main table[data-gg-saved]').forEach(clearInline)
  }, [columnsKey])

  useEffect(() => {
    let frame = 0
    const enhance = (table: HTMLTableElement) => {
      const cells = headings(table)
      if (cells.length < 2) return
      const name = tableName(table)
      const key = name ? keyOf(page, name) : null
      cells.forEach((cell, i) => {
        if (i === cells.length - 1 || cell.querySelector(':scope > .gg-colresize')) return
        const text = headingText(cell)
        // The handle sits inside the heading, so the heading keeps its own name instead of gaining the handle's.
        if (!cell.hasAttribute('aria-label') && text) cell.setAttribute('aria-label', text)
        cell.classList.add('gg-colresize-th')
        const handle = document.createElement('span')
        handle.className = 'gg-colresize'
        handle.tabIndex = 0
        handle.setAttribute('role', 'separator')
        handle.setAttribute('aria-orientation', 'vertical')
        handle.setAttribute('aria-valuetext', '')
        handle.setAttribute('aria-label', `Resize column ${text || i + 1}`)
        handle.setAttribute('data-testid', 'column-resize')

        const values = (pct: number[]) => {
          const total = table.getBoundingClientRect().width || 1
          const min = Math.round((MIN / total) * 100)
          handle.setAttribute('aria-valuemin', String(min))
          handle.setAttribute('aria-valuemax', String(Math.max(min, Math.round(((pct[i]! + pct[i + 1]! - (MIN / total) * 100) / 100) * 100))))
          handle.setAttribute('aria-valuenow', String(Math.round(pct[i]!)))
        }
        // Move width between this column and the next one; none goes below the minimum.
        const move = (start: number[], dxPx: number) => {
          const total = table.getBoundingClientRect().width || 1
          const a = (start[i]! / 100) * total
          const b = (start[i + 1]! / 100) * total
          const dx = Math.max(MIN - a, Math.min(b - MIN, dxPx))
          const next = [...start]
          next[i] = ((a + dx) / total) * 100
          next[i + 1] = ((b - dx) / total) * 100
          apply(table, cells, next)
          values(next)
          return next
        }
        const reset = () => {
          clearInline(table)
          if (key) saveRef.current(key, null)
          values(percents(table, cells))
        }
        handle.addEventListener('focus', () => values(percents(table, cells)))
        handle.addEventListener('pointerenter', () => values(percents(table, cells)))
        handle.addEventListener('pointerdown', (e) => {
          // The handle never starts a sort or any click behind it; only the primary button resizes.
          e.stopPropagation()
          if (e.button !== 0) return
          e.preventDefault()
          handle.setPointerCapture?.(e.pointerId)
          const x0 = e.clientX
          const origin = percents(table, cells)
          let last: number[] | null = null
          const onMove = (m: PointerEvent) => {
            const dx = m.clientX - x0
            if (last === null && Math.abs(dx) < SLOP) return
            if (last === null) handle.classList.add('is-dragging')
            last = move(origin, dx)
          }
          const onUp = () => {
            handle.removeEventListener('pointermove', onMove)
            handle.removeEventListener('pointerup', onUp)
            handle.removeEventListener('pointercancel', onUp)
            handle.classList.remove('is-dragging')
            // A press with no real movement is a click: nothing is applied and nothing is saved.
            if (last && key) {
              table.dataset.ggSaved = '1'
              saveRef.current(key, last)
            }
          }
          handle.addEventListener('pointermove', onMove)
          handle.addEventListener('pointerup', onUp)
          handle.addEventListener('pointercancel', onUp)
        })
        handle.addEventListener('click', (e) => e.stopPropagation())
        handle.addEventListener('dblclick', (e) => {
          e.stopPropagation()
          reset()
        })
        handle.addEventListener('keydown', (e) => {
          if (e.key === 'Home') {
            e.preventDefault()
            reset()
            return
          }
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
          e.preventDefault()
          const next = move(percents(table, cells), e.key === 'ArrowRight' ? STEP : -STEP)
          if (key) {
            table.dataset.ggSaved = '1'
            saveRef.current(key, next)
          }
        })
        cell.appendChild(handle)
      })
    }
    const scan = () => {
      frame = 0
      document.querySelectorAll<HTMLTableElement>('main table').forEach(enhance)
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
  }, [page])

  const css = columnsCss(page, columns)
  return css ? <style data-testid="column-widths" dangerouslySetInnerHTML={{ __html: css }} /> : null
}

/**
 * The same idea for a list drawn as a CSS grid (the Files list): the widths of the resizable tracks, remembered under
 * `key` in the profile's preferences. `null` means the automatic widths. Tracks are written as fr values, so they follow
 * the window. The server renders the saved widths in the first paint. While a column is being dragged the new widths
 * are held here and saved only when the pointer is let go.
 */
export function useGridColumns(key: string, count: number) {
  const { prefs, setColumns } = usePrefs()
  const [dragging, setDragging] = useState<number[] | null>(null)
  const saved = prefs.columns[key]
  const stored = Array.isArray(saved) && saved.length === count ? saved : null
  const commit = (next: number[] | null) => {
    setDragging(null)
    const columns: Columns = { ...prefs.columns }
    delete columns[key]
    if (next) columns[key] = next.map(round2)
    const keys = Object.keys(columns)
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_COLUMN_KEYS))) delete columns[old]
    setColumns(columns)
  }
  return { widths: dragging ?? stored, saved: stored, preview: setDragging, commit }
}

/**
 * A separator at the right edge of grid column `index`. `measure` returns the current pixel widths of the resizable
 * tracks, so the first drag starts from what is on screen. Width moves between this column and the next. Nothing is
 * changed by a press without movement, and only the primary button drags.
 */
export function GridColumnHandle({ index, label, measure, widths, onPreview, onCommit }: { index: number; label: string; measure: () => number[]; widths: number[] | null; onPreview: (next: number[]) => void; onCommit: (next: number[] | null) => void }) {
  // Measured when the handle is reached, never during render, so the server and the first paint agree.
  const [info, setInfo] = useState<number[] | null>(null)
  const values = (w: number[]) => {
    const sum = w.reduce((x, y) => x + y, 0) || 1
    const min = Math.round((MIN / sum) * 100)
    return { 'aria-valuenow': Math.round((w[index]! / sum) * 100), 'aria-valuemin': min, 'aria-valuemax': Math.max(min, Math.round(((w[index]! + w[index + 1]! - MIN) / sum) * 100)) }
  }
  const current = widths ?? info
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
      aria-valuetext=""
      {...(current ? values(current) : {})}
      data-testid="column-resize"
      tabIndex={0}
      onFocus={() => setInfo(measure())}
      onPointerEnter={() => setInfo(measure())}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={() => onCommit(null)}
      onKeyDown={(e) => {
        if (e.key === 'Home') {
          e.preventDefault()
          onCommit(null)
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          onCommit(shift(widths ?? measure(), e.key === 'ArrowRight' ? STEP : -STEP))
        }
      }}
      onPointerDown={(e) => {
        e.stopPropagation()
        if (e.button !== 0) return
        e.preventDefault()
        const handle = e.currentTarget
        handle.setPointerCapture?.(e.pointerId)
        const start = measure()
        const x0 = e.clientX
        let last: number[] | null = null
        const onMove = (m: PointerEvent) => {
          const dx = m.clientX - x0
          if (last === null && Math.abs(dx) < SLOP) return
          last = shift(start, dx)
          onPreview(last)
        }
        const onUp = () => {
          handle.removeEventListener('pointermove', onMove)
          handle.removeEventListener('pointerup', onUp)
          handle.removeEventListener('pointercancel', onUp)
          if (last) onCommit(last)
        }
        handle.addEventListener('pointermove', onMove)
        handle.addEventListener('pointerup', onUp)
        handle.addEventListener('pointercancel', onUp)
      }}
    />
  )
}

