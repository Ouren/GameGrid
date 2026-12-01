'use client'

/**
 * "Assignees on GitHub" (UX §2): who the linked issue is assigned to. A searchable list of the people
 * GitHub says can be assigned, matched profiles first. It decides nothing about sending: it reports the
 * new list, and the task save and its review do the rest. Logins and names are drawn as React text.
 */
import { Button, Combobox, Group, Stack, Text, TextInput, useCombobox, VisuallyHidden } from '@mantine/core'
import React, { useId, useRef, useState } from 'react'

import type { AssignableAnswer } from '@/tasks/sync/screenTypes'

/** GitHub's own limit on one issue. */
export const MAX_ASSIGNEES = 10
/** Options drawn at once; typing narrows the rest. */
export const SHOWN_PEOPLE = 50

type Person = AssignableAnswer['people'][number]

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
const personText = (p: Person): string => (p.profile ? `@${p.login} · ${p.profile.name}` : `@${p.login}`)

interface Props {
  /** The logins assigned now, unmatched ones included: none is dropped unless the person removes it. */
  assigned: readonly string[]
  /** null while the list loads. */
  answer: AssignableAnswer | null
  /** Why the list couldn't be read, in our words. */
  failed?: string | null
  onChange: (assigned: string[]) => void
  /** Why assignees can't be changed (no push access): they are then only shown. */
  readOnly?: string | null
  /** Logins GitHub did not add, though the send went through. */
  notApplied?: readonly string[]
  onRetry?: (login: string) => void
  onRemoveHere?: (login: string) => void
  /** Assigned in GameGrid only: profiles with no GitHub login. */
  onlyHere?: readonly string[]
  /** How many profiles have no GitHub match at all. */
  unmatchedProfiles?: number
  settingsHref?: string
  onRefresh?: () => void
  time?: (iso: string) => string
}

export function PeoplePicker({ assigned, answer, failed, onChange, readOnly, notApplied = [], onRetry, onRemoveHere, onlyHere = [], unmatchedProfiles = 0, settingsHref, onRefresh, time }: Props) {
  const id = useId()
  const [search, setSearch] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  /**
   * The highlighted option, for screen readers. Mantine sets this only on arrow keys and never clears it,
   * so it would go on naming an option that Enter no longer picks.
   */
  const [activeId, setActiveId] = useState<string | undefined>(undefined)
  /** What a change here did, for screen readers. */
  const [did, setDid] = useState('')
  const combobox = useCombobox({
    onDropdownClose: () => unhighlight(),
  })
  function unhighlight() {
    combobox.resetSelectedOption()
    setActiveId(undefined)
  }
  /** The focus stays in the picker when the control just used goes away. */
  const keepFocus = () => (input.current ?? root.current)?.focus()

  const people = answer?.people ?? []
  const isAssigned = (login: string) => assigned.some((a) => same(a, login))
  const full = assigned.length >= MAX_ASSIGNEES
  const wanted = search.trim().replace(/^@/, '').toLowerCase()
  const found = people.filter((p) => !wanted || p.login.toLowerCase().includes(wanted) || (p.profile?.name.toLowerCase().includes(wanted) ?? false))
  // Matched people come first, so the cut never hides them behind strangers.
  const ordered = [...found.filter((p) => p.profile), ...found.filter((p) => !p.profile)]
  const shown = ordered.slice(0, SHOWN_PEOPLE)

  const drop = (login: string) => {
    onChange(assigned.filter((a) => !same(a, login)))
    setDid(`Unassigned @${login}.`)
  }
  const remove = (login: string) => {
    drop(login)
    keepFocus()
  }
  const toggle = (login: string) => {
    if (isAssigned(login)) drop(login)
    else if (!full) {
      onChange([...assigned, login])
      setDid(`Assigned @${login}.`)
    } else return
    // The list changes under the highlight: a second Enter must not pick whoever moved into its place.
    unhighlight()
    setSearch('')
  }

  const option = (p: Person) => {
    const on = isAssigned(p.login)
    return (
      <Combobox.Option key={p.login} value={p.login} active={on} aria-selected={on} disabled={full && !on} data-testid="tw-person-option">
        <span aria-hidden="true" style={{ display: 'inline-block', width: '1.4em' }}>
          {on ? '✓' : ''}
        </span>
        {personText(p)}
        {on ? <VisuallyHidden>, assigned</VisuallyHidden> : null}
      </Combobox.Option>
    )
  }
  const matched = shown.filter((p) => p.profile)
  const others = shown.filter((p) => !p.profile)

  const notes: string[] = []
  if (!readOnly && full) notes.push(`Up to ${MAX_ASSIGNEES} assignees. Unassign someone to add another.`)
  if (!readOnly && answer) {
    if (answer.capped) notes.push(`GameGrid read the first ${people.length.toLocaleString('en-US')} people who can be assigned. Someone else may be missing here.`)
    else if (ordered.length > SHOWN_PEOPLE) notes.push(`Showing ${SHOWN_PEOPLE} of ${ordered.length.toLocaleString('en-US')}. Type to search.`)
  }

  const nobody = !!answer && !!wanted && !shown.length ? 'No one matches.' : ''

  return (
    <Stack gap={6} ref={root} tabIndex={-1} role="group" aria-labelledby={`${id}-label`} data-testid="tw-people">
      <Text size="sm" fw={600} id={`${id}-label`}>
        Assignees on GitHub
      </Text>
      {assigned.length ? (
        <Stack gap={4} component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {assigned.map((login) => {
            const person = people.find((p) => same(p.login, login))
            // Only a complete list can say that someone is no longer on it.
            const gone = !!answer && !answer.capped && !person
            return (
              <Group component="li" key={login} gap="xs" wrap="nowrap" data-testid="tw-assignee">
                <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                  {person ? personText(person) : `@${login}`}
                  {gone ? ' (can no longer be assigned)' : ''}
                </Text>
                {readOnly ? null : (
                  <Button size="compact-xs" variant="default" aria-label={`Unassign @${login}`} onClick={() => remove(login)}>
                    Unassign
                  </Button>
                )}
              </Group>
            )
          })}
        </Stack>
      ) : (
        <Text size="sm" c="dimmed">
          No one is assigned.
        </Text>
      )}

      {notApplied.map((login) => (
        <Group key={login} gap="xs" data-testid="tw-not-added">
          <Text size="sm" id={`${id}-na-${login}`}>
            GitHub did not add @{login}. They may no longer have access.
          </Text>
          {onRetry && !readOnly ? (
            <Button
              size="compact-xs"
              variant="default"
              aria-describedby={`${id}-na-${login}`}
              aria-label={`Retry: @${login}`}
              onClick={() => {
                keepFocus()
                onRetry(login)
              }}
            >
              Retry
            </Button>
          ) : null}
          {onRemoveHere ? (
            <Button
              size="compact-xs"
              variant="default"
              aria-describedby={`${id}-na-${login}`}
              aria-label={`Remove here: @${login}`}
              onClick={() => {
                keepFocus()
                onRemoveHere(login)
              }}
            >
              Remove here
            </Button>
          ) : null}
        </Group>
      ))}

      {readOnly ? (
        <Text size="sm" data-testid="tw-people-readonly">
          {readOnly}
        </Text>
      ) : (
        <Combobox store={combobox} onOptionSubmit={toggle} withinPortal={false}>
          <Combobox.Target withExpandedAttribute aria-activedescendant={(activeId ?? null) as string | undefined}>
            <TextInput
              ref={input}
              label="Add someone"
              placeholder="Type a login or a name"
              value={search}
              autoComplete="off"
              onChange={(e) => {
                setSearch(e.currentTarget.value)
                combobox.openDropdown()
                unhighlight()
              }}
              onClick={() => combobox.openDropdown()}
              onBlur={() => combobox.closeDropdown()}
              onKeyDown={(e) => {
                // Esc closes the list only, not a drawer or dialog around the picker.
                if (e.key === 'Escape' && combobox.dropdownOpened) {
                  e.stopPropagation()
                  combobox.closeDropdown()
                }
                // A held key must not go on unassigning people after the search text is gone.
                if (e.key === 'Backspace' && !e.repeat && search === '' && assigned.length) drop(assigned[assigned.length - 1]!)
                // Enter picks a person; it never submits a form around the picker.
                if (e.key === 'Enter') e.preventDefault()
                // Mantine moves the highlight after this handler.
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setTimeout(() => setActiveId(root.current?.querySelector('[role="option"][data-combobox-selected]')?.id), 0)
              }}
            />
          </Combobox.Target>
          <Combobox.Dropdown>
            <Combobox.Options aria-label="People who can be assigned" aria-multiselectable="true" mah={260} style={{ overflowY: 'auto' }}>
              {matched.length ? <Combobox.Group label="Matched to a profile">{matched.map(option)}</Combobox.Group> : null}
              {others.length ? <Combobox.Group label="Other people who can be assigned">{others.map(option)}</Combobox.Group> : null}
              {!shown.length ? <Combobox.Empty>{!answer ? (failed ?? 'Loading people…') : wanted ? 'No one matches.' : 'GitHub lists no one who can be assigned.'}</Combobox.Empty> : null}
            </Combobox.Options>
          </Combobox.Dropdown>
        </Combobox>
      )}

      {/* For screen readers: what happens elsewhere in the picker, where it wouldn't be announced. */}
      <VisuallyHidden>
        <span role="status" data-testid="tw-people-said">
          {[did, nobody, ...notApplied.map((l) => `GitHub did not add @${l}.`)].filter(Boolean).join(' ')}
        </span>
      </VisuallyHidden>
      {/* Mounted from the start, so a change in it is announced. */}
      <div role="status">
        {failed ? <Text size="sm">{failed}</Text> : null}
        {notes.map((n) => (
          <Text key={n} size="xs">
            {n}
          </Text>
        ))}
      </div>

      {onlyHere.length ? (
        <Text size="sm" data-testid="tw-only-here">
          Only in GameGrid: {onlyHere.join(', ')}
        </Text>
      ) : null}
      {unmatchedProfiles > 0 ? (
        <Text size="xs">
          {unmatchedProfiles === 1 ? '1 profile has' : `${unmatchedProfiles.toLocaleString('en-US')} profiles have`} no GitHub match.{' '}
          {settingsHref ? <a href={settingsHref}>Match profiles in Settings</a> : null}
        </Text>
      ) : null}
      {!readOnly && (answer || failed) ? (
        <Group gap="xs">
          {answer ? (
            <Text size="xs" c="dimmed">
              List from {time ? time(answer.fetchedAt) : answer.fetchedAt}
            </Text>
          ) : null}
          {onRefresh ? (
            <Button size="compact-xs" variant="subtle" onClick={onRefresh}>
              Refresh list
            </Button>
          ) : null}
        </Group>
      ) : null}
    </Stack>
  )
}
