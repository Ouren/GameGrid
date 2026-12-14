'use client'

import { Button, Checkbox, NativeSelect, TextInput } from '@mantine/core'
import React, { useRef, useState } from 'react'

import { FIELD_LABEL, FILTER_FIELDS, NAMING_FILTER_VALUES, OP_LABEL, PUBLISHED_FILTER_VALUES, REVIEW_FILTER_VALUES, negate, opsFor } from '@/prefs/filterState'
import { MAX_FILTER_CLAUSES as MAX_CLAUSES } from '@/model/filterSchema'
import type { FilterClause, FilterField, FilterGroup, FilterOp } from '@/prefs/filterState'

import { FilterBarBase } from './FilterBarBase'
import { Hint } from './PageHeader'

/** Allowed values for the fields that only take a fixed list. */
const FIXED: Partial<Record<FilterField, readonly string[]>> = { review: REVIEW_FILTER_VALUES, published: PUBLISHED_FILTER_VALUES, naming: NAMING_FILTER_VALUES }

const nice = (v: string) => v.replace(/-/g, ' ')

/** The derived tag File IO's linker puts on an export that is older than its source (top5 contract §4). */
const STALE_VALUE = 'stale-export'

interface QuickFilterDef {
  testId: string
  label: string
  clause: FilterClause
  title: string
}

const QUICK_FILTERS: readonly QuickFilterDef[] = [
  {
    testId: 'filter-stale',
    label: 'Stale exports',
    clause: { field: 'tag', op: 'is', value: STALE_VALUE },
    title: 'Exports that are older than a file they were made from',
  },
  {
    testId: 'filter-needs-changes',
    label: 'Needs changes',
    clause: { field: 'review', op: 'is', value: 'needs-changes' },
    title: 'Files whose latest version needs changes',
  },
  {
    testId: 'filter-pending',
    label: 'Unreviewed',
    clause: { field: 'review', op: 'is', value: 'pending' },
    title: 'Files whose latest version is pending review',
  },
  {
    testId: 'filter-naming-fail',
    label: 'Naming fails',
    clause: { field: 'naming', op: 'is', value: 'fail' },
    title: 'Files that fail a project naming rule',
  },
  {
    testId: 'filter-audio',
    label: 'Audio',
    clause: { field: 'type', op: 'is', value: 'audio' },
    title: 'Audio files',
  },
]

const sameClause = (a: FilterClause, b: FilterClause) => a.field === b.field && a.op === b.op && a.value === b.value

/**
 * Chip text. Files in no version match "review is not X" and "published is not X" and never match
 * "is", so the wording says so instead of leaving it to be guessed.
 */
function describe(c: FilterClause): string {
  const not = c.op === 'is-not'
  if (c.field === 'review') {
    if (c.value === 'none') return not ? 'Review: in a version' : 'Review: not in any version'
    return not ? `Review is not ${nice(c.value)} (includes files in no version)` : `Review is ${nice(c.value)}`
  }
  if (c.field === 'naming') {
    const words: Record<string, string> = { pass: 'passes', fail: 'fails (any severity)', error: 'fails with an error', warning: 'fails with a warning', 'not-covered': 'has no rule' }
    return `Naming ${not ? 'does not match: ' : ''}${words[c.value] ?? c.value}`
  }
  if (c.field === 'published') {
    if (c.value === 'yes') return not ? 'Not published (includes files in no version)' : 'Published'
    return not ? 'Not changed since publish (includes never published)' : 'Changed since publish'
  }
  return `${FIELD_LABEL[c.field]} ${OP_LABEL[c.op]} ${c.value}`
}

/**
 * Stacked filters (contract §2): removable chips, an all/any switch, a "not" toggle per chip. The
 * parent keeps the group in the URL. Everything here is reachable and operable by keyboard.
 */
export function FilterBar({ group, onChange, ignored = 0, idPrefix = '' }: { group: FilterGroup; onChange: (next: FilterGroup) => void; ignored?: number; idPrefix?: string }) {
  const t = (name: string) => `${idPrefix}${name}`
  const [open, setOpen] = useState(false)
  const [field, setField] = useState<FilterField>('tag')
  const [op, setOp] = useState<'is' | 'contains'>('is')
  const [not, setNot] = useState(false)
  const [value, setValue] = useState('')
  const addButton = useRef<HTMLButtonElement>(null)
  const fieldSelect = useRef<HTMLSelectElement>(null)

  const fixed = FIXED[field]
  const allowed = opsFor(field)
  const canContains = allowed.includes('contains')
  const full = group.clauses.length >= MAX_CLAUSES

  const apply = () => {
    const v = (fixed ? value || fixed[0] : value).trim()
    if (!v) return
    const base: 'is' | 'contains' = canContains ? op : 'is'
    const finalOp: FilterOp = not ? negate(base) : base
    onChange({ ...group, clauses: [...group.clauses, { field, op: finalOp, value: v }] })
    setValue('')
    setNot(false)
    setOpen(false)
  }

  return (
    <FilterBarBase
      group={group}
      onChange={onChange}
      testIdPrefix={idPrefix}
      ariaLabel="Filters"
      addButtonSize="compact-sm"
      maxClauses={MAX_CLAUSES}
      ignored={ignored}
      open={open}
      setOpen={setOpen}
      addButtonRef={addButton}
      fieldSelectRef={fieldSelect}
      describeClause={describe}
      showNotPrefix
      hasNegateButtonTestId
      announceCount
      renderForm={() => (
        <form
          className="gg-filter-form"
          aria-label="New filter"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              setOpen(false)
              addButton.current?.focus()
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
            data-testid={t('filter-field')}
            value={field}
            onChange={(e) => {
              const f = e.currentTarget.value as FilterField
              setField(f)
              setValue('')
              if (!opsFor(f).includes('contains')) setOp('is')
            }}
            data={FILTER_FIELDS.map((f) => ({ value: f, label: FIELD_LABEL[f] }))}
          />
          <NativeSelect label="Test" data-testid={t('filter-op')} value={canContains ? op : 'is'} disabled={!canContains} onChange={(e) => setOp(e.currentTarget.value as 'is' | 'contains')} data={[{ value: 'is', label: 'is' }, ...(canContains ? [{ value: 'contains', label: 'contains' }] : [])]} />
          {fixed ? (
            <NativeSelect label="Value" data-testid={t('filter-value')} value={value || fixed[0]} onChange={(e) => setValue(e.currentTarget.value)} data={[...fixed]} />
          ) : (
            <TextInput label="Value" data-testid={t('filter-value')} value={value} onChange={(e) => setValue(e.currentTarget.value)} maxLength={200} />
          )}
          <Checkbox label="Not" data-testid={t('filter-not')} checked={not} onChange={(e) => setNot(e.currentTarget.checked)} />
          <Button type="submit" data-testid={t('filter-apply')} disabled={!fixed && !value.trim()}>
            Apply
          </Button>
          {field === 'published' ? (
            <div style={{ flexBasis: '100%' }}>
              <Hint>Published means a file was published from a version. Changed since publish means that file&rsquo;s contents now differ, or it is missing.</Hint>
            </div>
          ) : null}
        </form>
      )}
      leadingControls={
        <>
          {QUICK_FILTERS.map((qf) => {
            const active = group.clauses.some((c) => sameClause(c, qf.clause))
            const disabled = !active && (full || (group.mode === 'any' && group.clauses.length > 1))
            return (
              <Button
                key={qf.testId}
                variant="default"
                size="compact-sm"
                data-testid={t(qf.testId)}
                aria-pressed={active}
                disabled={disabled}
                title={group.mode === 'any' && group.clauses.length > 1 && !active ? `Switch to Match all to narrow the list to ${qf.label.toLowerCase()}` : qf.title}
                onClick={() =>
                  onChange({
                    ...group,
                    clauses: active ? group.clauses.filter((c) => !sameClause(c, qf.clause)) : [...group.clauses, qf.clause],
                    ...(active ? {} : { mode: 'all' as const }),
                  })
                }
              >
                {active ? '✓ ' : ''}
                {qf.label}
              </Button>
            )
          })}
        </>
      }
    />
  )
}
