'use client'

/**
 * "Needs your choice" (UX §4; design §2.3 T5, T18–T22, §5.4): one block per field that changed on
 * both sides, differs since two-way was turned on, or that GitHub didn't apply, and each kept field
 * the person asked to sync again. Both values are always on screen before anything is replaced or
 * sent, and each choice carries the GitHub value that was seen: when a sync changes it while the
 * block is open, the choices wait until the person says they've seen the new one. Nothing is settled
 * by itself and there is no choose-for-all. It never opens or takes the focus by itself.
 */
import { Button, Group, Stack, Text, Title } from '@mantine/core'
import React, { useEffect, useId, useRef, useState } from 'react'

import type { ChooseBody, FieldSync, SideValue } from '@/tasks/sync/screenTypes'

import { whenLeft } from './twoWayParts'
import { fieldName, RACE_NOTE, sideText } from './twoWayView'

export const targetKey = (field: Pick<FieldSync, 'field' | 'element'>): string => (field.element === undefined ? field.field : `${field.field}:${field.element}`)

/** What the prompt asks about. A missing or moved issue outranks every question: nothing can be chosen then. */
export function needsChoice(field: FieldSync, asked: ReadonlySet<string> = new Set()): boolean {
  if (field.screen === 'choice' || field.screen === 'not-applied') return true
  return field.screen === 'kept' && asked.has(targetKey(field))
}

type Kind = 'conflict' | 'differs' | 'fill' | 'not-applied' | 'kept'
function kindOf(field: FieldSync): Kind {
  if (field.state === 'conflict') return 'conflict'
  if (field.state === 'kept') return 'kept'
  if (field.reason === 'setup-fill') return 'fill'
  return field.reason === 'not-applied' ? 'not-applied' : 'differs'
}

const LEAD: Partial<Record<Kind, string>> = {
  differs: 'These haven’t been synced before.',
  fill: 'Only one side has a value.',
  'not-applied': 'GitHub didn’t apply your change. You may not have push access to this repository.',
  kept: 'You’ve kept these different. Syncing again sends yours and replaces GitHub’s.',
}

interface Option {
  choice: ChooseBody['choice'] | 'later' | 'close'
  label: string
  does: string
  testId: string
}

const SENDS = 'Sends your value, replacing GitHub’s. It is not sent until it has been reviewed or you allowed this kind without asking.'
const TAKES = 'Replaces your value here.'
const LATER: Option = { choice: 'later', label: 'Decide later', does: 'Nothing changes on either side.', testId: 'tw-decide-later' }

function optionsFor(kind: Kind): Option[] {
  const take = (label: string): Option => ({ choice: 'take-github', label, does: TAKES, testId: 'tw-take-github' })
  const send = (choice: ChooseBody['choice'], label: string): Option => ({ choice, label, does: SENDS, testId: 'tw-keep-mine' })
  if (kind === 'not-applied') return [{ choice: 'keep-local', label: 'Keep it in GameGrid only', does: 'Your value stays here and stops syncing.', testId: 'tw-keep-local' }, take('Take GitHub’s'), LATER]
  if (kind === 'kept') return [send('sync-again', 'Sync again: send mine'), take('Take GitHub’s'), { choice: 'close', label: 'Cancel', does: 'Keeps them different.', testId: 'tw-cancel-sync' }]
  if (kind === 'fill') return [send('keep-mine', 'Send mine'), take('Use GitHub’s'), LATER]
  return [send('keep-mine', 'Keep mine'), take('Take GitHub’s'), LATER]
}

const SAID: Record<ChooseBody['choice'], string> = {
  'keep-mine': 'keeping yours. It is not on GitHub yet.',
  'sync-again': 'syncing again. It is not on GitHub yet.',
  'take-github': 'took GitHub’s.',
  'keep-local': 'kept in GameGrid only.',
  'decide-later': 'left for later.',
}

const heading = (n: number) => `Needs your choice: ${n.toLocaleString('en-US')} ${n === 1 ? 'field' : 'fields'}`
const when = (iso: string, time?: (iso: string) => string) => (time ? time(iso) : new Date(iso).toLocaleString())
const stamp = (v: SideValue | undefined) => JSON.stringify(v ?? null)

function Side({ title, text }: { title: string; text: string }) {
  const id = useId()
  return (
    <div style={{ minWidth: 0 }}>
      <Text size="xs" fw={600} id={id}>
        {title}
      </Text>
      {/* Scrolls by itself, and can be reached by keyboard to scroll it. */}
      <div role="group" aria-labelledby={id} tabIndex={0} style={{ maxHeight: 160, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', border: '1px solid var(--mantine-color-default-border)', borderRadius: 4, padding: '4px 8px', fontSize: 'var(--mantine-font-size-sm)' }}>
        {text}
      </div>
    </div>
  )
}

function Choice({ option, name, blocked, why, onClick }: { option: Option; name: string; blocked: boolean; why?: string; onClick: () => void }) {
  const id = useId()
  return (
    <div style={{ flex: '1 1 160px', minWidth: 0 }}>
      <Button type="button" size="compact-md" variant="default" data-testid={option.testId} aria-label={`${option.label}: ${name}`} aria-describedby={why ? `${id} ${why}` : id} aria-disabled={blocked || undefined} data-disabled={blocked || undefined} onClick={() => (blocked ? undefined : onClick())}>
        {option.label}
      </Button>
      <Text size="xs" c="dimmed" id={id} mt={2}>
        {option.does}
      </Text>
    </div>
  )
}

interface BlockProps {
  field: FieldSync
  busy: boolean
  folded: boolean
  onFold: (folded: boolean) => void
  onClose: () => void
  onChoose: (choice: ChooseBody['choice'], seen: SideValue) => void
  announce: (text: string) => void
  time?: (iso: string) => string
}

function Block({ field, busy, folded, onFold, onClose, onChoose, announce, time }: BlockProps) {
  const name = fieldName(field.field, field.element)
  const kind = kindOf(field)
  const text = (v: SideValue | undefined) => (v ? sideText(v, field.field) : 'Not known')
  const unfold = useRef<HTMLButtonElement>(null)
  const first = useRef<HTMLFieldSetElement>(null)
  const wasFolded = useRef(folded)
  const warnId = useId()
  const foldId = useId()
  /** GitHub's value the person has seen. A different one has to be acknowledged before a choice. */
  const [seen, setSeen] = useState(() => stamp(field.github))
  const now = stamp(field.github)
  const changed = now !== seen
  const unread = field.github === undefined

  // Folding and unfolding replace the buttons: the focus goes to what took their place.
  useEffect(() => {
    if (wasFolded.current !== folded) (folded ? unfold.current : first.current)?.focus()
    wasFolded.current = folded
  }, [folded])
  const told = useRef(seen)
  /** The focus is on "I've seen it". */
  const onSeen = useRef(false)
  useEffect(() => {
    if (!changed) {
      told.current = seen
      // GitHub went back to the seen value and the button left with the focus on it.
      if (onSeen.current && (!document.activeElement || document.activeElement === document.body)) first.current?.focus()
      onSeen.current = false
      return
    }
    if (told.current === now) return
    told.current = now
    announce(`${name}: GitHub changed this again. Check the new value.`)
  }, [changed, now, seen, name, announce])

  const mineTitle = field.mineBy ? `Yours (changed ${when(field.mineBy.at, time)}, by ${field.mineBy.profile})` : 'Yours'
  const githubTitle = field.githubBy ? `GitHub’s (changed ${when(field.githubBy.at, time)}, by @${field.githubBy.login})` : kind === 'conflict' ? 'GitHub’s (who changed it, and when, is not known)' : 'GitHub’s'
  return (
    <fieldset ref={first} tabIndex={-1} data-testid="tw-conflict" data-target={targetKey(field)} style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 6, margin: 0, padding: '4px 12px 12px', minWidth: 0 }}>
      <legend style={{ fontWeight: 700, padding: '0 4px', overflowWrap: 'anywhere' }}>{name}</legend>
      {folded ? (
        <Group gap="xs">
          <Text size="sm" id={foldId}>
            Decide later: nothing is sent or replaced for this field.
          </Text>
          <Button ref={unfold} type="button" size="compact-sm" variant="default" aria-label={`Choose now: ${name}`} aria-describedby={foldId} onClick={() => onFold(false)}>
            Choose now
          </Button>
        </Group>
      ) : (
        <Stack gap="xs">
          {LEAD[kind] ? <Text size="sm">{LEAD[kind]}</Text> : null}
          {kind === 'conflict' && field.before ? <Side title="Before (when both last matched)" text={text(field.before)} /> : null}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
            <Side title={mineTitle} text={text(field.mine)} />
            <Side title={githubTitle} text={text(field.github)} />
          </div>
          {changed ? (
            <Group gap="xs" data-testid="tw-changed-again">
              <Text size="sm" fw={600} id={warnId}>
                GitHub changed this again while it was on screen. Check the new value.
              </Text>
              <Button
                type="button"
                size="compact-sm"
                variant="default"
                data-testid="tw-seen"
                aria-label={`I’ve seen it: ${name}`}
                onFocus={() => (onSeen.current = true)}
                onBlur={(e) => whenLeft(e, () => (onSeen.current = false))}
                onClick={() => {
                  first.current?.focus()
                  setSeen(now)
                }}
              >
                I’ve seen it
              </Button>
            </Group>
          ) : null}
          {unread ? (
            <Text size="sm" id={warnId}>
              GitHub’s value hasn’t been read yet, so nothing can be chosen. Sync, then choose.
            </Text>
          ) : null}
          <Group gap="md" align="flex-start">
            {optionsFor(kind).map((option) => {
              // Later and Cancel replace and send nothing: they are always possible.
              const free = option.choice === 'later' || option.choice === 'close'
              const held = !free && (changed || unread)
              return (
                <Choice
                  key={option.testId}
                  option={option}
                  name={name}
                  blocked={busy || held}
                  why={held ? warnId : undefined}
                  onClick={() => {
                    if (option.choice === 'later') return onFold(true)
                    if (option.choice === 'close') return onClose()
                    // The value that was on screen, never one that arrived unseen.
                    if (field.github) onChoose(option.choice, field.github)
                  }}
                />
              )
            })}
          </Group>
        </Stack>
      )}
    </fieldset>
  )
}

interface Props {
  /** The task's synced targets; only those that need a choice are shown. */
  fields: readonly FieldSync[]
  /** Kept fields the person asked to sync again (by targetKey), from their line's action. */
  asked?: ReadonlySet<string>
  /** The person closed a "sync again" block without choosing. */
  onCloseAsked?: (key: string) => void
  /** Posts the choice. Answers one of our fixed sentences when it was refused. */
  onChoose: (body: ChooseBody) => Promise<{ error?: string }>
  /** For the section's one status region. Keep it the same function between renders. */
  announce: (text: string) => void
  time?: (iso: string) => string
}

/** Key this by the task, so that nothing about one task's questions is kept for another. */
export function ConflictPrompt({ fields, asked, onCloseAsked, onChoose, announce, time }: Props) {
  const open = fields.filter((f) => needsChoice(f, asked))
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  /** The focus has been in here, or a choice was made: the section stays so that focus has somewhere to be. */
  const [used, setUsed] = useState(false)
  const [error, setError] = useState<{ key: string; name: string; text: string } | null>(null)
  const box = useRef<HTMLElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  /** The block the focus is in, or was last in. */
  const focusIn = useRef<{ key: string; at: number } | null>(null)
  const headingId = useId()
  const keys = open.map(targetKey).join('\n')
  const [seenKeys, setSeenKeys] = useState(keys)
  // A question that is gone takes its fold with it: the same field asking again starts open.
  if (seenKeys !== keys) {
    setSeenKeys(keys)
    const live = new Set(keys.split('\n'))
    if ([...folded].some((k) => !live.has(k))) setFolded(new Set([...folded].filter((k) => live.has(k))))
  }

  // A block that leaves while the focus was in it, by a choice or by a sync, would drop the focus to
  // the page. It moves on only then: a person who has gone elsewhere is left where they are.
  useEffect(() => {
    const was = focusIn.current
    if (!was || keys.split('\n').includes(was.key)) return
    focusIn.current = null
    const active = document.activeElement
    if (active && active !== document.body) return
    const blocks = box.current?.querySelectorAll<HTMLElement>('[data-testid="tw-conflict"]')
    const next = blocks?.[Math.min(was.at, (blocks.length || 1) - 1)]
    ;(next ?? title.current)?.focus()
  }, [keys])

  const choose = async (field: FieldSync, choice: ChooseBody['choice'], seen: SideValue) => {
    const key = targetKey(field)
    const name = fieldName(field.field, field.element)
    setBusy(key)
    setError(null)
    setUsed(true)
    const answer = await onChoose({ field: field.field, ...(field.element === undefined ? {} : { element: field.element }), choice, seenGithub: seen }).catch(() => ({ error: 'That could not be saved. Try again.' }))
    setBusy(null)
    if (answer.error) return setError({ key, name, text: answer.error })
    // The ask is answered: the field is asked about again only if the person asks again.
    if (field.state === 'kept') onCloseAsked?.(key)
    announce(`${name}: ${SAID[choice]}`)
  }

  if (!open.length && !used && !error) return null
  const lost = error && !open.some((f) => targetKey(f) === error.key) ? error : null
  return (
    <section ref={box} aria-labelledby={headingId} data-testid="tw-conflicts" onFocus={() => setUsed(true)}>
      <Title ref={title} tabIndex={-1} order={3} size="h4" id={headingId} mb="xs">
        {open.length ? heading(open.length) : 'Nothing left to choose'}
      </Title>
      <Stack gap="sm">
        {open.map((field, at) => {
          const key = targetKey(field)
          return (
            <div key={key} onFocus={() => (focusIn.current = { key, at })} onBlur={(e) => whenLeft(e, () => (focusIn.current = null))}>
              <Block
                field={field}
                time={time}
                announce={announce}
                busy={busy !== null}
                folded={folded.has(key)}
                onClose={() => onCloseAsked?.(key)}
                onFold={(fold) =>
                  setFolded((was) => {
                    const next = new Set(was)
                    if (fold) next.add(key)
                    else next.delete(key)
                    return next
                  })
                }
                onChoose={(choice, seen) => {
                  // A press is made from here even where it didn't move the focus.
                  focusIn.current = { key, at }
                  void choose(field, choice, seen)
                }}
              />
              {error?.key === key ? (
                <Text size="sm" c="red" role="alert" mt={4}>
                  {error.text}
                </Text>
              ) : null}
            </div>
          )
        })}
        {/* A refusal for a field that has since left the list must still be said. */}
        {lost ? (
          <Text size="sm" c="red" role="alert">
            {lost.name}: {lost.text}
          </Text>
        ) : null}
        {open.length ? (
          <Text size="xs" c="dimmed">
            {RACE_NOTE}
          </Text>
        ) : null}
      </Stack>
    </section>
  )
}
