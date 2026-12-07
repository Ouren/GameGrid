'use client'

import { Button, NativeSelect, Text, TextInput } from '@mantine/core'
import React, { useRef, useState } from 'react'

import { MAX_FILTER_CLAUSES } from '@/model/filterSchema'
import { OP_LABEL, TASK_FIELD_LABEL, TASK_FILTER_FIELDS, isNegated, negate, taskFilterGroupSchema } from '@/prefs/filterState'
import type { TaskFilterClause, TaskFilterField, TaskFilterGroup } from '@/prefs/filterState'

import { FilterBarBase } from './FilterBarBase'
import { describeTaskClause, valueChoices } from './taskQueryView'
import type { TaskOptions } from './taskDetailView'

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
  const choices = valueChoices(field, options)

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
    <FilterBarBase
      group={group}
      onChange={onChange}
      testIdPrefix="task-"
      ariaLabel="Task filters"
      addButtonSize="compact-md"
      inlineContents
      maxClauses={MAX_FILTER_CLAUSES}
      open={open}
      setOpen={setOpen}
      addButtonRef={add}
      fieldSelectRef={fieldSelect}
      describeClause={(c) => describeTaskClause(c, options, OP_LABEL)}
      negateTip={(c) =>
        isNegated(c.op)
          ? 'Turn "not" off for this filter'
          : 'Reverse this filter: match the tasks it does not match now'
      }
      showNotPrefix={false}
      hasNegateButtonTestId={false}
      onRemoveFocusAdd
      renderForm={() => (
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
      )}
    />
  )
}
