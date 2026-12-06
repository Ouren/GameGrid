'use client'

import { Button, Group, Popover, Text, TextInput, UnstyledButton } from '@mantine/core'
import React, { useEffect, useRef, useState } from 'react'

import { MAX_VIEWS } from '@/prefs/filterState'

/** What every kind of saved view has; the rest is whatever the screen saves under the name. */
interface Named {
  id: string
  name: string
}

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`)

/** Why a name cannot be used, or null. Names are 1 to 60 characters and unique (ignoring case) per profile. */
function nameProblem(name: string, views: readonly Named[], exceptId?: string): string | null {
  const n = name.trim()
  if (!n) return 'Give the view a name.'
  if (n.length > 60) return 'Use at most 60 characters.'
  if (views.some((v) => v.id !== exceptId && v.name.toLowerCase() === n.toLowerCase())) return 'A view with that name already exists.'
  return null
}

/** From this many views on, the menu offers a box to find one by name. */
const SEARCH_FROM = 8

/**
 * Saved views (contract §3): the browser's layout, sort, filters, grouping and folder under a name, kept
 * in the profile preferences. One toolbar button opens the menu, so the toolbar keeps its height however
 * many views there are (up to 50): the list scrolls inside the menu and can be searched. Pick a name to
 * apply it; save the current state, rename, or delete (after a confirmation).
 */
export function SavedViews<V extends Named>({
  views,
  otherCount = 0,
  activeId,
  snapshot,
  onApply,
  onChange,
  onRefresh,
}: {
  views: V[]
  /** Views of other kinds kept in the same list: they count against the same limit. */
  otherCount?: number
  activeId: string | null
  snapshot: () => Omit<NoInfer<V>, 'id' | 'name'>
  onApply: (v: V) => void
  onChange: (next: V[]) => void
  /** A way to read the list again (the list also updates by itself): shown in the menu when given. */
  onRefresh?: () => void
}) {
  const [opened, setOpened] = useState(false)
  const [find, setFind] = useState('')
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameTo, setRenameTo] = useState('')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const list = useRef<HTMLDivElement>(null)
  const refocus = useRef(false)
  useEffect(() => {
    if (!refocus.current) return
    refocus.current = false
    list.current?.focus()
  })
  /** The control that had focus is about to disappear: hand focus to the menu body. */
  const keepFocus = () => {
    refocus.current = true
  }

  const active = views.find((v) => v.id === activeId) ?? null
  const q = find.trim().toLowerCase()
  const shown = q ? views.filter((v) => v.name.toLowerCase().includes(q)) : views

  const close = () => {
    setOpened(false)
    setFind('')
    setSaving(false)
    setRenaming(null)
    setConfirming(null)
    setError(null)
    setNote(null)
  }

  const save = () => {
    if (views.length + otherCount >= MAX_VIEWS) return setError(`You can keep up to ${MAX_VIEWS} saved views. Delete one first.`)
    const problem = nameProblem(name, views)
    if (problem) return setError(problem)
    const view = { id: newId(), name: name.trim(), ...snapshot() } as V
    onChange([...views, view])
    onApply(view)
    setName('')
    setFind('')
    keepFocus()
    setSaving(false)
    setError(null)
    setNote(`Saved view "${view.name}".`)
  }
  const rename = (v: V) => {
    const problem = nameProblem(renameTo, views, v.id)
    if (problem) return setError(problem)
    onChange(views.map((x) => (x.id === v.id ? { ...x, name: renameTo.trim() } : x)))
    keepFocus()
    setRenaming(null)
    setError(null)
    setNote(`Renamed to "${renameTo.trim()}".`)
  }
  const remove = (v: V) => {
    onChange(views.filter((x) => x.id !== v.id))
    keepFocus()
    setConfirming(null)
    setError(null)
    setNote(`Deleted view "${v.name}".`)
  }

  return (
    <Popover opened={opened} onChange={(o) => (o ? setOpened(true) : close())} position="bottom-start" width={380} shadow="md" trapFocus returnFocus withinPortal>
      <Popover.Target>
        <Button
          variant={active ? 'light' : 'default'}
          onClick={() => (opened ? close() : setOpened(true))}
          aria-haspopup="dialog"
          aria-expanded={opened}
          data-testid="view-menu"
          title={active ? active.name : undefined}
          rightSection={<span aria-hidden="true">{'▾'}</span>}
        >
          {/* Long names are cut here: overriding the label's display would stop Mantine centring it. */}
          <span style={{ display: 'block', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: 1.4 }}>
            {active ? (
              `View: ${active.name}`
            ) : views.length ? (
              <>
                Saved views (<span className="gg-num">{views.length}</span>)
              </>
            ) : (
              'Saved views'
            )}
          </span>
        </Button>
      </Popover.Target>
      <Popover.Dropdown data-testid="saved-views" aria-label="Saved views" p="sm">
        <div ref={list} tabIndex={-1} style={{ outline: 'none' }}>
          {views.length >= SEARCH_FROM ? (
            <TextInput
              size="xs"
              mb={6}
              aria-label="Find a view by name"
              placeholder="Find a view"
              data-testid="view-search"
              data-autofocus
              value={find}
              onChange={(e) => setFind(e.currentTarget.value)}
            />
          ) : null}

          {views.length === 0 ? (
            <Text size="sm" mb={6}>
              No saved views yet. Set up filters, sorting or grouping, then save them under a name.
            </Text>
          ) : shown.length === 0 ? (
            <Text size="sm" mb={6} role="status" data-testid="view-no-match">
              No view matches &ldquo;{find.trim()}&rdquo;.
            </Text>
          ) : (
            <ul data-testid="view-list" aria-label="Your saved views" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 'min(300px, 45vh)', overflowY: 'auto' }}>
              {shown.map((v) => {
                const isActive = v.id === activeId
                return (
                  <li
                    key={v.id}
                    data-testid="view-item"
                    data-name={v.name}
                    data-active={isActive ? 'true' : undefined}
                    aria-current={isActive ? 'true' : undefined}
                    style={{ borderBottom: '1px solid var(--mantine-color-default-border)', padding: '2px 0' }}
                  >
                    {renaming === v.id ? (
                      <form
                        aria-label={`Rename ${v.name}`}
                        onSubmit={(e) => {
                          e.preventDefault()
                          rename(v)
                        }}
                      >
                        <Group gap="xs" align="center" wrap="nowrap">
                          <TextInput
                            size="xs"
                            style={{ flex: 1 }}
                            aria-label={`New name for ${v.name}`}
                            data-testid="view-rename-input"
                            autoFocus
                            value={renameTo}
                            maxLength={60}
                            onChange={(e) => setRenameTo(e.currentTarget.value)}
                          />
                          <Button size="compact-sm" type="submit" data-testid="view-rename-confirm">
                            Save
                          </Button>
                          <Button
                            size="compact-sm"
                            type="button"
                            variant="subtle"
                            onClick={() => {
                              keepFocus()
                              setRenaming(null)
                            }}
                          >
                            Cancel
                          </Button>
                        </Group>
                      </form>
                    ) : confirming === v.id ? (
                      <Group gap="xs" align="center" wrap="nowrap" role="group" aria-label={`Delete view ${v.name}?`}>
                        <Text size="sm" style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                          Delete &ldquo;{v.name}&rdquo;?
                        </Text>
                        <Button size="compact-sm" color="red" data-testid="view-delete-confirm" onClick={() => remove(v)}>
                          Delete
                        </Button>
                        <Button
                          size="compact-sm"
                          variant="subtle"
                          autoFocus
                          onClick={() => {
                            keepFocus()
                            setConfirming(null)
                          }}
                        >
                          Keep
                        </Button>
                      </Group>
                    ) : (
                      <Group gap="xs" align="center" wrap="nowrap">
                        <UnstyledButton
                          data-testid="view-apply"
                          aria-label={`Apply view ${v.name}${isActive ? ', applied now' : ''}`}
                          title={v.name}
                          onClick={() => {
                            onApply(v)
                            close()
                          }}
                          style={{ flex: 1, minWidth: 0, minHeight: 28, display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: isActive ? 700 : 400 }}
                        >
                          <span aria-hidden="true" style={{ width: 14, flex: '0 0 14px' }}>
                            {isActive ? '✓' : ''}
                          </span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.name}</span>
                        </UnstyledButton>
                        <Button
                          size="compact-sm"
                          variant="subtle"
                          data-testid="view-rename"
                          aria-label={`Rename view ${v.name}`}
                          onClick={() => {
                            setRenaming(v.id)
                            setConfirming(null)
                            setRenameTo(v.name)
                            setError(null)
                          }}
                        >
                          Rename
                        </Button>
                        <Button
                          size="compact-sm"
                          variant="subtle"
                          color="red"
                          data-testid="view-delete"
                          aria-label={`Delete view ${v.name}`}
                          onClick={() => {
                            setConfirming(v.id)
                            setRenaming(null)
                          }}
                        >
                          Delete
                        </Button>
                      </Group>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          <div style={{ paddingTop: 8 }}>
            <Group gap="xs" wrap="wrap">
              {onRefresh ? (
                <Button
                  variant="subtle"
                  size="compact-md"
                  data-testid="view-refresh"
                  onClick={() => {
                    onRefresh()
                    close()
                  }}
                >
                  Refresh the list
                </Button>
              ) : null}
              <Button
                variant="default"
                size="compact-md"
                aria-expanded={saving}
                onClick={() => {
                  setSaving(!saving)
                  setError(null)
                  setNote(null)
                }}
                data-testid="view-save"
              >
                Save current view…
              </Button>
            </Group>
            {saving ? (
              <form
                aria-label="Save view"
                onSubmit={(e) => {
                  e.preventDefault()
                  save()
                }}
              >
                <Group gap="xs" align="flex-end" wrap="nowrap" mt="xs">
                  <TextInput size="xs" style={{ flex: 1 }} label="View name" data-testid="view-name" autoFocus value={name} maxLength={60} onChange={(e) => setName(e.currentTarget.value)} />
                  <Button size="compact-md" type="submit" data-testid="view-save-confirm">
                    Save
                  </Button>
                </Group>
              </form>
            ) : null}
            {error ? (
              <Text size="sm" c="red" role="alert" mt={4} data-testid={error.startsWith('You can keep up to') ? 'view-limit-message' : 'view-error'}>
                {error}
              </Text>
            ) : null}
            {note ? (
              <Text size="xs" role="status" mt={4} style={{ overflowWrap: 'anywhere' }}>
                {note}
              </Text>
            ) : null}
          </div>
        </div>
      </Popover.Dropdown>
    </Popover>
  )
}
