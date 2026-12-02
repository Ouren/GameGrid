'use client'

import { Checkbox, Group, Text } from '@mantine/core'
import React from 'react'

import { Hint } from './PageHeader'
import type { Named } from './taskDetailView'
import { safeColor } from './tasksView'

/** A fieldset of tick boxes (assignees, labels): shared by the task page and the New task form. */
export function Checks({ legend, items, chosen, onChange, testId, color, emptyHint, disabled, footer }: { footer?: React.ReactNode; emptyHint?: React.ReactNode; legend: string; items: (Named & { color?: string })[]; chosen: number[]; onChange: (next: number[]) => void; testId: string; color?: boolean; disabled?: boolean }) {
  return (
    <fieldset data-testid={testId} disabled={disabled} style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 4, padding: '4px 8px', margin: 0 }}>
      <legend style={{ fontSize: 14, fontWeight: 500 }}>{legend}</legend>
      {items.length ? (
        <Group gap="sm" style={{ maxHeight: 140, overflowY: 'auto' }}>
          {items.map((i) => (
            <Checkbox
              key={i.id}
              label={
                <>
                  {color ? <span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, marginRight: 4, background: safeColor(i.color) ?? 'transparent', border: '1px solid var(--mantine-color-default-border)' }} /> : null}
                  {i.name}
                </>
              }
              checked={chosen.includes(i.id)}
              onChange={(e) => onChange(e.currentTarget.checked ? [...chosen, i.id] : chosen.filter((x) => x !== i.id))}
            />
          ))}
        </Group>
      ) : (
        <>
          <Text size="sm">None yet.</Text>
          {emptyHint ? <Hint>{emptyHint}</Hint> : null}
        </>
      )}
      {footer}
    </fieldset>
  )
}
