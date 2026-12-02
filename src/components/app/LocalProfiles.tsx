'use client'

import { Badge, Button, Group, Stack, Text, TextInput } from '@mantine/core'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { createProfile, loadProfiles, markPicked, renameProfile, switchProfile, announceProfileChange } from './profileApi'
import type { ProfileRow } from './profileApi'

const MAX_NAME = 60

/**
 * The list of local profiles, in Settings: who is in use, switch, rename and add one. (The sidebar only shows the
 * name of the profile in use.) A profile has no password: it keeps one person's settings, views and recent items on
 * this computer.
 */
export function LocalProfiles() {
  const [state, setState] = useState<{ current: ProfileRow | null; profiles: ProfileRow[] } | null | 'failed'>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [adding, setAdding] = useState('')
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const back = useRef<string | null>(null)

  const reload = useCallback(async () => {
    const s = await loadProfiles()
    setState(s ?? 'failed')
  }, [])
  useEffect(() => {
    const t = setTimeout(() => void reload(), 0)
    return () => clearTimeout(t)
  }, [reload])

  // After a rename closes, the focus goes back to the Rename button of that row.
  useEffect(() => {
    if (renaming === null && back.current) {
      document.getElementById(`profile-rename-${back.current}`)?.focus()
      back.current = null
    }
  }, [renaming])

  if (state === null) return <Text size="sm">Loading…</Text>
  if (state === 'failed')
    return (
      <Group gap="xs">
        <Text size="sm" c="red" role="alert">
          Could not read the profiles.
        </Text>
        <Button size="compact-sm" variant="default" onClick={() => void reload()}>
          Try again
        </Button>
      </Group>
    )

  const { current, profiles } = state

  const goTo = async (p: ProfileRow) => {
    setBusy(true)
    setMsg(null)
    if (await switchProfile(p.id)) {
      markPicked()
      window.location.reload()
    } else {
      setBusy(false)
      setMsg({ text: 'Could not switch profile.', bad: true })
    }
  }

  const saveName = async (p: ProfileRow) => {
    const n = draft.trim()
    if (!n) return setMsg({ text: 'Give the profile a name.', bad: true })
    if (n.length > MAX_NAME) return setMsg({ text: `Use at most ${MAX_NAME} characters.`, bad: true })
    setBusy(true)
    const ok = await renameProfile(p.id, n)
    setBusy(false)
    if (!ok) return setMsg({ text: 'Could not rename it.', bad: true })
    back.current = String(p.id)
    setRenaming(null)
    setMsg({ text: `Renamed to “${n}”.`, bad: false })
    announceProfileChange()
    await reload()
  }

  const add = async () => {
    const n = adding.trim()
    if (!n) return setMsg({ text: 'Give the profile a name.', bad: true })
    if (n.length > MAX_NAME) return setMsg({ text: `Use at most ${MAX_NAME} characters.`, bad: true })
    setBusy(true)
    setMsg(null)
    const made = await createProfile(n)
    if (made && (await switchProfile(made.id))) {
      markPicked()
      window.location.reload()
      return
    }
    setBusy(false)
    setMsg({ text: 'Could not create it.', bad: true })
  }

  return (
    <Stack gap="sm" maw={560}>
      <Text size="sm" c="dimmed">
        A local profile keeps your own settings, saved views and recent items on this computer. There are no passwords: it is a convenience, not a lock.
      </Text>
      <ul aria-label="Local profiles" data-testid="profile-list" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {profiles.map((p) => {
          const inUse = String(p.id) === String(current?.id)
          return (
            <li key={p.id} data-testid="profile-row" data-current={inUse ? 'true' : 'false'} className="gg-note-card" style={{ padding: '6px 10px' }}>
              {renaming === String(p.id) ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    void saveName(p)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      back.current = String(p.id)
                      setRenaming(null)
                    }
                  }}
                >
                  <Group gap="xs" align="flex-end">
                    <TextInput size="xs" label="Profile name" data-testid="profile-rename-input" value={draft} maxLength={MAX_NAME + 20} data-autofocus autoFocus onChange={(e) => setDraft(e.currentTarget.value)} />
                    <Button type="submit" size="compact-md" loading={busy} data-testid="profile-rename-save">
                      Save
                    </Button>
                    <Button type="button" size="compact-md" variant="subtle" onClick={() => { back.current = String(p.id); setRenaming(null) }}>
                      Cancel
                    </Button>
                  </Group>
                </form>
              ) : (
                <Group gap="xs" justify="space-between" wrap="wrap">
                  <Group gap={8}>
                    <Text span fw={600} size="sm" data-testid="profile-name" style={{ overflowWrap: 'anywhere' }}>
                      {p.name}
                    </Text>
                    {inUse ? (
                      <Badge variant="light" data-testid="profile-in-use">
                        In use
                      </Badge>
                    ) : null}
                  </Group>
                  <Group gap={4}>
                    {inUse ? null : (
                      <Button size="compact-sm" variant="default" loading={busy} aria-label={`Switch to ${p.name}`} data-testid="profile-switch" onClick={() => void goTo(p)}>
                        Switch to
                      </Button>
                    )}
                    <Button
                      size="compact-sm"
                      variant="subtle"
                      id={`profile-rename-${p.id}`}
                      aria-label={`Rename ${p.name}`}
                      data-testid="profile-rename"
                      onClick={() => {
                        setDraft(p.name)
                        setMsg(null)
                        setRenaming(String(p.id))
                      }}
                    >
                      Rename
                    </Button>
                  </Group>
                </Group>
              )}
            </li>
          )
        })}
      </ul>
      <form
        aria-label="New profile"
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <Group gap="xs" align="flex-end">
          <TextInput size="xs" label="New profile name" data-testid="profile-new-name" value={adding} maxLength={MAX_NAME + 20} onChange={(e) => setAdding(e.currentTarget.value)} />
          <Button type="submit" size="compact-md" variant="default" loading={busy} data-testid="profile-create">
            Create and switch
          </Button>
        </Group>
      </form>
      <Text size="sm" role={msg?.bad ? 'alert' : 'status'} c={msg?.bad ? 'red' : 'dimmed'} data-testid="profile-message">
        {msg?.text ?? ''}
      </Text>
    </Stack>
  )
}
