'use client'

/**
 * A replaced description in the task's change log (contract §4.5). When GitHub's text replaced the
 * task's own, task-events keeps the old document: as it was, or `{ truncated: true, doc }` with its
 * start when it was over 64 KB. Shown on request, drawn by the editor from its JSON, never as HTML.
 */
import { Button, Text } from '@mantine/core'
import React, { useState } from 'react'

import { RichTextView } from '@/components/app/RichTextEditor'

import { oldDescriptionOf } from './githubTasksView'

export function ReplacedDescription({ from }: { from: unknown }) {
  const [open, setOpen] = useState(false)
  const old = oldDescriptionOf(from)
  if (!old) return null
  return (
    <div data-testid="task-log-old-description">
      <Button type="button" size="compact-xs" variant="subtle" aria-expanded={open} data-testid="task-log-old-toggle" onClick={() => setOpen(!open)}>
        {open ? 'Hide the old description' : 'Show the old description'}
      </Button>
      {open ? (
        <div style={{ borderLeft: '3px solid var(--mantine-color-default-border)', paddingLeft: 8, marginTop: 4 }}>
          {old.truncated ? (
            <Text size="xs" c="dimmed" data-testid="task-log-old-truncated">
              It was over 64 KB: only its start was kept.
            </Text>
          ) : null}
          <RichTextView doc={old.doc} testId="task-log-old-body" />
        </div>
      ) : null}
    </div>
  )
}
