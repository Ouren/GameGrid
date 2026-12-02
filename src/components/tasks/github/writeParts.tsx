'use client'

/**
 * The small pieces of a GitHub write (design rev 7, §3): the button that opens main's confirmation
 * window, and the warnings before an issue is created a second time. Nothing here
 * sends anything: main's window does, after the person's click there.
 */
import { Alert, Button, Stack, Text, VisuallyHidden } from '@mantine/core'
import React, { useId } from 'react'

import { CONFIRM_LABEL, WAITING_TEXT } from './writeText'

/** Only a GitHub address becomes a link. */
function Outside({ href, children }: { href: string; children: React.ReactNode }) {
  if (!href.startsWith('https://github.com/')) return <span>{children}</span>
  return (
    <a className="gg-link" href={href} target="_blank" rel="noreferrer noopener" style={{ overflowWrap: 'anywhere' }}>
      {children}
    </a>
  )
}

/** "Continue to confirm…". While main's window is open it stays, keeps the focus, and cannot be pressed twice. */
export function ConfirmButton({ waiting, onConfirm, label = CONFIRM_LABEL, why, quiet = false, variant = 'filled' }: { waiting: boolean; onConfirm: () => void; label?: string; why?: string | null; /** The reason is for screen readers only: the page already shows what is in the way. */ quiet?: boolean; variant?: 'filled' | 'default' }) {
  const Said = quiet && !waiting ? VisuallyHidden : React.Fragment
  const id = useId()
  const off = waiting || !!why
  return (
    <Stack gap={4} align="flex-start">
      <Button
        variant={variant}
        aria-disabled={off || undefined}
        data-disabled={off || undefined}
        aria-describedby={off ? `${id}-why` : undefined}
        onClick={() => {
          if (!off) onConfirm()
        }}
      >
        {label}
      </Button>
      <div role="status">
        {off ? (
          <Said>
            <Text size="sm" id={`${id}-why`}>
              {waiting ? WAITING_TEXT : why}
            </Text>
          </Said>
        ) : null}
      </div>
    </Stack>
  )
}

/** "This issue may already exist": a create whose answer was lost, or one the app stopped in the middle of. */
export function MayExist({ issuesUrl, at, time, onCreateAnyway, waiting = false }: { issuesUrl: string; at?: string; time?: (iso: string) => string; onCreateAnyway?: () => void; waiting?: boolean }) {
  return (
    <Alert color="orange" title="This issue may already exist" data-testid="tw-may-exist">
      <Stack gap="xs" align="flex-start">
        <Text size="sm">
          GameGrid {at ? `started creating it at ${time ? time(at) : new Date(at).toLocaleString()} and ` : ''}never learned whether GitHub made it. It won’t send it again by itself.{' '}
          <Outside href={issuesUrl}>Check the repository’s issues on GitHub</Outside> first.
        </Text>
        {onCreateAnyway ? <ConfirmButton waiting={waiting} onConfirm={onCreateAnyway} label="Create anyway: continue to confirm…" /> : null}
      </Stack>
    </Alert>
  )
}

/** A create that went through, whose link was never made (the read after it failed): link it, never create again. */
export function CreatedNotLinked({ number, issueUrl, waiting = false, onLink }: { number: number; issueUrl: string; waiting?: boolean; onLink: () => void }) {
  return (
    <Alert color="blue" title={`Issue #${number} was created on GitHub`} data-testid="tw-created-not-linked">
      <Stack gap="xs" align="flex-start">
        <Text size="sm">
          GameGrid created <Outside href={issueUrl}>issue #{number}</Outside> but hasn’t linked it to this task yet. Linking it sends nothing to GitHub.
        </Text>
        <Button size="compact-md" variant="default" loading={waiting} onClick={onLink} data-testid="tw-link-created">
          Link it
        </Button>
      </Stack>
    </Alert>
  )
}
