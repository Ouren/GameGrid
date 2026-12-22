'use client'

import { Button, Card, Checkbox, Group, Stack, Text, TextInput, Title } from '@mantine/core'
import Link from 'next/link'
import React, { useEffect, useState } from 'react'

import { GameIcon } from './GameIcon'
import { alreadyPicked, createProfile, loadProfiles, markPicked, onProfileChange, switchProfile } from './profileApi'
import type { ProfileRow } from './profileApi'
import { useModalPause } from './runtimeActivity'
import { Tip } from './Tip'

type Profile = ProfileRow
interface State {
  profile: Profile | null
  profiles: Profile[]
}

async function load(): Promise<State | null> {
  const st = await loadProfiles()
  return st ? { profile: st.current, profiles: st.profiles } : null
}

const SKIP_COOKIE = 'gg_skip_picker'

/** "Don't ask again on this computer". A cookie, because cookies ignore the changing server port. */
export function getSkipPicker(): boolean {
  return typeof document !== 'undefined' && document.cookie.split(';').some((c) => c.trim() === `${SKIP_COOKIE}=1`)
}
/**
 * Turning asking back on applies from the next launch: this launch counts as answered, so the picker does not
 * open over the page the moment the gate next draws (on a slow machine, when its first load lands after the change).
 */
export function setSkipPicker(skip: boolean): void {
  document.cookie = `${SKIP_COOKIE}=${skip ? '1' : ''}; Path=/; Max-Age=${skip ? 60 * 60 * 24 * 365 : 0}; SameSite=Lax`
  if (!skip) markPicked()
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
    const t = setTimeout(() => void load().then(setState), 120)
    return () => clearTimeout(t)
  }, [])

  const mightAsk = !alreadyPicked() && !getSkipPicker()
  const showPicker = state !== 'loading' && state !== null && mightAsk && state.profiles.length >= 2
  useModalPause(showPicker)
  // Until the profile list is known, show the page (this matches the server render); the picker replaces it if needed.
  if (state === 'loading' || state === null || !showPicker) return <>{children}</>

  const choose = async (id: string | number) => {
    setError(null)
    if (await switchProfile(id)) {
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

/**
 * Who is using GameGrid, in the sidebar foot: just the name, linking to Settings > Local Profiles where profiles are
 * switched, renamed and added. Renders nothing when profiles are unavailable.
 */
export function ProfileFoot() {
  const [name, setName] = useState<string | null>(null)
  useEffect(() => {
    const read = () => void loadProfiles().then((st) => setName(st?.current?.name ?? null))
    const t = setTimeout(read, 120)
    const off = onProfileChange(read)
    return () => {
      clearTimeout(t)
      off()
    }
  }, [])
  if (!name) return null
  return (
    <Tip label="Profiles are in Settings">
      <Link prefetch={false} href="/settings#h-prof" className="gg-profilefoot" data-testid="profile-foot">
        <GameIcon name="person" size={16} />
        <span>
          Profile: <b data-testid="profile-foot-name">{name}</b>
        </span>
      </Link>
    </Tip>
  )
}
