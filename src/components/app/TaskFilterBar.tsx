'use client'

import { Button, Group, NativeSelect, SegmentedControl, Text, TextInput } from '@mantine/core'
import React, { useEffect, useRef, useState } from 'react'

import { MAX_FILTER_CLAUSES } from '@/model/filterSchema'
import { OP_LABEL, TASK_FIELD_LABEL, TASK_FILTER_FIELDS, isNegated, negate, taskFilterGroupSchema } from '@/prefs/filterState'
import type { TaskFilterClause, TaskFilterField, TaskFilterGroup } from '@/prefs/filterState'

import { describeTaskClause, valueChoices } from './taskQueryView'
import type { TaskOptions } from './taskDetailView'
import { Tip } from './Tip'

/** The fields whose text can also be searched; the rest only know is and is-not. */
const SEARCHABLE: readonly TaskFilterField[] = ['text']

/**
 * The task filter: removable chips, all/any, "not" per chip, and a form whose value control suits the
 * field. The parent keeps the group in the URL.
 */
export function TaskFilterBar({ group, onChange, options }: { group: TaskFilterGroup; onChange: (next: TaskFilterGroup) => void; options: TaskOptions }) {
  const [open, setOpen] = useState(false)
  const [field, setField] = useState<TaskFilterField>('status')
  const [value, setValue] = useState('')
  const [day, setDay] = useState('')
  const [not, setNot] = useState('is')
  const [error, setError] = useState<string | null>(null)
  const add = useRef<HTMLButtonElement>(null)
  const fieldSelect = useRef<HTMLSelectElement>(null)
  // Opening it puts the focus on the first field.
  useEffect(() => {
    if (open) fieldSelect.current?.focus()
  }, [open])
  const choices = valueChoices(field, options)
  const full = group.clauses.length >= MAX_FILTER_CLAUSES

  const apply = () => {
    const chosen = choices ? value || choices[0]?.value || '' : value.trim()
    const v = field === 'due' && chosen === 'day' ? day : chosen
    const base = SEARCHABLE.includes(field) ? 'contains' : 'is'
    const clause = { field, op: not === 'not' ? negate(base) : base, value: v }
    const parsed = taskFilterGroupSchema.safeParse({ mode: 'all', clauses: [clause] })
    if (!parsed.success) return setError(v ? 'That value cannot be used.' : 'Choose or type a value.')
    onChange({ ...group, clauses: [...group.clauses, parsed.data.clauses[0] as TaskFilterClause] })
    setError(null)
    setValue('')
    setNot('is')
    setOpen(false)
    add.current?.focus()
  }

  return (
    // `display: contents`: Add filter, the form and the chips sit in the toolbar's own row and wrap with it, instead of starting a row of their own.
    <div role="group" aria-label="Task filters" data-testid="task-filter-bar" style={{ display: 'contents' }}>
      <Group gap="xs" align={open ? 'flex-end' : 'center'} style={{ display: 'contents' }}>
        <Button ref={add} variant="default" size="compact-md" aria-expanded={open} disabled={full} data-testid="task-filter-add" onClick={() => setOpen((o) => !o)}>
          Add filter
        </Button>
        {open ? (
          <form
            className="gg-filter-form"
            aria-label="New task filter"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                setOpen(false)
                add.current?.focus()
              }
            }}
            onSubmit={(e) => {
              e.preventDefault()
              apply()
            }}
          >
              <NativeSelect
                ref={fieldSelect}
                label="Field"
                data-testid="task-filter-field"
                value={field}
                onChange={(e) => {
                  setField(e.currentTarget.value as TaskFilterField)
                  setValue('')
                  setError(null)
                }}
                data={TASK_FILTER_FIELDS.map((f) => ({ value: f, label: TASK_FIELD_LABEL[f] }))}
              />
              <NativeSelect
                label="Test"
                data-testid="task-filter-op"
                value={not}
                onChange={(e) => setNot(e.currentTarget.value)}
                data={SEARCHABLE.includes(field) ? [{ value: 'is', label: 'contains' }, { value: 'not', label: 'does not contain' }] : [{ value: 'is', label: 'is' }, { value: 'not', label: 'is not' }]}
              />
              {choices ? (
                <NativeSelect label="Value" data-testid="task-filter-value" value={value || choices[0]?.value || ''} onChange={(e) => setValue(e.currentTarget.value)} data={choices} />
              ) : (
                <TextInput label="Value" description={field === 'text' ? 'Titles and descriptions; 1 or 2 letters search titles only' : undefined} data-testid="task-filter-value" value={value} maxLength={200} onChange={(e) => setValue(e.currentTarget.value)} />
              )}
              {field === 'due' && value === 'day' ? <TextInput label="Day" type="date" data-testid="task-filter-day" value={day} onChange={(e) => setDay(e.currentTarget.value)} /> : null}
              <Button type="submit" data-testid="task-filter-apply">
                Apply
              </Button>
            {error ? (
              <Text size="sm" c="red" role="alert" style={{ flexBasis: '100%' }}>
                {error}
              </Text>
            ) : null}
          </form>
        ) : null}
        {group.clauses.length > 1 ? (
          <SegmentedControl
            size="xs"
            aria-label="Match all or any of the filters"
            data-testid="task-filter-mode"
            value={group.mode}
            onChange={(m) => onChange({ ...group, mode: m === 'any' ? 'any' : 'all' })}
            data={[
              { value: 'all', label: 'Match all' },
              { value: 'any', label: 'Match any' },
            ]}
          />
        ) : null}
        <Group gap={6} role="list" aria-label="Active filters">
          {group.clauses.map((c, i) => {
            const words = describeTaskClause(c, options, OP_LABEL)
            return (
              <span key={`${c.field}:${c.value}:${i}`} role="listitem" data-testid="task-filter-chip" data-field={c.field} data-op={c.op} data-value={c.value} style={{ display: 'inline-flex', alignItems: 'center', gap: 2, border: `1px ${isNegated(c.op) ? 'dashed' : 'solid'} var(--mantine-color-default-border)`, borderRadius: 4, padding: '0 2px 0 8px' }}>
                <Text span size="sm">
                  {words}
                </Text>
                <Tip label={isNegated(c.op) ? 'Turn "not" off for this filter' : 'Reverse this filter: match the tasks it does not match now'}>
                  <Button size="compact-sm" variant="subtle" aria-pressed={isNegated(c.op)} aria-label={`Negate filter: ${words}`} onClick={() => onChange({ ...group, clauses: group.clauses.map((x, k) => (k === i ? { ...x, op: negate(x.op) } : x)) })}>
                    not
                  </Button>
                </Tip>
                <Button
                  size="compact-sm"
                  variant="subtle"
                  data-testid="task-filter-chip-remove"
                  aria-label={`Remove filter: ${words}`}
                  onClick={() => {
                    add.current?.focus()
                    onChange({ ...group, clauses: group.clauses.filter((_, k) => k !== i) })
                  }}
                >
                  Remove
                </Button>
              </span>
            )
          })}
        </Group>
        {group.clauses.length ? (
          <Button size="compact-md" variant="subtle" data-testid="task-filter-clear" onClick={() => onChange({ mode: 'all', clauses: [] })}>
            Clear filters
          </Button>
        ) : null}
        {full ? <Text size="xs">Up to {MAX_FILTER_CLAUSES} filters</Text> : null}
      </Group>
    </div>
  )
}
