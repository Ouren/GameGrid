'use client'

import { Button, Group, Stack, Text, TextInput } from '@mantine/core'
import React, { useState } from 'react'

import { setLargeFileLimits } from './auditActions'

export interface SizeLimitRow {
  kind: string
  /** The built-in limit in MB. */
  fallback: number
  /** The project's own limit, or null while the default is used. */
  saved: number | null
}

/** The large-files card's limits, per kind of file in MB. An empty box uses the default. */
export function LargeFileLimits({ projectId, rows }: { projectId: number; rows: SizeLimitRow[] }) {
  const [text, setText] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((r) => [r.kind, r.saved === null ? '' : String(r.saved)])))
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [saving, setSaving] = useState(false)
  const invalid = (v: string) => v.trim() !== '' && !(/^\d+(\.\d+)?$/.test(v.trim()) && Number(v) > 0 && Number(v) <= 10_000_000)

  const save = async () => {
    if (saving) return
    if (rows.some((r) => invalid(text[r.kind] ?? ''))) return setMsg({ text: 'Each limit must be a number above 0, in MB.', bad: true })
    setSaving(true)
    const limits = Object.fromEntries(rows.flatMap((r) => ((text[r.kind] ?? '').trim() ? [[r.kind, Number(text[r.kind])]] : [])))
    const result = await setLargeFileLimits(projectId, limits).catch(() => ({ ok: false as const, error: 'Could not save the limits.' }))
    setSaving(false)
    setMsg(result.ok ? { text: 'Limits saved. Run the audit to use them.', bad: false } : { text: result.error ?? 'Could not save the limits.', bad: true })
  }

  return (
    <details data-testid="large-limits">
      <summary>Size limits</summary>
      <form
        aria-label="Large file limits"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <Stack gap={6} mt="xs">
          <Text size="xs" c="dimmed">
            Files over the limit for their kind are reported. Leave a box empty to use the default. 1 MB here is 1024 &times; 1024 bytes.
          </Text>
          {rows.map((r) => (
            <TextInput
              key={r.kind}
              size="xs"
              inputMode="decimal"
              label={`${r.kind} (MB)`}
              description={`Default ${r.fallback} MB`}
              placeholder={String(r.fallback)}
              data-testid={`large-limit-${r.kind}`}
              value={text[r.kind] ?? ''}
              error={invalid(text[r.kind] ?? '') ? 'A number above 0' : undefined}
              onChange={(e) => {
                const v = e.currentTarget.value
                setText((t) => ({ ...t, [r.kind]: v }))
                setMsg(null)
              }}
            />
          ))}
          <Group gap="xs">
            <Button type="submit" size="compact-md" variant="default" aria-disabled={saving || undefined} data-testid="large-limits-save">
              Save limits
            </Button>
          </Group>
          <Text size="xs" role={msg?.bad ? 'alert' : 'status'} c={msg?.bad ? 'red' : undefined} data-testid="large-limits-message">
            {msg?.text ?? ''}
          </Text>
        </Stack>
      </form>
    </details>
  )
}
