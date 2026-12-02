'use client'

import { Button, Group, Text, TextInput } from '@mantine/core'
import React, { useId, useRef, useState } from 'react'

import type { Named } from './taskDetailView'
import { apiSend } from './taskApi'

export const LABEL_MAX = 50
/** The colour a label gets here; its colour can be changed in Settings, Tasks. */
export const NEW_LABEL_COLOUR = '#4c6ef5'

export type LabelCheck = { kind: 'empty' } | { kind: 'too-long' } | { kind: 'exists'; id: number } | { kind: 'new'; name: string }

/** What a typed name means: nothing to add, too long, a label the project already has (any case), or a new label. */
export function checkLabelName(raw: string, labels: readonly Named[]): LabelCheck {
  const name = raw.trim()
  if (!name) return { kind: 'empty' }
  if (name.length > LABEL_MAX) return { kind: 'too-long' }
  const same = labels.find((l) => l.name.trim().toLowerCase() === name.toLowerCase())
  return same ? { kind: 'exists', id: same.id } : { kind: 'new', name }
}

/**
 * A small "New label" box inside the task page's Labels group. The label is made for the task's project, with
 * the default colour, and ticked on this task: that is a task edit like any other, saved with the task and sent
 * with the next Send. A name the project already has ticks that label instead of making a second one.
 */
export function NewTaskLabel({ projectId, labels, chosen, onTick, onMade, sendable }: { sendable: boolean; projectId: number; labels: readonly Named[]; chosen: readonly number[]; onTick: (id: number) => void; onMade: (label: { id: number; name: string; color: string }) => void }) {
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const helpId = useId()

  const add = async () => {
    if (busy) return
    const c = checkLabelName(name, labels)
    if (c.kind === 'empty') return setMsg({ text: 'Give the label a name.', bad: true })
    if (c.kind === 'too-long') return setMsg({ text: `A label name can be at most ${LABEL_MAX} characters.`, bad: true })
    if (c.kind === 'exists') {
      const have = labels.find((l) => l.id === c.id)!.name
      if (!chosen.includes(c.id)) onTick(c.id)
      setName('')
      return setMsg({ text: `“${have}” already exists, so it is ticked instead of making another.`, bad: false })
    }
    setBusy(true)
    const r = await apiSend<{ id: number; name: string; color?: string }>('/api/task-labels', 'POST', { project: projectId, name: c.name, color: NEW_LABEL_COLOUR }, 'Could not add the label.')
    setBusy(false)
    if (!r.ok) return setMsg({ text: r.fieldErrors.name ?? r.error, bad: true })
    onMade({ id: Number(r.doc.id), name: r.doc.name, color: r.doc.color ?? NEW_LABEL_COLOUR })
    setName('')
    setMsg({ text: `Label “${r.doc.name}” added and ticked.${sendable ? ' It goes to GitHub with the next Send.' : ''}`, bad: false })
    input.current?.focus()
  }

  return (
    <div data-testid="task-label-new" style={{ marginTop: 6 }}>
      <Group gap="xs" align="flex-end" wrap="wrap">
        <TextInput
          ref={input}
          size="xs"
          label="New label"
          data-testid="task-label-name"
          maxLength={LABEL_MAX + 20}
          value={name}
          aria-describedby={helpId}
          onChange={(e) => {
            setName(e.currentTarget.value)
            setMsg(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void add()
            }
          }}
        />
        <Button type="button" size="compact-md" variant="default" loading={busy} data-testid="task-label-add" onClick={() => void add()}>
          Add label
        </Button>
      </Group>
      <Text id={helpId} size="sm" mt={4} role={msg?.bad ? 'alert' : 'status'} c={msg?.bad ? 'red' : 'dimmed'} data-testid="task-label-message">
        {msg?.text ?? ''}
      </Text>
    </div>
  )
}
