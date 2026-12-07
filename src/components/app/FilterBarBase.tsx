'use client'

import { Button, Group, SegmentedControl, Text } from '@mantine/core'
import React, { useEffect } from 'react'

import { MAX_FILTER_CLAUSES } from '@/model/filterSchema'
import { isNegated, negate, type ScopedFilterClause, type ScopedFilterGroup } from '@/prefs/filterState'

import { Tip } from './Tip'

export interface FilterBarBaseProps<C extends ScopedFilterClause> {
  group: ScopedFilterGroup<C>
  onChange: (next: ScopedFilterGroup<C>) => void
  testIdPrefix?: string
  ariaLabel: string
  activeListLabel?: string
  addButtonSize?: 'compact-sm' | 'compact-md'
  inlineContents?: boolean
  maxClauses?: number
  ignored?: number
  open: boolean
  setOpen: React.Dispatch<React.SetStateAction<boolean>>
  addButtonRef: React.RefObject<HTMLButtonElement | null>
  fieldSelectRef?: React.RefObject<HTMLSelectElement | null>
  describeClause: (c: C) => string
  negateTip?: (c: C) => string
  showNotPrefix?: boolean
  hasNegateButtonTestId?: boolean
  onRemoveFocusAdd?: boolean
  renderForm: () => React.ReactNode
  leadingControls?: React.ReactNode
  trailingControls?: React.ReactNode
  announceCount?: boolean
}

/** Shared accessible stacked-filter bar parameterized by `testIdPrefix` (`''` for files, `'task-'` for tasks, etc.). */
export function FilterBarBase<C extends ScopedFilterClause>({
  group,
  onChange,
  testIdPrefix = '',
  ariaLabel,
  activeListLabel = 'Active filters',
  addButtonSize = 'compact-sm',
  inlineContents = false,
  maxClauses = MAX_FILTER_CLAUSES,
  ignored = 0,
  open,
  setOpen,
  addButtonRef,
  fieldSelectRef,
  describeClause,
  negateTip = () => 'Reverse this filter',
  showNotPrefix = true,
  hasNegateButtonTestId = true,
  onRemoveFocusAdd = false,
  renderForm,
  leadingControls,
  trailingControls,
  announceCount = false,
}: FilterBarBaseProps<C>) {
  const t = (name: string) => `${testIdPrefix}${name}`
  const full = group.clauses.length >= maxClauses

  useEffect(() => {
    if (open) fieldSelectRef?.current?.focus()
  }, [open, fieldSelectRef])

  const updateClause = (i: number, op: C['op']) => {
    onChange({
      ...group,
      clauses: group.clauses.map((c, k) => (k === i ? ({ ...c, op } as C) : c)),
    })
  }

  return (
    <div
      data-testid={t('filter-bar')}
      role="group"
      aria-label={ariaLabel}
      style={inlineContents ? { display: 'contents' } : undefined}
    >
      <Group
        gap="xs"
        align={open ? 'flex-end' : 'center'}
        style={inlineContents ? { display: 'contents' } : undefined}
      >
        <Button
          ref={addButtonRef}
          variant="default"
          size={addButtonSize}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          disabled={full}
          data-testid={t('filter-add')}
        >
          Add filter
        </Button>
        {open ? renderForm() : null}
        {leadingControls}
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
        <Group gap={6} role="list" aria-label={activeListLabel}>
          {group.clauses.map((c, i) => {
            const text = describeClause(c)
            const negated = isNegated(c.op as never)
            return (
              <span
                key={`${c.field}:${c.op}:${c.value}:${i}`}
                role="listitem"
                data-testid={t('filter-chip')}
                data-field={c.field}
                data-op={c.op}
                data-value={c.value}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 2,
                  border: `1px ${negated ? 'dashed' : 'solid'} var(--mantine-color-default-border)`,
                  borderRadius: 4,
                  padding: '0 2px 0 8px',
                }}
              >
                <Text span size="sm">
                  {showNotPrefix && negated ? <strong>not </strong> : null}
                  {text}
                </Text>
                <Tip label={negateTip(c)}>
                  <Button
                    size="compact-sm"
                    variant="subtle"
                    data-testid={hasNegateButtonTestId ? t('filter-chip-not') : undefined}
                    aria-pressed={negated}
                    aria-label={`Negate filter: ${text}`}
                    onClick={() => updateClause(i, negate(c.op as never))}
                  >
                    not
                  </Button>
                </Tip>
                <Button
                  size="compact-sm"
                  variant="subtle"
                  data-testid={t('filter-chip-remove')}
                  aria-label={`Remove filter: ${text}`}
                  onClick={() => {
                    if (onRemoveFocusAdd) addButtonRef.current?.focus()
                    onChange({ ...group, clauses: group.clauses.filter((_, k) => k !== i) })
                  }}
                >
                  Remove
                </Button>
              </span>
            )
          })}
        </Group>
        {group.clauses.length > 0 ? (
          <Button
            size={addButtonSize}
            variant="subtle"
            onClick={() => onChange({ ...group, clauses: [] })}
            data-testid={t('filter-clear')}
          >
            Clear filters
          </Button>
        ) : null}
        {full ? (
          <Text size="xs" data-testid={t('filter-limit-hint')}>
            Up to {maxClauses} filters
          </Text>
        ) : null}
        {ignored > 0 ? (
          <Text size="xs" role="status" data-testid={t('filter-ignored-note')}>
            {ignored} filter{ignored === 1 ? '' : 's'} in this link {ignored === 1 ? 'was' : 'were'} not valid or over the
            limit of {maxClauses}, so {ignored === 1 ? 'it was' : 'they were'} left out.
          </Text>
        ) : null}
        {trailingControls}
      </Group>

      {announceCount ? (
        <Text size="xs" role="status" aria-live="polite" style={{ position: 'absolute', left: -9999 }}>
          {group.clauses.length} filter{group.clauses.length === 1 ? '' : 's'} active
        </Text>
      ) : null}
    </div>
  )
}
