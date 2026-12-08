'use client'

import { Button, Group, NativeSelect, Stack, Text, TextInput, Title } from '@mantine/core'
import React, { useState } from 'react'

import { BUILT_IN_HIGHLIGHT_SUGGESTIONS, HIGHLIGHT_COLORS, HIGHLIGHT_ICONS, MAX_HIGHLIGHT_RULES, MAX_HIGHLIGHT_WORD } from '@/model/highlightSchema'
import type { HighlightRule } from '@/model/highlightSchema'
import { usePrefs } from '@/prefs/PrefsProvider'
import type { FilterGroup } from '@/prefs/filterState'

import { ConfirmAction } from './ConfirmAction'
import { EmptyState } from './EmptyState'
import { FilterBar } from './FilterBar'
import { HighlightBadge } from './HighlightBadge'

const ICON_LABEL: Record<(typeof HIGHLIGHT_ICONS)[number], string> = { alert: 'Alert (!)', warn: 'Warning (triangle)', info: 'Info (i)', check: 'Check (tick)', star: 'Star' }
const LIMIT_TEXT = `You can have up to ${MAX_HIGHLIGHT_RULES} highlight rules. Delete one first.`

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`)

interface Draft {
  id: string | null
  name: string
  when: FilterGroup
  word: string
  icon: HighlightRule['style']['icon']
  color: HighlightRule['style']['color']
}

const blank = (): Draft => ({ id: null, name: '', when: { mode: 'all', clauses: [] }, word: '', icon: 'warn', color: 'orange' })

/**
 * Highlights (contract section 8): rules that put an icon, a word and a colour on files that match a
 * filter. Each rule's condition is built with the same chip editor as the file filters. Rules are
 * checked in order and the first match wins; the suggestions are offered but never on by default.
 */
export function HighlightsSettings() {
  const { prefs, set } = usePrefs()
  const rules = prefs.highlights
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<{ text: string; limit: boolean } | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const save = (next: HighlightRule[]) => set('highlights', next as never)

  const open = (d: Draft) => {
    setError(null)
    setNote(null)
    setDraft(d)
  }
  const add = () => (rules.length >= MAX_HIGHLIGHT_RULES ? setError({ text: LIMIT_TEXT, limit: true }) : open(blank()))

  const commit = () => {
    if (!draft) return
    const name = draft.name.trim()
    const word = draft.word.trim()
    if (!name) return setError({ text: 'Give the rule a name.', limit: false })
    if (!word) return setError({ text: 'Give the rule a word to show on the file.', limit: false })
    if (word.length > MAX_HIGHLIGHT_WORD) return setError({ text: `Use at most ${MAX_HIGHLIGHT_WORD} characters for the word.`, limit: false })
    const rule: HighlightRule = { id: draft.id ?? newId(), name: name.slice(0, 60), when: draft.when, style: { icon: draft.icon, word, color: draft.color } }
    if (draft.id === null && rules.length >= MAX_HIGHLIGHT_RULES) return setError({ text: LIMIT_TEXT, limit: true })
    save(draft.id === null ? [...rules, rule] : rules.map((r) => (r.id === draft.id ? rule : r)))
    setNote(`Saved rule "${rule.name}".`)
    setDraft(null)
    setError(null)
  }

  const move = (i: number, d: -1 | 1) => {
    const j = i + d
    if (j < 0 || j >= rules.length) return
    const next = [...rules]
    ;[next[i], next[j]] = [next[j], next[i]]
    save(next)
    setNote(`Moved "${rules[i].name}" ${d < 0 ? 'up' : 'down'}.`)
  }

  const addSuggestion = (s: HighlightRule) => {
    if (rules.length >= MAX_HIGHLIGHT_RULES) return setError({ text: LIMIT_TEXT, limit: true })
    save([...rules, { ...s, id: newId() }])
    setError(null)
    setNote(`Added "${s.name}".`)
  }
  const suggestions = BUILT_IN_HIGHLIGHT_SUGGESTIONS.filter((s) => !rules.some((r) => r.name === s.name))

  return (
    <section aria-labelledby="h-hl" data-testid="highlights-section">
      <Title order={2} size="h3" id="h-hl" mb={4}>
        Highlights
      </Title>
      <Text size="sm" c="dimmed" mb="xs">
        Mark matching files with an icon and word. Checked top to bottom; first match wins.
      </Text>

      {rules.length === 0 ? (
        <EmptyState icon="naming" compact testId="highlights-empty">
          No highlight rules yet.
        </EmptyState>
      ) : null}
      <Stack gap={4} component="ul" aria-label="Highlight rules, in the order they are checked" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {rules.map((r, i) => (
          <li key={r.id} data-testid="highlight-rule" data-name={r.name}>
            <Group gap={6}>
              <Text span size="sm" fw={600}>
                {i + 1}. {r.name}
              </Text>
              <HighlightBadge h={{ icon: r.style.icon, word: r.style.word, color: r.style.color, name: r.name }} />
              <Text span size="xs" c="dimmed">
                {r.when.clauses.length === 0 ? 'every file' : `${r.when.clauses.length} condition${r.when.clauses.length === 1 ? '' : 's'}, ${r.when.mode === 'any' ? 'any' : 'all'}`}
              </Text>
              <Button size="compact-sm" variant="default" data-testid="highlight-edit" aria-label={`Edit rule ${r.name}`} onClick={() => open({ id: r.id, name: r.name, when: r.when, word: r.style.word, icon: r.style.icon, color: r.style.color })}>
                Edit
              </Button>
              <Button size="compact-sm" variant="subtle" data-testid="highlight-up" disabled={i === 0} aria-label={`Move ${r.name} up`} onClick={() => move(i, -1)}>
                Up
              </Button>
              <Button size="compact-sm" variant="subtle" data-testid="highlight-down" disabled={i === rules.length - 1} aria-label={`Move ${r.name} down`} onClick={() => move(i, 1)}>
                Down
              </Button>
              <ConfirmAction
                label="Delete"
                ariaLabel={`Delete rule ${r.name}`}
                prompt={`Delete "${r.name}"?`}
                confirmLabel="Yes, delete"
                cancelLabel="Keep"
                size="compact-sm"
                groupLabel={`Delete rule ${r.name}`}
                triggerTestId="highlight-delete"
                confirmTestId="highlight-delete-confirm"
                cancelTestId="highlight-delete-keep"
                onConfirm={() => {
                  save(rules.filter((x) => x.id !== r.id))
                  setNote(`Deleted "${r.name}".`)
                  if (draft?.id === r.id) setDraft(null)
                }}
              />
            </Group>
          </li>
        ))}
      </Stack>

      <Group mt="xs" gap="xs">
        <Button variant="default" onClick={add} data-testid="highlight-add">
          Add rule
        </Button>
      </Group>

      {error ? (
        <Text size="sm" c="red" role="alert" data-testid={error.limit ? 'highlight-limit-message' : 'highlight-error'}>
          {error.text}
        </Text>
      ) : null}
      {note ? (
        <Text size="sm" role="status">
          {note}
        </Text>
      ) : null}

      {draft ? (
        <div role="group" aria-label={draft.id === null ? 'New highlight rule' : 'Edit highlight rule'} data-testid="highlight-editor">
          <Stack gap="xs" mt="sm" maw={640}>
            <TextInput label="Rule name" data-testid="highlight-name" value={draft.name} maxLength={60} onChange={(e) => setDraft({ ...draft, name: e.currentTarget.value })} />
            <div>
              <Text size="sm" fw={500} mb={2}>
                When a file matches
              </Text>
              <FilterBar idPrefix="hl-" group={draft.when} onChange={(when) => setDraft({ ...draft, when })} />
              {draft.when.clauses.length === 0 ? <Text size="xs" c="dimmed">Matches every file not claimed by an earlier rule.</Text> : null}
            </div>
            <Group align="flex-end" gap="xs">
              <TextInput label="Word shown on the file" data-testid="highlight-word" value={draft.word} maxLength={MAX_HIGHLIGHT_WORD} onChange={(e) => setDraft({ ...draft, word: e.currentTarget.value })} />
              <NativeSelect label="Icon" data-testid="highlight-icon" value={draft.icon} onChange={(e) => setDraft({ ...draft, icon: e.currentTarget.value as Draft['icon'] })} data={HIGHLIGHT_ICONS.map((i) => ({ value: i, label: ICON_LABEL[i] }))} />
              <NativeSelect label="Colour" data-testid="highlight-color" value={draft.color} onChange={(e) => setDraft({ ...draft, color: e.currentTarget.value as Draft['color'] })} data={[...HIGHLIGHT_COLORS]} />
            </Group>
            <Group gap="xs">
              <Text size="sm">Preview:</Text>
              <HighlightBadge h={{ icon: draft.icon, word: draft.word.trim() || 'Word', color: draft.color, name: draft.name || 'Rule' }} />
            </Group>
            <Group>
              <Button type="button" onClick={commit} data-testid="highlight-save">
                Save rule
              </Button>
              <Button type="button" variant="subtle" onClick={() => { setDraft(null); setError(null) }}>
                Cancel
              </Button>
            </Group>
          </Stack>
        </div>
      ) : null}

      {suggestions.length > 0 ? (
        <div data-testid="highlight-suggestions">
          <Text size="sm" fw={600} mt="md" mb={2}>
            Suggestions
          </Text>
          <Stack gap={4} component="ul" aria-label="Suggested rules" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {suggestions.map((s) => (
              <li key={s.id} data-testid="highlight-suggestion" data-name={s.name}>
                <Group gap={6}>
                  <Text span size="sm">
                    {s.name}
                  </Text>
                  <HighlightBadge h={{ icon: s.style.icon, word: s.style.word, color: s.style.color, name: s.name }} />
                  <Button size="compact-sm" variant="default" data-testid="highlight-suggestion-add" aria-label={`Add the suggested rule ${s.name}`} onClick={() => addSuggestion(s)}>
                    Add
                  </Button>
                </Group>
              </li>
            ))}
          </Stack>
        </div>
      ) : null}
    </section>
  )
}
