'use client'

import { Button, Menu, Text } from '@mantine/core'
import Link from 'next/link'
import React, { useEffect, useMemo, useRef, useState } from 'react'

import { AssigneePeople } from './AssigneePeople'
import { moveTask } from './taskApi'
import type { TaskOptions } from './taskDetailView'
import { applyMove, boardKeys, countText, loadedText, groupLabel, groupRows, moveBody } from './taskQueryView'
import type { GroupCount, QueryRow } from './taskQueryView'
import { PRIORITY_GLYPH, PRIORITY_LABEL, STATUS_GLYPH, dueText, statusWord } from './tasksView'
import { SyncBadge } from '@/components/tasks/sync/SyncBadge'

export type BoardBy = 'status' | 'assignee' | 'milestone' | 'when'
type Key = string | number | null

const keyText = (k: Key) => (k === null ? '' : String(k))

/**
 * Columns by status, assignee or milestone. A card moves by dragging, or with its "Move" menu, which
 * does the same from the keyboard and moves nothing until a column is chosen. The server refuses a move of a task that changed elsewhere.
 */
export function TaskBoard({ by, rows, counts, capped = false, options, onMoved, onStale, showProject = false }: { showProject?: boolean; by: BoardBy; rows: QueryRow[]; counts: GroupCount[]; capped?: boolean; options: TaskOptions; onMoved: (next: QueryRow, from: Key, to: Key) => void; onStale: () => void }) {
  const [busy, setBusy] = useState<number | null>(null)
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const dragged = useRef<{ id: number; from: Key } | null>(null)
  /** The card to give focus back to once it is drawn in its new column. */
  const refocus = useRef<{ id: number; column: Key } | null>(null)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const want = refocus.current
    if (!want) return
    const button = root.current?.querySelector<HTMLButtonElement>(`[data-column="${keyText(want.column)}"] [data-card="${want.id}"] [data-testid="board-move"]`)
    if (!button) return
    refocus.current = null
    button.focus()
  })

  // The When columns follow the due date: they only show, and a card is changed on its own page.
  const readOnly = by === 'when'
  const move = async (row: QueryRow, from: Key, to: Key, keepFocus: boolean) => {
    if (readOnly || busy !== null || from === to) return
    setBusy(row.id)
    const r = await moveTask(row.id, moveBody(by as 'status' | 'assignee' | 'milestone', row, from, to))
    setBusy(null)
    if (!r.ok) {
      if (r.status === 409) {
        setNote({ text: `"${row.title}" was changed elsewhere. The board has been refreshed; try again.`, bad: true })
        return onStale()
      }
      return setNote({ text: r.error, bad: true })
    }
    const updatedAt = (r.doc as { updatedAt?: string } | null)?.updatedAt ?? row.updatedAt
    if (keepFocus) refocus.current = { id: row.id, column: to }
    setNote({ text: `Moved "${row.title}" to ${groupLabel(by, to, options)}.`, bad: false })
    onMoved(applyMove(by as 'status' | 'assignee' | 'milestone', row, from, to, updatedAt), from, to)
  }

  const columns = useMemo(
    () => groupRows(by, rows, counts, options, boardKeys(by, options)),
    [by, rows, counts, options],
  )

  return (
    <div ref={root}>
      {readOnly || by === 'assignee' ? (
        <Text size="xs" c="dimmed" mb="xs">
          {readOnly ? 'Columns follow each task’s due date. Open a task to change it.' : 'Moving replaces only the column’s assignee; other assignees stay.'}
        </Text>
      ) : null}
      <Text size="sm" role={note?.bad ? 'alert' : 'status'} c={note?.bad ? 'red' : undefined} data-testid="board-message" style={{ overflowWrap: 'anywhere' }}>
        {note?.text ?? ''}
      </Text>
      <div data-testid="task-board" style={{ display: 'flex', gap: 12, alignItems: 'flex-start', overflowX: 'auto', paddingBottom: 8 }}>
        {columns.map((col) => (
          <section
            key={keyText(col.key)}
            aria-label={`${col.label}: ${countText(Math.max(col.count, col.rows.length), capped)} task${col.count === 1 && !capped ? '' : 's'}`}
            data-testid="board-column"
            data-column={keyText(col.key)}
            onDragOver={(e) => {
              if (readOnly || !dragged.current) return
              e.preventDefault()
              setOver(keyText(col.key))
            }}
            onDragLeave={() => setOver((o) => (o === keyText(col.key) ? null : o))}
            onDrop={(e) => {
              e.preventDefault()
              setOver(null)
              const d = dragged.current
              dragged.current = null
              const row = d && rows.find((x) => x.id === d.id)
              if (d && row) void move(row, d.from, col.key, false)
            }}
            style={{ flex: '0 0 250px', minHeight: 120, background: 'var(--gg-panel)', borderRadius: 8, padding: 10, border: `2px ${over === keyText(col.key) ? 'dashed var(--mantine-primary-color-filled)' : 'solid var(--mantine-color-default-border)'}` }}
          >
            <Text fw={700} size="sm" mb={8}>
              {col.label}{' '}
              <Text span size="xs" c="dimmed" className="gg-num">
                ({loadedText(col.rows.length, col.count, capped)})
              </Text>
            </Text>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {col.rows.map((row) => (
                <li
                  key={row.id}
                  data-testid="board-card"
                  data-card={row.id}
                  draggable={!readOnly && busy === null}
                  aria-busy={busy === row.id || undefined}
                  onDragStart={(e) => {
                    dragged.current = { id: row.id, from: col.key }
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', String(row.id))
                  }}
                  onDragEnd={() => {
                    dragged.current = null
                    setOver(null)
                  }}
                  style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 8, padding: 10, background: 'var(--gg-card)', boxShadow: 'var(--mantine-shadow-xs)', cursor: readOnly ? 'default' : 'grab', opacity: busy === row.id ? 0.6 : 1 }}
                >
                  <Link className="gg-link" prefetch={false} href={`/tasks/${row.id}`} draggable={false} style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                    {row.title}
                  </Link>
                  <Text size="xs">
                    <span aria-hidden="true">{STATUS_GLYPH[row.status]} </span>
                    {statusWord(row.status)}
                    {row.priority !== 'none' ? (
                      <>
                        {' · '}
                        <span aria-hidden="true">{PRIORITY_GLYPH[row.priority]} </span>
                        {PRIORITY_LABEL[row.priority]}
                      </>
                    ) : null}
                    {row.dueDate ? ` · ${dueText(row.dueDate, row.status)}` : ''}
                    {showProject && row.projectName ? ` · ${row.projectName}` : ''}
                  </Text>
                  {row.people && row.people.length > 0 && (by !== 'assignee' || row.people.length > 1) ? (
                    <div style={{ marginTop: 4 }} data-testid="board-card-people">
                      <AssigneePeople people={row.people} />
                    </div>
                  ) : null}
                  {row.sync ? (
                    <div style={{ marginTop: 4 }}>
                      <SyncBadge sync={row.sync} showLocal={false} />
                    </div>
                  ) : null}
                  {readOnly ? null : (
                  <Menu position="bottom-start" withinPortal returnFocus>
                    <Menu.Target>
                      <Button size="compact-sm" variant="default" mt={4} data-testid="board-move" aria-label={`Move ${row.title}, now in ${col.label}`} aria-disabled={busy !== null || undefined}>
                        Move…
                      </Button>
                    </Menu.Target>
                    <Menu.Dropdown mah={300} style={{ overflowY: 'auto' }}>
                      {columns
                        .filter((c) => c.key !== col.key)
                        .map((c) => (
                          <Menu.Item key={keyText(c.key)} data-testid="board-move-to" data-value={keyText(c.key)} onClick={() => void move(row, col.key, c.key, true)}>
                            Move to {c.label}
                          </Menu.Item>
                        ))}
                    </Menu.Dropdown>
                  </Menu>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}
