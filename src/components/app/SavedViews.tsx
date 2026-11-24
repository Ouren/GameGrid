'use client'

import { Button, Group, Stack, Text, TextInput } from '@mantine/core'
import React, { useState } from 'react'

import { MAX_VIEWS } from '@/prefs/filterState'
import type { SavedView } from '@/prefs/filterState'

type Snapshot = Omit<SavedView, 'id' | 'name'>

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`)

/** Why a name cannot be used, or null. Names are 1 to 60 characters and unique (ignoring case) per profile. */
function nameProblem(name: string, views: SavedView[], exceptId?: string): string | null {
  const n = name.trim()
  if (!n) return 'Give the view a name.'
  if (n.length > 60) return 'Use at most 60 characters.'
  if (views.some((v) => v.id !== exceptId && v.name.toLowerCase() === n.toLowerCase())) return 'A view with that name already exists.'
  return null
}

/**
 * Saved views (contract §3): the browser's layout, sort, filters and folder under a name, stored in
 * the profile preferences. Save the current state, apply, rename, delete; the applied view is marked.
 */
export function SavedViews({ views, activeId, snapshot, onApply, onChange }: { views: SavedView[]; activeId: string | null; snapshot: () => Snapshot; onApply: (v: SavedView) => void; onChange: (next: SavedView[]) => void }) {
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameTo, setRenameTo] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const save = () => {
    if (views.length >= MAX_VIEWS) return setError(`You can keep up to ${MAX_VIEWS} saved views. Delete one first.`)
    const problem = nameProblem(name, views)
    if (problem) return setError(problem)
    const view: SavedView = { id: newId(), name: name.trim(), ...snapshot() }
    onChange([...views, view])
    onApply(view)
    setName('')
    setSaving(false)
    setError(null)
    setNote(`Saved view "${view.name}".`)
  }
  const rename = (v: SavedView) => {
    const problem = nameProblem(renameTo, views, v.id)
    if (problem) return setError(problem)
    onChange(views.map((x) => (x.id === v.id ? { ...x, name: renameTo.trim() } : x)))
    setRenaming(null)
    setError(null)
    setNote(`Renamed to "${renameTo.trim()}".`)
  }

  return (
    <div data-testid="saved-views" role="group" aria-label="Saved views">
      <Group gap="xs" mb={4}>
        <Button variant="default" size="compact-sm" onClick={() => { setSaving((s) => !s); setError(null) }} aria-expanded={saving} data-testid="view-save">
          Save view
        </Button>
        {saving ? (
          <form
            aria-label="Save view"
            onSubmit={(e) => {
              e.preventDefault()
              save()
            }}
          >
            <Group gap="xs" align="flex-end">
              <TextInput label="View name" data-testid="view-name" value={name} maxLength={60} onChange={(e) => setName(e.currentTarget.value)} />
              <Button type="submit" data-testid="view-save-confirm">
                Save
              </Button>
            </Group>
          </form>
        ) : null}
      </Group>
      {error ? (
        <Text size="sm" c="red" role="alert" data-testid={error.startsWith('You can keep up to') ? 'view-limit-message' : 'view-error'}>
          {error}
        </Text>
      ) : null}
      {note ? (
        <Text size="sm" role="status">
          {note}
        </Text>
      ) : null}
      {views.length > 0 ? (
        <Stack gap={4} component="ul" role="list" aria-label="Your saved views" data-testid="view-list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {views.map((v) => {
            const active = v.id === activeId
            return (
              <li key={v.id} data-testid="view-item" data-name={v.name} data-active={active ? 'true' : undefined} aria-current={active ? 'true' : undefined}>
                <Group gap={6}>
                  {renaming === v.id ? (
                    <form
                      aria-label={`Rename ${v.name}`}
                      onSubmit={(e) => {
                        e.preventDefault()
                        rename(v)
                      }}
                    >
                      <Group gap={4}>
                        <TextInput size="xs" aria-label={`New name for ${v.name}`} data-testid="view-rename-input" value={renameTo} maxLength={60} onChange={(e) => setRenameTo(e.currentTarget.value)} />
                        <Button size="compact-sm" type="submit" data-testid="view-rename-confirm">
                          Save name
                        </Button>
                        <Button size="compact-sm" variant="subtle" onClick={() => setRenaming(null)}>
                          Cancel
                        </Button>
                      </Group>
                    </form>
                  ) : (
                    <>
                      <Text span size="sm" fw={active ? 700 : 400}>
                        {active ? <span aria-hidden="true">{'▸'} </span> : null}
                        {v.name}
                        {active ? <Text span size="xs"> (applied)</Text> : null}
                      </Text>
                      <Button size="compact-sm" variant="default" onClick={() => onApply(v)} data-testid="view-apply" aria-label={`Apply view ${v.name}`}>
                        Apply
                      </Button>
                      <Button size="compact-sm" variant="subtle" data-testid="view-rename" aria-label={`Rename view ${v.name}`} onClick={() => { setRenaming(v.id); setRenameTo(v.name); setError(null) }}>
                        Rename
                      </Button>
                      <Button size="compact-sm" variant="subtle" color="red" data-testid="view-delete" aria-label={`Delete view ${v.name}`} onClick={() => { onChange(views.filter((x) => x.id !== v.id)); setNote(`Deleted view "${v.name}".`) }}>
                        Delete
                      </Button>
                    </>
                  )}
                </Group>
              </li>
            )
          })}
        </Stack>
      ) : null}
    </div>
  )
}
