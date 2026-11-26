'use client'

import { Button, Card, Checkbox, Group, NativeSelect, Stack, Text, TextInput, Title } from '@mantine/core'
import React, { useEffect, useState } from 'react'

import { GameIcon } from './GameIcon'
import { useModalPause } from './runtimeActivity'
import { Tip } from './Tip'

interface Profile {
  id: string | number
  name: string
}
interface State {
  profile: Profile | null
  profiles: Profile[]
}

async function load(): Promise<State | null> {
  try {
    const res = await fetch('/profiles/current', { cache: 'no-store' })
    if (!res.ok) return null
    const b = (await res.json()) as Partial<State> | null
    return { profile: b?.profile ?? null, profiles: b?.profiles ?? [] }
  } catch {
    return null
  }
}

const json = { 'Content-Type': 'application/json' }

async function switchTo(id: string | number): Promise<boolean> {
  const res = await fetch('/profiles/current', { method: 'POST', headers: json, body: JSON.stringify({ id }) }).catch(() => null)
  return !!res?.ok
}

async function createProfile(name: string): Promise<Profile | null> {
  const res = await fetch('/api/profiles', { method: 'POST', headers: json, body: JSON.stringify({ name }) }).catch(() => null)
  if (!res?.ok) return null
  const b = (await res.json()) as { doc?: Profile }
  return b.doc ?? null
}

const SKIP_COOKIE = 'gg_skip_picker'
const PICKED_KEY = 'gg.picked'

/** "Don't ask again on this computer". A cookie, because cookies ignore the changing server port. */
export function getSkipPicker(): boolean {
  return typeof document !== 'undefined' && document.cookie.split(';').some((c) => c.trim() === `${SKIP_COOKIE}=1`)
}
export function setSkipPicker(skip: boolean): void {
  document.cookie = `${SKIP_COOKIE}=${skip ? '1' : ''}; Path=/; Max-Age=${skip ? 60 * 60 * 24 * 365 : 0}; SameSite=Lax`
}
function markPicked(): void {
  try {
    sessionStorage.setItem(PICKED_KEY, '1')
  } catch {
    /* private mode: the picker may show again on the next page load */
  }
}
const alreadyPicked = () => {
  try {
    return sessionStorage.getItem(PICKED_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * Local profiles (B2): named, no passwords. One profile opens directly. With two or more, launch
 * asks "Who is using GameGrid?" unless the user ticked "Don't ask again on this computer" (Settings
 * turns the prompt back on). The choice is remembered for the rest of this launch.
 */
export function ProfileGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<State | null | 'loading'>('loading')
  const [name, setName] = useState('')
  const [remember, setRemember] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const t = setTimeout(() => void load().then(setState), 0)
    return () => clearTimeout(t)
  }, [])

  const mightAsk = !alreadyPicked() && !getSkipPicker()
  const showPicker = state !== 'loading' && state !== null && mightAsk && state.profiles.length >= 2
  useModalPause(showPicker)
  // Until the profile list is known, show the page (this matches the server render); the picker replaces it if needed.
  if (state === 'loading' || state === null || !showPicker) return <>{children}</>

  const choose = async (id: string | number) => {
    setError(null)
    if (await switchTo(id)) {
      if (remember) setSkipPicker(true)
      markPicked()
      window.location.reload()
    } else setError('Could not switch profile.')
  }
  const create = async () => {
    setError(null)
    const p = await createProfile(name.trim())
    if (p) await choose(p.id)
    else setError('Could not create the profile.')
  }

  return (
    <Card withBorder maw={480} mx="auto" mt="xl" data-testid="profile-gate" role="dialog" aria-labelledby="pg-h">
      <Stack>
        <Group gap="sm" wrap="nowrap">
          <GameIcon name="person" size={32} />
          <Title order={1} size="h2" id="pg-h">
            Who is using GameGrid?
          </Title>
        </Group>
        <Text size="sm" c="dimmed">
          A profile keeps your own settings and recent items on this computer. There are no passwords.
        </Text>
        {state.profiles.map((p) => (
          <Button key={p.id} variant={String(p.id) === String(state.profile?.id) ? 'filled' : 'default'} onClick={() => void choose(p.id)} data-testid="profile-choice">
            {p.name}
          </Button>
        ))}
        <Checkbox label="Don't ask again on this computer" checked={remember} onChange={(e) => setRemember(e.currentTarget.checked)} data-testid="profile-remember" />
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim()) void create()
          }}
        >
          <Group align="flex-end">
            <TextInput label="New profile name" data-testid="profile-new-name" value={name} onChange={(e) => setName(e.currentTarget.value)} />
            <Button type="submit" disabled={!name.trim()} data-testid="profile-create">
              Create
            </Button>
          </Group>
        </form>
        {error ? (
          <Text c="red" role="alert">
            {error}
          </Text>
        ) : null}
      </Stack>
    </Card>
  )
}

/** Switch, create or rename from the navigation bar. Renders nothing when profiles are unavailable. */
export function ProfileBar() {
  const [state, setState] = useState<State | null>(null)
  const [mode, setMode] = useState<'idle' | 'new' | 'rename'>('idle')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void load().then(setState)
  }, [])
  if (!state?.profile) return null
  const current = state.profile

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    const n = name.trim()
    if (!n) return
    if (mode === 'new') {
      const p = await createProfile(n)
      if (p && (await switchTo(p.id))) {
        markPicked()
        window.location.reload()
      }
      else setError('Could not create it.')
    } else {
      const res = await fetch(`/api/profiles/${encodeURIComponent(String(current.id))}`, { method: 'PATCH', headers: json, body: JSON.stringify({ name: n }) }).catch(() => null)
      if (res?.ok) {
        setMode('idle')
        void load().then(setState)
      } else setError('Could not rename it.')
    }
  }

  return (
    <Stack gap={4} mb="sm" data-testid="profile-bar">
      <NativeSelect
        label="Profile"
        size="xs"
        data-testid="profile-select"
        value={String(current.id)}
        onChange={(e) => void switchTo(e.currentTarget.value).then((ok) => { if (ok) { markPicked(); window.location.reload() } })}
        data={state.profiles.map((p) => ({ value: String(p.id), label: p.name }))}
      />
      {mode === 'idle' ? (
        <Group gap={4}>
          <Tip label="Create another profile and switch to it">
            <Button size="compact-sm" variant="subtle" onClick={() => { setName(''); setMode('new') }}>
              New
            </Button>
          </Tip>
          <Tip label="Rename the current profile">
            <Button size="compact-sm" variant="subtle" onClick={() => { setName(current.name); setMode('rename') }}>
              Rename
            </Button>
          </Tip>
        </Group>
      ) : (
        <form onSubmit={(e) => void submit(e)}>
          <TextInput size="xs" aria-label={mode === 'new' ? 'New profile name' : 'Profile name'} value={name} onChange={(e) => setName(e.currentTarget.value)} />
          <Group gap={4} mt={4}>
            <Button size="compact-sm" type="submit">
              {mode === 'new' ? 'Create' : 'Save'}
            </Button>
            <Button size="compact-sm" variant="subtle" onClick={() => setMode('idle')}>
              Cancel
            </Button>
          </Group>
        </form>
      )}
      {error ? (
        <Text size="xs" c="red" role="alert">
          {error}
        </Text>
      ) : null}
    </Stack>
  )
}
