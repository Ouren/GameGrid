'use client'

import { Popover } from '@mantine/core'
import React, { useState } from 'react'

import { Checks } from './Checks'

export interface Person {
  id: number
  name: string
}

/** The first letter of a name, in capitals: what an avatar shows. */
export const initialOf = (name: string): string => (Array.from(name.trim())[0] ?? '?').toUpperCase()

/**
 * "Assign to" as one compact control: the chosen people as small round initials with their names, and "+ add", which opens the tick list
 * of everyone. Names are always in words (the title and the label), the initials only support them.
 */
export function AssignTo({ people, chosen, onChange }: { people: Person[]; chosen: number[]; onChange: (next: number[]) => void }) {
  const [open, setOpen] = useState(false)
  const picked = chosen.map((id) => people.find((p) => p.id === id)).filter((p): p is Person => Boolean(p))
  const names = picked.map((p) => p.name).join(', ')
  return (
    <div data-testid="assign-to">
      <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 2 }} id="assign-to-label">
        Assign to
      </div>
      <Popover opened={open} onChange={setOpen} position="bottom-start" shadow="md" trapFocus returnFocus withinPortal>
        <Popover.Target>
          <button
            type="button"
            className="gg-assign"
            aria-labelledby="assign-to-label assign-to-value"
            aria-haspopup="dialog"
            aria-expanded={open}
            data-testid="assign-to-open"
            onClick={() => setOpen((o) => !o)}
          >
            <span className="gg-avs" aria-hidden="true">
              {picked.slice(0, 3).map((p) => (
                <span key={p.id} className="gg-av" title={p.name}>
                  {initialOf(p.name)}
                </span>
              ))}
            </span>
            <span id="assign-to-value" data-testid="assign-to-value">
              {names || 'Nobody'}
            </span>
            <span className="gg-assign-add">{picked.length ? '+ add' : '+ add someone'}</span>
          </button>
        </Popover.Target>
        <Popover.Dropdown p="xs" data-testid="assign-to-list" aria-label="Assign to">
          <Checks legend="Assign to" testId="task-assignees" items={people} chosen={chosen} onChange={onChange} />
        </Popover.Dropdown>
      </Popover>
    </div>
  )
}
