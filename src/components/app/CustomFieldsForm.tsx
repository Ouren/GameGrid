'use client'

import { NativeSelect, Stack, Text, TextInput } from '@mantine/core'
import React from 'react'

export interface FieldDef {
  key: string
  label: string
  type: 'text' | 'number' | 'boolean' | 'select' | 'date' | 'url'
  options?: string[] | null
  required?: boolean | null
}

export type CustomValues = Record<string, unknown>

/**
 * The custom fields to send on save: the typed values, `null` for a value the user cleared (so it is
 * removed), and nothing for fields that were and still are empty. Returns undefined when there are no
 * definitions, so a save that has no custom fields never sends any (a required field only blocks saves
 * that send custom fields).
 */
export function customFieldsToSend(defs: FieldDef[], initial: CustomValues | null | undefined, values: CustomValues): CustomValues | undefined {
  if (defs.length === 0) return undefined
  const out: CustomValues = {}
  for (const d of defs) {
    const v = values[d.key]
    const empty = v === undefined || v === null || v === ''
    if (!empty) out[d.key] = v
    else if (initial && initial[d.key] !== undefined && initial[d.key] !== null) out[d.key] = null
  }
  return out
}

const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/

/**
 * What a number input's text stands for: a number, nothing, or (when it is not a number yet, or never
 * will be) the text itself, so the server refuses it with "Must be a number." and nothing is cleared silently.
 */
export function parseNumberText(text: string): number | string | undefined {
  const t = text.trim()
  if (!t) return undefined
  const n = Number(t)
  return DECIMAL.test(t) && Number.isFinite(n) ? n : t
}

const asText = (v: unknown) => (v === null || v === undefined ? '' : String(v))

/** Keeps exactly what was typed ("1.0", "2.50") and only hands the parsed value up. */
function NumberField({ value, onValue, ...props }: Omit<React.ComponentProps<typeof TextInput>, 'value' | 'onChange'> & { value: unknown; onValue: (v: number | string | undefined) => void }) {
  const [text, setText] = React.useState(() => asText(value))
  const [seen, setSeen] = React.useState(value)
  // Resync only when the incoming value itself changes (a reset, another record). Comparing text with value on
  // every render would never settle for a stored value of another type, such as "24" left from a text field.
  if (!Object.is(seen, value)) {
    setSeen(value)
    if (!Object.is(parseNumberText(text), value ?? undefined)) setText(asText(value))
  }
  return (
    <TextInput
      {...props}
      type="text"
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        const s = e.currentTarget.value
        setText(s)
        onValue(parseNumberText(s))
      }}
    />
  )
}

/** Inputs for an entity's custom fields, with the server's message under each one. */
export function CustomFieldsForm({ defs, values, onChange, errors = {}, idPrefix = 'cf' }: { defs: FieldDef[]; values: CustomValues; onChange: (next: CustomValues) => void; errors?: Record<string, string>; idPrefix?: string }) {
  if (defs.length === 0) return null
  const set = (key: string, v: unknown) => {
    const next = { ...values }
    if (v === undefined || v === '') delete next[key]
    else next[key] = v
    onChange(next)
  }
  return (
    <Stack gap="xs" data-testid={`${idPrefix}-fields`} role="group" aria-label="Custom fields">
      {defs.map((d) => {
        const err = errors[d.key]
        const id = `${idPrefix}-${d.key}`
        const common = {
          'data-testid': id,
          error: err ? (
            <span data-testid={`${idPrefix}-error-${d.key}`} role="alert">
              {err}
            </span>
          ) : undefined,
          required: Boolean(d.required),
        }
        const v = values[d.key]
        switch (d.type) {
          case 'boolean':
            return (
              <div key={d.key}>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="checkbox" data-testid={id} checked={v === true} aria-invalid={err ? true : undefined} aria-describedby={err ? `${id}-err` : undefined} onChange={(e) => set(d.key, e.currentTarget.checked)} />
                  <span>
                    {d.label}
                    {d.required ? ' (required)' : ''}
                  </span>
                </label>
                {err ? (
                  <Text size="xs" c="red" id={`${id}-err`} role="alert" data-testid={`${idPrefix}-error-${d.key}`}>
                    {err}
                  </Text>
                ) : null}
              </div>
            )
          case 'select':
            return (
              <NativeSelect
                key={d.key}
                label={d.label}
                {...common}
                value={typeof v === 'string' ? v : ''}
                onChange={(e) => set(d.key, e.currentTarget.value || undefined)}
                data={[{ value: '', label: d.required ? 'Choose…' : '(none)' }, ...(d.options ?? []).map((o) => ({ value: o, label: o }))]}
              />
            )
          case 'number':
            return <NumberField key={d.key} label={d.label} {...common} value={v} onValue={(next) => set(d.key, next)} />
          case 'date':
            return <TextInput key={d.key} label={d.label} type="date" {...common} value={typeof v === 'string' ? v.slice(0, 10) : ''} onChange={(e) => set(d.key, e.currentTarget.value || undefined)} />
          case 'url':
            return <TextInput key={d.key} label={d.label} type="url" placeholder="https://" {...common} value={typeof v === 'string' ? v : ''} onChange={(e) => set(d.key, e.currentTarget.value || undefined)} />
          default:
            return <TextInput key={d.key} label={d.label} {...common} value={typeof v === 'string' ? v : ''} onChange={(e) => set(d.key, e.currentTarget.value || undefined)} />
        }
      })}
    </Stack>
  )
}
