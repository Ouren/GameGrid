'use client'

/**
 * The small pieces of the two-way screens (UX §0, §1c, §3): a sync state as an icon and a word, the
 * one line under a field with its actions, and the connection's banner. What they say is decided in
 * twoWayView.ts. None of them has a live region of its own: the section around them has one.
 */
import { Alert, Badge, Button, Group, Text } from '@mantine/core'
import React, { useEffect, useId, useRef, useState } from 'react'

import { GameIcon, type GameIconName } from '@/components/app/GameIcon'
import type { ConnectionBanner, ScreenState } from '@/tasks/sync/screenTypes'

import { connectionText, STATE_LABEL, type ActionId, type Said } from './twoWayView'

const ICON: Record<ScreenState, GameIconName> = {
  missing: 'help',
  moved: 'axes',
  choice: 'compare',
  check: 'audit',
  'not-sent': 'milestone',
  'not-applied': 'milestone',
  held: 'pause',
  sending: 'play',
  waiting: 'history',
  kept: 'version',
  synced: 'health',
}

/** States that went wrong or wait for an answer stand out in colour as well; the word always says it. */
const ATTENTION: ReadonlySet<ScreenState> = new Set(['missing', 'moved', 'choice', 'check', 'not-sent', 'not-applied'])

export function SyncBadge({ state, testId }: { state: ScreenState; testId?: string }) {
  return (
    <Badge variant="outline" color={ATTENTION.has(state) ? 'orange' : 'gray'} leftSection={<GameIcon name={ICON[state]} size={12} />} data-testid={testId} data-state={state} style={{ textTransform: 'none', flex: 'none' }}>
      {STATE_LABEL[state]}
    </Badge>
  )
}

interface LineProps {
  /** What the field is called, for the actions' accessible names. */
  name: string
  said: Said
  onAction: (action: ActionId, rowKey?: string) => void
  /** The action running now: every button of the line is then greyed, and keeps the focus. */
  busy?: ActionId | null
  /** So that a link can move the focus here, and a field can be described by it. */
  id?: string
}

/**
 * Calls `left` when a blur is the person leaving `e.currentTarget`: for another control, or for blank
 * space. A control that new data removed is not the person leaving. (Where the blur names no new
 * target, that is only known a moment later: a removed control is no longer on the page, and one that
 * kept the focus, as when the window loses it, is still the active element.)
 */
export function whenLeft(e: React.FocusEvent<HTMLElement>, left: () => void): void {
  const to = e.relatedTarget as Node | null
  if (to) {
    if (!e.currentTarget.contains(to)) left()
    return
  }
  const from = e.target as HTMLElement
  queueMicrotask(() => {
    if (from.isConnected && document.activeElement !== from) left()
  })
}

/** The one line under a field that isn't Synced (UX §3). Renders nothing when it is. */
export function SyncLine({ name, said, onAction, busy, id }: LineProps) {
  const own = useId()
  const lineId = `${id ?? own}-text`
  const line = useRef<HTMLDivElement>(null)
  /** The focus is in the line, or was when its buttons last changed. */
  const [held, setHeld] = useState(false)
  const shape = `${said.line}|${said.actions.map((a) => a.id).join()}`
  // New data can take away the button that has the focus (Retry becomes Sending…): the line takes it,
  // and says its new state, so that the focus is never dropped to the page.
  useEffect(() => {
    if (held && (!document.activeElement || document.activeElement === document.body)) line.current?.focus()
  }, [held, shape])
  const keep = {
    ref: line,
    tabIndex: -1,
    onFocus: () => setHeld(true),
    onBlur: (e: React.FocusEvent<HTMLDivElement>) => whenLeft(e, () => setHeld(false)),
  }
  if (!said.line) {
    // In step: nothing to show, unless the focus is here and needs somewhere to stay.
    return held ? (
      <Text size="sm" id={id} data-testid="tw-line" data-state="synced" {...keep}>
        {name}: synced.
      </Text>
    ) : null
  }
  return (
    <Group gap="xs" align="center" id={id} role="group" aria-label={`${name}: ${said.line}`} data-testid="tw-line" data-state={said.state} {...keep}>
      <SyncBadge state={said.state} />
      <Text size="sm" id={lineId} style={{ overflowWrap: 'anywhere' }}>
        {said.line}
      </Text>
      {said.actions.map((action) => (
        <Button
          key={action.id}
          type="button"
          size="compact-sm"
          variant="default"
          data-testid={`tw-action-${action.id}`}
          // The visible words, then which field they act on.
          aria-label={`${action.label}: ${name}`}
          aria-describedby={lineId}
          aria-disabled={busy ? true : undefined}
          data-disabled={busy ? true : undefined}
          onClick={() => (busy ? undefined : onAction(action.id, said.rowKey))}
        >
          {action.label}
        </Button>
      ))}
    </Group>
  )
}

/** A problem of the whole connection, said once (UX §3). */
export function ConnectionNotice({ banner, repo, children }: { banner: ConnectionBanner | null; repo: string; children?: React.ReactNode }) {
  if (!banner) return null
  return (
    <Alert color={banner === 'offline' || banner === 'paused' ? 'gray' : 'orange'} data-testid="tw-banner" data-banner={banner}>
      <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
        {connectionText(banner, repo)}
      </Text>
      {children}
    </Alert>
  )
}
