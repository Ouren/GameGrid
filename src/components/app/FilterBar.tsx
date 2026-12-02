'use client'

import { Button, Checkbox, Group, NativeSelect, SegmentedControl, Text, TextInput } from '@mantine/core'
import React, { useEffect, useRef, useState } from 'react'

import { FIELD_LABEL, FILTER_FIELDS, NAMING_FILTER_VALUES, OP_LABEL, PUBLISHED_FILTER_VALUES, REVIEW_FILTER_VALUES, isNegated, negate, opsFor } from '@/prefs/filterState'
import { MAX_FILTER_CLAUSES as MAX_CLAUSES } from '@/model/filterSchema'
import type { FilterClause, FilterField, FilterGroup, FilterOp } from '@/prefs/filterState'

import { Hint } from './PageHeader'
import { Tip } from './Tip'

/** Allowed values for the fields that only take a fixed list. */
const FIXED: Partial<Record<FilterField, readonly string[]>> = { review: REVIEW_FILTER_VALUES, published: PUBLISHED_FILTER_VALUES, naming: NAMING_FILTER_VALUES }

const nice = (v: string) => v.replace(/-/g, ' ')

/** The derived tag File IO's linker puts on an export that is older than its source (top5 contract §4). */
const STALE_VALUE = 'stale-export'
const isStaleClause = (c: FilterClause) => c.field === 'tag' && c.op === 'is' && c.value === STALE_VALUE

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
  // Opening it puts the focus on the first field.
  useEffect(() => {
    if (open) fieldSelect.current?.focus()
  }, [open])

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
  const update = (i: number, patch: Partial<FilterClause>) => onChange({ ...group, clauses: group.clauses.map((c, k) => (k === i ? { ...c, ...patch } : c)) })

  return (
    <div data-testid={t('filter-bar')} role="group" aria-label="Filters">
      <Group gap="xs" align={open ? 'flex-end' : 'center'}>
        <Button ref={addButton} variant="default" size="compact-sm" onClick={() => setOpen((v) => !v)} aria-expanded={open} disabled={full} data-testid={t('filter-add')}>
          Add filter
        </Button>
        {open ? (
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
            {field === 'published' ? <div style={{ flexBasis: '100%' }}><Hint>Published means a file was published from a version. Changed since publish means that file&rsquo;s contents now differ, or it is missing.</Hint></div> : null}
          </form>
        ) : null}
        <Button
          variant="default"
          size="compact-sm"
          data-testid={t('filter-stale')}
          aria-pressed={group.clauses.some(isStaleClause)}
          disabled={!group.clauses.some(isStaleClause) && (full || (group.mode === 'any' && group.clauses.length > 1))}
          title={group.mode === 'any' && group.clauses.length > 1 && !group.clauses.some(isStaleClause) ? 'Switch to Match all to narrow the list to stale exports' : 'Exports that are older than a file they were made from'}
          onClick={() => onChange({ ...group, clauses: group.clauses.some(isStaleClause) ? group.clauses.filter((c) => !isStaleClause(c)) : [...group.clauses, { field: 'tag', op: 'is', value: STALE_VALUE }], ...(group.clauses.some(isStaleClause) ? {} : { mode: 'all' as const }) })}
        >
          {group.clauses.some(isStaleClause) ? '✓ ' : ''}Stale exports
        </Button>
        {group.clauses.length > 1 ? (
          <SegmentedControl
            size="xs"
            aria-label="Match all or any of the filters"
            data-testid={t('filter-mode')}
            data-mode={group.mode}
            value={group.mode}
            onChange={(m) => onChange({ ...group, mode: m === 'any' ? 'any' : 'all' })}
            data={[
              { value: 'all', label: 'Match all' },
              { value: 'any', label: 'Match any' },
            ]}
          />
        ) : null}
        <Group gap={6} role="list" aria-label="Active filters">
          {group.clauses.map((c, i) => (
            <span
              key={`${c.field}:${c.op}:${c.value}:${i}`}
              role="listitem"
              data-testid={t('filter-chip')}
              data-field={c.field}
              data-op={c.op}
              data-value={c.value}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 2, border: `1px ${isNegated(c.op) ? 'dashed' : 'solid'} var(--mantine-color-default-border)`, borderRadius: 4, padding: '0 2px 0 8px' }}
            >
              <Text span size="sm">
                {isNegated(c.op) ? <strong>not </strong> : null}
                {describe(c)}
              </Text>
              <Tip label="Reverse this filter">
                <Button size="compact-sm" variant="subtle" data-testid={t('filter-chip-not')} aria-pressed={isNegated(c.op)} aria-label={`Negate filter: ${describe(c)}`} onClick={() => update(i, { op: negate(c.op) })}>
                  not
                </Button>
              </Tip>
              <Button size="compact-sm" variant="subtle" data-testid={t('filter-chip-remove')} aria-label={`Remove filter: ${describe(c)}`} onClick={() => onChange({ ...group, clauses: group.clauses.filter((_, k) => k !== i) })}>
                Remove
              </Button>
            </span>
          ))}
        </Group>
        {group.clauses.length > 0 ? (
          <Button size="compact-sm" variant="subtle" onClick={() => onChange({ ...group, clauses: [] })} data-testid={t('filter-clear')}>
            Clear filters
          </Button>
        ) : null}
        {full ? (
          <Text size="xs" data-testid={t('filter-limit-hint')}>
            Up to {MAX_CLAUSES} filters
          </Text>
        ) : null}
        {ignored > 0 ? (
          <Text size="xs" role="status" data-testid={t('filter-ignored-note')}>
            {ignored} filter{ignored === 1 ? '' : 's'} in this link {ignored === 1 ? 'was' : 'were'} not valid or over the limit of {MAX_CLAUSES}, so {ignored === 1 ? 'it was' : 'they were'} left out.
          </Text>
        ) : null}
      </Group>

      <Text size="xs" role="status" aria-live="polite" style={{ position: 'absolute', left: -9999 }}>
        {group.clauses.length} filter{group.clauses.length === 1 ? '' : 's'} active
      </Text>
    </div>
  )
}
