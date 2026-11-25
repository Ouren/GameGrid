'use client'

import { Button, Text } from '@mantine/core'
import React, { useState } from 'react'

/** Copies a text and says whether it worked. */
export function CopyText({ text, label = 'Copy', testId = 'copy-text', ariaLabel }: { text: string; label?: string; testId?: string; ariaLabel?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
      <Button
        size="compact-sm"
        variant="default"
        data-testid={testId}
        aria-label={ariaLabel}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            setState('copied')
          } catch {
            setState('failed')
          }
        }}
      >
        {label}
      </Button>
      <Text span size="xs" role="status">
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy: select the name instead' : ''}
      </Text>
    </span>
  )
}
