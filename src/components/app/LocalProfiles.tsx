'use client'

import { Badge, Button, Group, NativeSelect, Stack, Text, TextInput } from '@mantine/core'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { profileFactsFor } from './profileActions'
import { createProfile, deleteProfile, loadProfiles, markPicked, renameProfile, switchProfile, announceProfileChange } from './profileApi'
import type { ProfileRow } from './profileApi'
import { deleteWarning } from './profileView'
import type { ProfileFacts } from './profileView'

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
  // Deleting: which profile, what it is used by (counted when asked), and who to switch to if it is the one in use.
  const [deleting, setDeleting] = useState<{ id: string; facts: ProfileFacts | null | 'loading'; switchTo: string } | null>(null)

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
    if (renaming === null && deleting === null && back.current) {
      document.getElementById(back.current)?.focus()
      back.current = null
    }
  }, [renaming, deleting])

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
    back.current = `profile-rename-${p.id}`
    setRenaming(null)
    setMsg({ text: `Renamed to “${n}”.`, bad: false })
    announceProfileChange()
    await reload()
  }

  const askDelete = async (p: ProfileRow) => {
    setMsg(null)
    setRenaming(null)
    const other = profiles.find((x) => String(x.id) !== String(p.id))
    setDeleting({ id: String(p.id), facts: 'loading', switchTo: String(other?.id ?? '') })
    const facts = await profileFactsFor(Number(p.id))
    setDeleting((d) => (d && d.id === String(p.id) ? { ...d, facts } : d))
  }

  const confirmDelete = async (p: ProfileRow) => {
    if (!deleting) return
    setBusy(true)
    const wasInUse = String(p.id) === String(current?.id)
    const target = deleting.switchTo
    const r = await deleteProfile(p.id)
    if (!r.ok) {
      setBusy(false)
      setDeleting(null)
      return setMsg({ text: r.error, bad: true })
    }
    // The profile in use is gone: go to the one that was chosen, and reload so nothing keeps the old one.
    if (wasInUse && target) await switchProfile(target)
    markPicked()
    if (wasInUse) {
      window.location.reload()
      return
    }
    setBusy(false)
    setDeleting(null)
    setMsg({ text: `Deleted “${p.name}”.`, bad: false })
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
                      back.current = `profile-rename-${p.id}`
                      setRenaming(null)
                    }
                  }}
                >
                  <Group gap="xs" align="flex-end">
                    <TextInput size="xs" label="Profile name" data-testid="profile-rename-input" value={draft} maxLength={MAX_NAME + 20} data-autofocus autoFocus onChange={(e) => setDraft(e.currentTarget.value)} />
                    <Button type="submit" size="compact-md" loading={busy} data-testid="profile-rename-save">
                      Save
                    </Button>
                    <Button type="button" size="compact-md" variant="subtle" onClick={() => { back.current = `profile-rename-${p.id}`; setRenaming(null) }}>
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
                    {profiles.length < 2 ? null : (
                      <Button size="compact-sm" variant="subtle" color="red" id={`profile-delete-${p.id}`} aria-label={`Delete ${p.name}`} data-testid="profile-delete" onClick={() => void askDelete(p)}>
                        Delete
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
              {deleting?.id === String(p.id) ? (
                <div data-testid="profile-delete-panel" role="group" aria-label={`Delete ${p.name}?`} style={{ marginTop: 8 }}>
                  {deleting.facts === 'loading' ? (
                    <Text size="sm" role="status">
                      Counting what it is used by…
                    </Text>
                  ) : deleting.facts === null ? (
                    <Text size="sm" role="alert">
                      It can’t be deleted now: it may already be gone. Reload the list.
                    </Text>
                  ) : (
                    <Stack gap={6}>
                      {deleteWarning(p.name, deleting.facts, {
                        inUse,
                        switchTo: profiles.find((x) => String(x.id) === deleting.switchTo)?.name,
                      }).map((line, i) => (
                        <Text key={i} size="sm" data-testid="profile-delete-line">
                          {line}
                        </Text>
                      ))}
                      {inUse ? (
                        <NativeSelect
                          size="xs"
                          label="Then switch to"
                          data-testid="profile-delete-switch-to"
                          value={deleting.switchTo}
                          onChange={(e) => setDeleting({ ...deleting, switchTo: e.currentTarget.value })}
                          data={profiles.filter((x) => String(x.id) !== String(p.id)).map((x) => ({ value: String(x.id), label: x.name }))}
                        />
                      ) : null}
                    </Stack>
                  )}
                  <Group gap="xs" mt={6}>
                    {deleting.facts && deleting.facts !== 'loading' ? (
                      <Button size="compact-sm" color="red" loading={busy} data-testid="profile-delete-confirm" onClick={() => void confirmDelete(p)}>
                        Yes, delete {p.name}
                      </Button>
                    ) : null}
                    <Button
                      size="compact-sm"
                      variant="subtle"
                      data-testid="profile-delete-keep"
                      onClick={() => {
                        back.current = `profile-delete-${p.id}`
                        setDeleting(null)
                      }}
                    >
                      Keep it
                    </Button>
                  </Group>
                </div>
              ) : null}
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
