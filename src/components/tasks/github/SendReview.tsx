'use client'

/**
 * The send review (UX §1c, design §2.3): everything one action would send to GitHub, old and new, in
 * full, before it goes. One review per action, never a stack. Where main's confirmation window is
 * required the button says so; this review never stands in for that window. Values, which may be
 * GitHub's, are drawn as React text.
 */
import { Button, Checkbox, Group, Stack, Text, Title } from '@mantine/core'
import React, { useEffect, useId, useRef, useState } from 'react'

import type { ReviewAnswer, SideValue, SyncedField, TwoWayTask } from '@/tasks/sync/screenTypes'

import { whenLeft } from './twoWayParts'
import { fieldName, setChangeText, sideText, VISIBILITY_TEXT } from './twoWayView'

type Item = ReviewAnswer['items'][number]

/** The kinds a standing approval can cover, in a private repository (design §2.3). */
const CAN_STOP_ASKING: ReadonlySet<SyncedField> = new Set(['labels', 'milestone', 'assignees'])

const isSet = (field: SyncedField): boolean => field === 'labels' || field === 'assignees'

/** The kind of value each single field is sent as. Priority and the like may be text or one option. */
const KINDS: Partial<Record<SyncedField, readonly SideValue['kind'][]>> = { title: ['text'], body: ['text'], state: ['state'], milestone: ['milestone'], dueDate: ['date'], priority: ['option', 'text'], projectStatus: ['option', 'text'] }

/**
 * Whether every change can be shown as exactly what it would do. One that can't (a set with no name, an
 * operation that says the opposite of its value, a value of the wrong kind, the same thing twice) means
 * nothing is sent from here: the person must see all of what they approve.
 */
function showable(items: readonly Item[]): boolean {
  const seen = new Set<string>()
  return items.every((i) => {
    const key = `${i.field}:${i.element ?? ''}`
    if (seen.has(key)) return false
    seen.add(key)
    if (!i.to) return false
    if (!isSet(i.field)) return i.element === undefined && (KINDS[i.field]?.includes(i.to.kind) ?? false)
    if (!i.element || i.to.kind !== 'present') return false
    const verb = /(?:^|\.)(add|remove)$/.exec(i.op)?.[1]
    return !verb || (verb === 'add') === i.to.present
  })
}

/** A label or assignee taken off, or a milestone cleared. A standing approval never covers one (design §7.2). */
const removes = (i: Item): boolean => (i.to?.kind === 'present' && !i.to.present) || (i.to?.kind === 'milestone' && !i.to.milestone)

/** Labels and assignees are sent as adds and removes, never as a whole list: one line each. */
function setLine(field: SyncedField, items: readonly Item[]): string {
  const name = (i: Item) => (field === 'assignees' ? `@${i.element}` : (i.element ?? ''))
  return setChangeText(items.filter((i) => !removes(i)).map(name), items.filter(removes).map(name))
}

/**
 * A Mantine drawer or dialog closes on Esc before this review hears the key, even while sending, unless
 * the focused element itself carries this.
 */
const KEEP_ESC = { 'data-mantine-stop-propagation': true } as const

/** One side, whole and exactly as sent. Long text scrolls, and can be scrolled from the keyboard. */
function Side({ label, value, field }: { label: string; value: SideValue | null; field: SyncedField }) {
  return (
    <div>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text {...KEEP_ESC} component="pre" size="sm" tabIndex={0} role="group" aria-label={`${label}: ${fieldName(field)}`} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 180, overflow: 'auto', margin: 0, fontFamily: field === 'body' ? 'var(--mantine-font-family-monospace)' : 'inherit' }}>
        {value ? sideText(value, field) : 'None'}
      </Text>
    </div>
  )
}

interface Props {
  repo: NonNullable<TwoWayTask['repo']>
  accountLogin: string
  /** null while the dry run loads. */
  review: ReviewAnswer | null
  /** `shown` is the review on screen: send exactly that. `stopAsking`: "Don't ask again" was ticked for it. */
  onSend: (shown: ReviewAnswer, stopAsking: boolean) => void
  /** "Save here only": the change is kept, Held. */
  onKeepHere: () => void
  onCancel: () => void
  busy?: 'send' | 'keep' | null
  /** Why the last try was refused, in our words (a failed review load included). */
  refusal?: string | null
}

export function SendReview({ repo, accountLogin, review, onSend, onKeepHere, onCancel, busy, refusal }: Props) {
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const box = useRef<HTMLDivElement>(null)
  /** The review the tick was made on: it never carries over to a different set of changes. */
  const [tickedFor, setTickedFor] = useState<string | null>(null)
  const signature = review ? JSON.stringify([repo.fullName, repo.visibility, accountLogin, review.items, review.needsMain]) : null
  /** What was last on screen, to say so when it is replaced while open. */
  const [seen, setSeen] = useState<{ signature: string | null; changed: boolean }>({ signature, changed: false })
  if (signature && signature !== seen.signature) setSeen({ signature, changed: seen.signature !== null })

  // Focus goes to the heading, and back to what opened the review when it closes.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const el = box.current
    heading.current?.focus()
    return () => {
      const now = document.activeElement
      if (opener?.isConnected && (!now || now === document.body || el?.contains(now))) opener.focus()
    }
  }, [])

  // New content under the person: back to the top, so what they send is what they read.
  useEffect(() => {
    if (seen.changed) heading.current?.focus()
  }, [seen])
  // A button that goes away while focused must not take the focus off the review.
  const focusInside = useRef(false)
  useEffect(() => {
    if (focusInside.current && (!document.activeElement || document.activeElement === document.body)) heading.current?.focus()
  })

  const items = review?.items ?? []
  const whole = showable(items)
  const sets = whole ? (['labels', 'assignees'] as const).map((field) => ({ field, items: items.filter((i) => i.field === field) })).filter((s) => s.items.length) : []
  const single = whole ? items.filter((i) => !isSet(i.field)) : []
  const mayStopAsking = !!review && whole && !review.needsMain && repo.visibility === 'private' && items.length > 0 && items.every((i) => CAN_STOP_ASKING.has(i.field) && !removes(i))
  const stopAsking = mayStopAsking && tickedFor === signature
  const confirm = !!review && (review.needsMain || stopAsking)
  const nothing = !!review && items.length === 0
  const canSend = !!review && whole && !busy
  const count = items.length === 1 ? '1 change to review.' : `${items.length} changes to review.`
  const said = !review
    ? refusal
      ? ''
      : 'Reading what would be sent…'
    : nothing
      ? 'There is nothing to send.'
      : !whole
        ? 'GameGrid can’t show this change in full, so it can’t be sent from here.'
        : seen.changed
          ? `What would be sent has changed. Read it again. ${count}`
          : count
  const kinds = [...new Set(items.map((i) => fieldName(i.field).toLowerCase()))].join(' and ')

  return (
    <Stack
      gap="xs"
      ref={box}
      role="group"
      aria-labelledby={`${id}-title`}
      data-testid="tw-send-review"
      onFocus={() => {
        focusInside.current = true
      }}
      onBlur={(e) => whenLeft(e, () => (focusInside.current = false))}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || busy) return
        e.stopPropagation()
        onCancel()
      }}
    >
      <Title {...KEEP_ESC} order={3} size="h4" id={`${id}-title`} ref={heading} tabIndex={-1}>
        {`This will be sent to ${repo.fullName}`}
      </Title>
      <Text size="sm" fw={600}>
        {VISIBILITY_TEXT[repo.visibility]} Sends as @{accountLogin}.
      </Text>

      {/* Mounted from the start, so loading, arrival and a change are all announced. */}
      <div role="status">
        <Text size="sm" id={`${id}-said`}>
          {said}
        </Text>
      </div>

      {single.map((item) => (
        <div key={item.field} data-testid="tw-review-item">
          <Text size="sm" fw={600}>
            {fieldName(item.field, item.element)}
          </Text>
          <Side label="Now on GitHub" value={item.from} field={item.field} />
          <Side label="Will be sent" value={item.to} field={item.field} />
        </div>
      ))}
      {sets.map((s) => (
        <Text key={s.field} size="sm" data-testid="tw-review-set" style={{ overflowWrap: 'anywhere' }}>
          <b>{fieldName(s.field)}</b>: {setLine(s.field, s.items)}
        </Text>
      ))}

      {whole && review?.firstOfKind.length ? <Text size="sm">This is the first time this account sends this kind of change: {review.firstOfKind.join(', ')}.</Text> : null}
      {mayStopAsking ? (
        <Checkbox {...KEEP_ESC} checked={stopAsking} onChange={(e) => setTickedFor(e.currentTarget.checked ? signature : null)} label={`Don’t ask again before changing ${kinds}`} description="Only for adding or setting, on this connection. You can reset it in Settings." />
      ) : null}
      {confirm ? (
        <Text size="sm" id={`${id}-confirm`}>
          A GameGrid window then asks you to confirm. Nothing is sent unless you confirm there.
        </Text>
      ) : null}

      <div role="alert">
        {refusal ? (
          <Text size="sm" id={`${id}-refusal`}>
            {refusal}
          </Text>
        ) : null}
      </div>

      <Group gap="xs">
        {nothing ? null : (
          <Button
            {...KEEP_ESC}
            aria-disabled={!canSend || undefined}
            data-disabled={!canSend || undefined}
            aria-describedby={!review ? (refusal ? `${id}-refusal` : `${id}-said`) : !whole ? `${id}-said` : confirm ? `${id}-confirm` : undefined}
            onClick={() => {
              if (review && canSend) onSend(review, stopAsking)
            }}
          >
            {busy === 'send' ? 'Sending…' : confirm ? 'Continue to confirm…' : 'Send these changes'}
          </Button>
        )}
        {nothing ? null : (
          <Button
            {...KEEP_ESC}
            variant="default"
            aria-disabled={!!busy || undefined}
            data-disabled={!!busy || undefined}
            onClick={() => {
              if (!busy) onKeepHere()
            }}
          >
            {busy === 'keep' ? 'Saving…' : 'Save here only'}
          </Button>
        )}
        <Button
          {...KEEP_ESC}
          variant="subtle"
          aria-disabled={!!busy || undefined}
          data-disabled={!!busy || undefined}
          onClick={() => {
            if (!busy) onCancel()
          }}
        >
          {nothing ? 'Close' : 'Cancel'}
        </Button>
      </Group>
    </Stack>
  )
}
