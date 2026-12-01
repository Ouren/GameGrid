'use client'

/**
 * The conflict prompt (design rev 7, §3.2): GitHub changed the field since the edit began. Both values
 * are on screen before anything is replaced, and the choice carries the GitHub value that was shown.
 * Nothing is settled by itself.
 */
import { Button, Group, Stack, Text, Title } from '@mantine/core'
import React, { useEffect, useId, useRef, useState } from 'react'

import type { ConflictChoice, SaveAnswer, SideValue, SyncedField } from '@/tasks/sync/screenTypes'

import { fieldName, RACE_NOTE, sideText, WAITING_TEXT } from './writeText'

export type Conflict = Extract<SaveAnswer, { kind: 'conflict' }>

/** A Mantine drawer or dialog closes on Esc before the prompt hears it, unless the focused element carries this. */
const KEEP_ESC = { 'data-mantine-stop-propagation': true } as const

/** One side, whole. Long text scrolls, and can be scrolled from the keyboard. */
function Side({ title, value, field }: { title: string; value: SideValue; field: SyncedField }) {
  return (
    <div>
      <Text size="xs" fw={600}>
        {title}
      </Text>
      <Text {...KEEP_ESC} component="pre" size="sm" tabIndex={0} role="group" aria-label={title} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 180, overflow: 'auto', margin: 0, fontFamily: field === 'body' ? 'var(--mantine-font-family-monospace)' : 'inherit' }}>
        {sideText(value, field)}
      </Text>
    </div>
  )
}

interface Props {
  conflict: Conflict
  /** 'send-mine' opens main's window again; the answer to it may be another conflict. */
  onChoose: (choice: ConflictChoice) => void
  /** The choice being carried out: every button is then greyed and the focus stays. */
  busy?: ConflictChoice['choice'] | null
  time?: (iso: string) => string
}

export function ConflictPrompt({ conflict, onChoose, busy, time }: Props) {
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const { field, element, mine, github, githubBy } = conflict
  const shown = JSON.stringify(github)
  const [seen, setSeen] = useState({ shown, changed: false })
  if (shown !== seen.shown) setSeen({ shown, changed: true })

  // Focus goes to the heading, and back to what opened the prompt when it closes.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const el = box.current
    heading.current?.focus()
    return () => {
      const now = document.activeElement
      if (opener?.isConnected && (!now || now === document.body || el?.contains(now))) opener.focus()
    }
  }, [])
  // A newer GitHub value under the person: back to the top, so they choose against what they read.
  useEffect(() => {
    if (seen.changed) heading.current?.focus()
  }, [seen])

  const button = (choice: ConflictChoice['choice'], label: string, does: string, variant: 'filled' | 'default' | 'subtle') => (
    <Button
      {...KEEP_ESC}
      variant={variant}
      aria-disabled={!!busy || undefined}
      data-disabled={!!busy || undefined}
      aria-describedby={`${id}-${choice}`}
      title={does}
      onClick={() => {
        if (!busy) onChoose({ field, element, choice, seenGithub: github })
      }}
    >
      {label}
      <span id={`${id}-${choice}`} hidden>
        {does}
      </span>
    </Button>
  )

  const who = githubBy ? `Changed on GitHub by @${githubBy.login}, ${time ? time(githubBy.at) : new Date(githubBy.at).toLocaleString()}.` : null

  return (
    <Stack
      gap="xs"
      ref={box}
      role="group"
      aria-labelledby={`${id}-title`}
      data-testid="tw-conflict"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || busy) return
        e.stopPropagation()
        onChoose({ field, element, choice: 'cancel', seenGithub: github })
      }}
    >
      <Title {...KEEP_ESC} order={3} size="h4" id={`${id}-title`} ref={heading} tabIndex={-1}>
        {`${fieldName(field, element)} changed on GitHub`}
      </Title>
      <Text size="sm">Nothing has been sent. Compare the two before you choose.</Text>
      <div role="status">{seen.changed ? <Text size="sm">GitHub changed it again. Read it again before you choose.</Text> : null}</div>
      <Side title="Yours" value={mine} field={field} />
      <Side title="On GitHub now" value={github} field={field} />
      {who ? <Text size="xs">{who}</Text> : null}
      <Text size="xs">{RACE_NOTE}</Text>
      <Group gap="xs">
        {button('send-mine', 'Send mine: continue to confirm…', 'Replaces GitHub’s value, which is kept in the change log.', 'filled')}
        {button('use-github', 'Use GitHub’s', 'The task takes GitHub’s value. Yours is kept in the change log.', 'default')}
        {button('cancel', 'Cancel', 'Nothing changes. Your change stays in the form.', 'subtle')}
      </Group>
      <div role="status">{busy ? <Text size="sm">{busy === 'send-mine' ? WAITING_TEXT : 'Working…'}</Text> : null}</div>
    </Stack>
  )
}
