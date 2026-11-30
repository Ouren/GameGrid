'use client'

/**
 * "Needs your choice" (UX §4; design §2.3 T18–T21, §5.4): one block per field that changed on both
 * sides, or differs since two-way was turned on. Nothing is settled by itself, and there is no
 * choose-for-all. Each choice says what it does before it is pressed, and carries the GitHub value
 * that was on screen, so that a newer one is refused. It never opens or takes the focus by itself.
 */
import { Button, Group, Stack, Text, Title } from '@mantine/core'
import React, { useEffect, useId, useRef, useState } from 'react'

import type { ChooseBody, FieldSync } from '@/tasks/sync/screenTypes'

import { fieldName, RACE_NOTE, sideText } from './twoWayView'

/** The targets this prompt asks about. "GitHub didn't apply this" has its own line and two actions. */
export const needsChoice = (field: FieldSync): boolean => field.state === 'conflict' || (field.state === 'choice-pending' && field.reason !== 'not-applied')

export const targetKey = (field: Pick<FieldSync, 'field' | 'element'>): string => (field.element === undefined ? field.field : `${field.field}:${field.element}`)

const heading = (n: number) => `Needs your choice: ${n.toLocaleString('en-US')} ${n === 1 ? 'field' : 'fields'}`

const when = (iso: string, time?: (iso: string) => string) => (time ? time(iso) : new Date(iso).toLocaleString())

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

function Choice({ label, does, describe, busy, onClick, testId }: { label: string; does: string; describe: string; busy: boolean; onClick: () => void; testId: string }) {
  const id = useId()
  return (
    <div style={{ flex: '1 1 160px', minWidth: 0 }}>
      <Button type="button" size="compact-md" variant="default" data-testid={testId} aria-label={`${label}: ${describe}`} aria-describedby={id} aria-disabled={busy || undefined} data-disabled={busy || undefined} onClick={() => (busy ? undefined : onClick())}>
        {label}
      </Button>
      <Text size="xs" c="dimmed" id={id} mt={2}>
        {does}
      </Text>
    </div>
  )
}

interface BlockProps {
  field: FieldSync
  busy: boolean
  folded: boolean
  onFold: (folded: boolean) => void
  onChoose: (choice: ChooseBody['choice']) => void
  time?: (iso: string) => string
}

function Block({ field, busy, folded, onFold, onChoose, time }: BlockProps) {
  const name = fieldName(field.field, field.element)
  const fill = field.reason === 'setup-fill'
  const neverSynced = field.state === 'choice-pending'
  const text = (v: FieldSync['mine']) => (v ? sideText(v, field.field) : 'Not known')
  const unfold = useRef<HTMLButtonElement>(null)
  const first = useRef<HTMLFieldSetElement>(null)
  const wasFolded = useRef(folded)
  // Folding and unfolding replace the buttons: the focus goes to what took their place.
  useEffect(() => {
    if (wasFolded.current !== folded) (folded ? unfold.current : first.current)?.focus()
    wasFolded.current = folded
  }, [folded])

  const mineTitle = field.mineBy ? `Yours (changed ${when(field.mineBy.at, time)}, by ${field.mineBy.profile})` : 'Yours'
  const githubTitle = field.githubBy ? `GitHub’s (changed ${when(field.githubBy.at, time)}, by @${field.githubBy.login})` : neverSynced ? 'GitHub’s' : 'GitHub’s (who changed it, and when, is not known)'
  return (
    <fieldset ref={first} tabIndex={-1} data-testid="tw-conflict" data-target={targetKey(field)} style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 6, margin: 0, padding: '4px 12px 12px', minWidth: 0 }}>
      <legend style={{ fontWeight: 700, padding: '0 4px', overflowWrap: 'anywhere' }}>{name}</legend>
      {folded ? (
        <Group gap="xs">
          <Text size="sm">Decide later: nothing is sent or replaced for this field.</Text>
          <Button ref={unfold} type="button" size="compact-sm" variant="default" aria-label={`Choose now: ${name}`} onClick={() => onFold(false)}>
            Choose now
          </Button>
        </Group>
      ) : (
        <Stack gap="xs">
          {neverSynced ? (
            <Text size="sm">{fill ? 'Only one side has a value.' : 'These haven’t been synced before.'}</Text>
          ) : field.before ? (
            <Side title="Before (when both last matched)" text={text(field.before)} />
          ) : null}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
            <Side title={mineTitle} text={text(field.mine)} />
            <Side title={githubTitle} text={text(field.github)} />
          </div>
          <Group gap="md" align="flex-start">
            <Choice testId="tw-keep-mine" label={fill ? 'Send mine' : 'Keep mine'} describe={name} busy={busy} does="Sends your value, replacing GitHub’s. You review it first." onClick={() => onChoose('keep-mine')} />
            <Choice testId="tw-take-github" label={fill ? 'Use GitHub’s' : 'Take GitHub’s'} describe={name} busy={busy} does="Replaces your value here." onClick={() => onChoose('take-github')} />
            <Choice testId="tw-decide-later" label="Decide later" describe={name} busy={busy} does="Nothing changes on either side." onClick={() => onFold(true)} />
          </Group>
        </Stack>
      )}
    </fieldset>
  )
}

interface Props {
  /** The task's synced targets; only those that need a choice are shown. */
  fields: readonly FieldSync[]
  /** Posts the choice. Answers one of our fixed sentences when it was refused. */
  onChoose: (body: ChooseBody) => Promise<{ error?: string }>
  /** For the section's one status region. */
  announce: (text: string) => void
  time?: (iso: string) => string
}

export function ConflictPrompt({ fields, onChoose, announce, time }: Props) {
  const open = fields.filter(needsChoice)
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [answered, setAnswered] = useState(false)
  const [error, setError] = useState<{ key: string; text: string } | null>(null)
  const box = useRef<HTMLElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  /** The block just chosen: once it is gone, the focus moves on. */
  const chosen = useRef<{ key: string; at: number } | null>(null)
  const headingId = useId()
  const keys = open.map(targetKey).join('\n')

  useEffect(() => {
    const done = chosen.current
    if (!done || keys.split('\n').includes(done.key)) return
    chosen.current = null
    const blocks = box.current?.querySelectorAll<HTMLElement>('[data-testid="tw-conflict"]')
    const next = blocks?.[Math.min(done.at, (blocks.length || 1) - 1)]
    ;(next ?? title.current)?.focus()
  }, [keys])

  const choose = async (field: FieldSync, at: number, choice: ChooseBody['choice']) => {
    const key = targetKey(field)
    const name = fieldName(field.field, field.element)
    setBusy(key)
    setError(null)
    setAnswered(true)
    chosen.current = { key, at }
    // The value on screen goes with the choice: if GitHub's has changed since, the choice is refused.
    const answer = await onChoose({ field: field.field, ...(field.element === undefined ? {} : { element: field.element }), choice, seenGithub: field.github ?? null }).catch(() => ({ error: 'That could not be saved. Try again.' }))
    setBusy(null)
    if (answer.error) {
      chosen.current = null
      return setError({ key, text: answer.error })
    }
    announce(choice === 'keep-mine' ? `${name}: keeping yours.` : `${name}: took GitHub’s.`)
  }

  // Once the person has answered here, the heading stays when nothing is left: the focus goes to it,
  // and removing it would drop the focus to the page.
  if (!open.length && !answered) return null
  return (
    <section ref={box} aria-labelledby={headingId} data-testid="tw-conflicts">
      <Title ref={title} tabIndex={-1} order={3} size="h4" id={headingId} mb="xs">
        {open.length ? heading(open.length) : 'Nothing left to choose'}
      </Title>
      <Stack gap="sm">
        {open.map((field, at) => {
          const key = targetKey(field)
          return (
            <div key={key}>
              <Block
                field={field}
                time={time}
                busy={busy !== null}
                folded={folded.has(key)}
                onFold={(fold) =>
                  setFolded((was) => {
                    const next = new Set(was)
                    if (fold) next.add(key)
                    else next.delete(key)
                    return next
                  })
                }
                onChoose={(choice) => void choose(field, at, choice)}
              />
              {error?.key === key ? (
                <Text size="sm" c="red" role="alert" mt={4}>
                  {error.text}
                </Text>
              ) : null}
            </div>
          )
        })}
        {open.length ? (
          <Text size="xs" c="dimmed">
            {RACE_NOTE}
          </Text>
        ) : null}
      </Stack>
    </section>
  )
}
