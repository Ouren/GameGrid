'use client'

/**
 * The small pieces of the two-way screens (UX §0, §1c, §3): a sync state as an icon and a word, the
 * one line under a field with its actions, and the connection's banner. What they say is decided in
 * twoWayView.ts. None of them has a live region of its own: the section around them has one.
 */
import { Alert, Badge, Button, Group, Text } from '@mantine/core'
import React, { useId } from 'react'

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

/** The one line under a field that isn't Synced (UX §3). Renders nothing when it is. */
export function SyncLine({ name, said, onAction, busy, id }: LineProps) {
  const own = useId()
  const lineId = `${id ?? own}-text`
  if (!said.line) return null
  return (
    <Group gap="xs" align="center" id={id} tabIndex={-1} data-testid="tw-line" data-state={said.state}>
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
