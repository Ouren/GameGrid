'use client'

import { Button, Checkbox, Group, Text } from '@mantine/core'
import React, { useState, useTransition } from 'react'

import { exportSummary } from './reviewActions'
import { Tip } from './Tip'

/** "Export summary" for the versions in the current view. Builds the Markdown on the server and downloads it here. */
export function ExportSummary({ review, q }: { review?: string; q?: string }) {
  const [history, setHistory] = useState(true)
  const [notes, setNotes] = useState(true)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [pending, start] = useTransition()

  const run = () =>
    start(async () => {
      setMsg(null)
      const r = await exportSummary({ review, q, includeHistory: history, includeNotes: notes })
      if (!r.ok) return setMsg({ text: r.error, bad: true })
      const url = URL.createObjectURL(new Blob([r.markdown], { type: 'text/markdown;charset=utf-8' }))
      const a = document.createElement('a')
      a.href = url
      a.download = r.filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      setMsg({ text: `Downloaded ${r.filename} (${r.count} version${r.count === 1 ? '' : 's'}).`, bad: false })
    })

  return (
    <div data-testid="export-summary">
      <Group gap="sm" align="center">
        <Tip label="Downloads a Markdown report of every version that matches the applied filter, including published outputs.">
          <Button variant="default" loading={pending} onClick={run} data-testid="export-summary-button">
            Export summary
          </Button>
        </Tip>
        <Checkbox size="xs" label="Include history" checked={history} onChange={(e) => setHistory(e.currentTarget.checked)} data-testid="export-include-history" />
        <Checkbox size="xs" label="Include notes" checked={notes} onChange={(e) => setNotes(e.currentTarget.checked)} data-testid="export-include-notes" />
      </Group>
      {msg ? (
        <Text size="sm" c={msg.bad ? 'red' : undefined} role={msg.bad ? 'alert' : 'status'} data-testid="export-message">
          {msg.text}
        </Text>
      ) : null}
    </div>
  )
}
