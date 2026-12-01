'use client'

/**
 * The small pieces of a GitHub write (design rev 7, §3): the button that opens main's confirmation
 * window, what a save answered, and the warning before an issue is created a second time. Nothing here
 * sends anything: main's window does, after the person's click there.
 */
import { Alert, Button, Group, Stack, Text, VisuallyHidden } from '@mantine/core'
import React, { useId } from 'react'

import type { SaveAnswer, SyncedField } from '@/tasks/sync/screenTypes'

import { CONFIRM_LABEL, fieldName, notSentText, sideText, WAITING_TEXT } from './writeText'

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

interface ResultProps {
  /** null until a save has answered. A conflict is drawn by ConflictPrompt, not here. */
  answer: SaveAnswer | null
  /** What was saved, for the lost-answer line and its "Send mine". */
  field: SyncedField
  element?: string
  /** After a lost update: send the kept value again, through a new confirmation. Only offered when GitHub could be read back. */
  onSendMine?: () => void
  waiting?: boolean
  time?: (iso: string) => string
  /** Said in place of "Saved to GitHub." where nothing was sent. */
  savedText?: string
}

function resultText({ answer, field, element, time, savedText }: ResultProps): string {
  if (!answer) return ''
  switch (answer.kind) {
    case 'saved':
      return answer.partly?.length
        ? `GitHub didn’t apply: ${answer.partly.map((f) => fieldName(f).toLowerCase()).join(', ')}. You may not have push access. The task shows what GitHub has now.`
        : (savedText ?? 'Saved to GitHub.')
    case 'not-sent':
      return notSentText(answer.reason, answer.retryAt, time) ?? ''
    case 'unknown':
      // A lost create is said by MayExist, with its link.
      if (answer.create) return ''
      return `GameGrid can’t tell whether this was saved on GitHub. ${
        answer.github ? `This is what GitHub has now. ${fieldName(field, element)}: ${sideText(answer.github, field)}` : 'GameGrid couldn’t read it back.'
      }\nYour value is still in the form.`
    case 'conflict':
      return ''
  }
}

/** What a save answered. Its status region is mounted from the start, so every answer is announced. */
export function SaveResult(props: ResultProps) {
  const { answer, onSendMine, waiting = false } = props
  const text = resultText(props)
  return (
    <Stack gap="xs" data-testid="tw-save-result">
      <div role="status">
        {text ? (
          <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 220, overflow: 'auto' }} tabIndex={0}>
            {text}
          </Text>
        ) : null}
      </div>
      {answer?.kind === 'saved' && answer.issue ? (
        <Text size="sm">
          <Outside href={answer.issue.url}>Open issue #{answer.issue.number} on GitHub</Outside>
        </Text>
      ) : null}
      {answer?.kind === 'unknown' && answer.create ? <MayExist issuesUrl={answer.create.issuesUrl} /> : null}
      {answer?.kind === 'unknown' && !answer.create && answer.github && onSendMine ? (
        <Group>
          <ConfirmButton waiting={waiting} onConfirm={onSendMine} label="Send mine: continue to confirm…" />
        </Group>
      ) : null}
    </Stack>
  )
}
