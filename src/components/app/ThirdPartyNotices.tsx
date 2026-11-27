'use client'

import { Button, Group, Stack, Text } from '@mantine/core'
import React, { useEffect, useId, useRef, useState } from 'react'

import { loadNotices, type Notices } from './loadNotices'

type State = { kind: 'idle' } | { kind: 'loading' } | Notices

const MESSAGES = {
  loading: 'Loading the notices…',
  ok: 'Notices loaded.',
  missing: 'The notices are not available. They are made when GameGrid is packaged, so a development copy has none.',
  failed: 'Could not read the notices.',
}

/** Settings > Credits: the license notices that ship with the app, read only when asked for. */
export function ThirdPartyNotices() {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<State>({ kind: 'idle' })
  const request = useRef<AbortController | null>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const boxId = useId()

  useEffect(() => () => request.current?.abort(), [])

  const load = async () => {
    request.current?.abort()
    const abort = new AbortController()
    request.current = abort
    setState({ kind: 'loading' })
    const result = await loadNotices((url, init) => fetch(url, init), abort.signal)
    if (!abort.signal.aborted) setState(result)
  }

  const retry = state.kind === 'missing' || state.kind === 'failed'

  // Text already read is kept; a failure is asked again.
  const toggle = () => {
    setOpen(!open)
    if (!open && (state.kind === 'idle' || retry)) void load()
  }

  return (
    <Stack gap="xs" mt="sm" align="flex-start">
      <Text size="sm" maw={560}>
        GameGrid is built with open-source software by other people.
      </Text>
      <Button ref={toggleRef} variant="default" size="compact-md" data-testid="notices-toggle" aria-expanded={open} aria-controls={boxId} onClick={toggle}>
        {open ? 'Hide third-party notices' : 'Show third-party notices'}
      </Button>
      {/* Always in the page, so that a screen reader hears each change. */}
      <Text size="sm" role="status" data-testid="notices-status" className={state.kind === 'ok' ? 'gg-sr' : undefined}>
        {open && state.kind !== 'idle' ? MESSAGES[state.kind] : ''}
      </Text>
      <div id={boxId} hidden={!open} style={{ alignSelf: 'stretch', minWidth: 0 }}>
        {retry ? (
          <Group mt="xs">
            <Button
              variant="default"
              size="compact-md"
              onClick={() => {
                // This button goes while loading: focus stays on the one above.
                toggleRef.current?.focus()
                void load()
              }}
            >
              Try again
            </Button>
          </Group>
        ) : null}
        {state.kind === 'ok' ? (
          <pre
            data-testid="notices-text"
            tabIndex={0}
            role="region"
            aria-label="Third-party license notices"
            style={{ height: 360, overflow: 'auto', margin: 0, padding: '8px 12px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12, border: '1px solid var(--mantine-color-default-border)', borderRadius: 4 }}
          >
            {state.text}
          </pre>
        ) : null}
      </div>
    </Stack>
  )
}
