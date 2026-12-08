'use client'

import { Alert, Badge, Button, Code, Group, Stack, Text } from '@mantine/core'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { GithubClientId } from './GithubClientId'
import { checkMessage, connectState, pollStep, signInError, STORE_PROBLEM, type CheckReport, type ConnectState, type GithubStatus, type Pending } from './githubView'
import { Tip } from './Tip'
import { ServiceTitle } from './TrackerMark'
import { useGithubStatus } from './useGithubStatus'

const post = (path: string) => fetch(path, { method: 'POST', cache: 'no-store' }).then((r) => r.json() as Promise<Record<string, unknown>>)

const POLLER_LABEL: Record<GithubStatus['poller'], string> = {
  idle: 'Idle',
  polling: 'Checking GitHub',
  'needs-signin': 'Needs sign-in',
  'not-configured': 'Not configured',
  paused: 'Paused',
}

const BADGE: Record<ConnectState, { color: string; text: string }> = {
  'desktop-only': { color: 'gray', text: 'Desktop app only' },
  'not-configured': { color: 'gray', text: 'Not configured' },
  'store-problem': { color: 'orange', text: 'Sign-in unreadable' },
  'signed-in': { color: 'green', text: 'Signed in' },
  'needs-signin': { color: 'orange', text: 'Needs sign-in' },
  'signed-out': { color: 'gray', text: 'Signed out' },
}

/**
 * "Connect GitHub" (Settings). Device-code sign-in: the browser only ever sees the short user code
 * and the verification link. Tokens stay in the desktop app's main process.
 */
export function GithubConnect() {
  const { status, failed, reload } = useGithubStatus()
  const [pending, setPending] = useState<Pending | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [otherApp, setOtherApp] = useState(false)

  const [starting, setStarting] = useState(false)
  const [checking, setChecking] = useState(false)
  /** Bumped by anything newer than a running check, so its late result can't replace what came after. */
  const latest = useRef(0)

  // A page opened while a code is waiting shows it again. Only a status just read counts: an older
  // one may still name a code that has since been replaced.
  const [seen, setSeen] = useState<GithubStatus | null>(null)
  if (status && status !== seen) {
    setSeen(status)
    if (status.pendingSignIn) setPending(status.pendingSignIn)
  }

  // While a code is showing, ask whether it was authorized, every intervalSec, until there's an answer.
  const code = pending?.userCode
  const first = pending?.intervalSec ?? 5
  useEffect(() => {
    if (!code) return
    let stop = false
    let every = first
    let timer: ReturnType<typeof setTimeout>
    const wait = () => {
      timer = setTimeout(() => void tick(), Math.max(1, every) * 1000)
    }
    const tick = async () => {
      let step: ReturnType<typeof pollStep>
      try {
        step = pollStep(await post('/git/github/sign-in-poll'))
      } catch {
        step = { again: true, message: 'Lost contact with GameGrid. Still trying.' }
      }
      if (stop) return
      setMessage(step.message)
      if (step.again) {
        every = step.intervalSec ?? every
        wait()
        return
      }
      setPending(null)
      void reload()
    }
    wait()
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [code, first, reload])

  const signIn = useCallback(async () => {
    latest.current++
    setMessage(null)
    setStarting(true)
    try {
      const r = (await post('/git/github/sign-in')) as Partial<Pending> & { error?: string }
      if (r.error || !r.userCode || !r.verificationUri) {
        setMessage(signInError(r.error))
        return
      }
      setPending({ userCode: r.userCode, verificationUri: r.verificationUri, expiresAt: r.expiresAt ?? '', intervalSec: r.intervalSec ?? 5 })
    } catch {
      setMessage('Could not start sign-in.')
    } finally {
      setStarting(false)
    }
  }, [])

  async function act(path: string, done: string) {
    latest.current++
    setMessage(null)
    try {
      const res = await fetch(path, { method: 'POST', cache: 'no-store' })
      setMessage(res.ok ? done : 'That did not work. Try again.')
    } catch {
      setMessage('That did not work. Try again.')
    }
    // With secure storage still unavailable, the explanation on screen says more than "Signed out."
    if ((await reload())?.storeProblem) setMessage(null)
  }

  /** Waits for the whole check, then says what it found. */
  async function checkNow() {
    const mine = ++latest.current
    const say = (text: string) => {
      if (latest.current === mine) setMessage(text)
    }
    setChecking(true)
    setMessage('Checking GitHub\u2026')
    try {
      const res = await fetch('/git/github/refresh', { method: 'POST', cache: 'no-store' })
      if (!res.ok) throw new Error('refresh')
      say(checkMessage(((await res.json()) as { check?: CheckReport }).check))
    } catch {
      say(checkMessage(undefined))
    }
    await reload()
    setChecking(false)
  }

  /** Ends the waiting sign-in in the main process too, so the code can't finish it later. */
  async function cancel() {
    setPending(null)
    await act('/git/github/sign-in-cancel', 'Sign-in cancelled.')
  }

  /** Only a saved change ends a waiting sign-in: its code belongs to the old App. */
  const appChanged = async (saved: boolean) => {
    if (saved) {
      latest.current++
      setPending(null)
      setMessage(null)
      await fetch('/git/github/sign-in-cancel', { method: 'POST', cache: 'no-store' }).catch(() => undefined)
    }
    await reload()
  }

  if (!status) {
    return (
      <Text size="sm" c="dimmed" data-testid="github-unavailable">
        {failed ? 'GitHub status is not available.' : 'Checking GitHub\u2026'}
      </Text>
    )
  }
  const state = connectState(status)
  if (state === 'desktop-only') {
    return (
      <Text size="sm" data-testid="github-desktop-only">
        GitHub sign-in works in the desktop app.
      </Text>
    )
  }
  if (state === 'not-configured') {
    return (
      <Stack gap="sm" data-testid="github-not-configured">
        <Text size="sm">GitHub sign-in isn&rsquo;t configured.</Text>
        <Text size="sm" c="dimmed" maw={560}>
          Register a GitHub App under your GitHub Developer settings with Device Flow enabled (no client secret or webhook needed), install it on your repositories, and paste its Client ID below.
        </Text>
        <GithubClientId onChanged={(saved) => void appChanged(saved)} />
      </Stack>
    )
  }

  const badge = BADGE[state]
  return (
    <Stack gap="sm" data-testid="github-connect">
      <Group gap="xs">
        <Badge variant="light" color={badge.color} aria-label={`GitHub: ${badge.text.toLowerCase()}`}>
          {badge.text}
        </Badge>
        {status.login && (state === 'signed-in' || state === 'needs-signin') ? (
          <Text size="sm" data-testid="github-login">
            {state === 'signed-in' ? `as ${status.login}` : `last signed in as ${status.login}`}
          </Text>
        ) : null}
        <Tip label="Polling is GameGrid checking linked repositories on GitHub for new commits">
          <Text size="sm" tabIndex={0}>
            Polling: {POLLER_LABEL[status.poller]}
          </Text>
        </Tip>
        {status.lastRunAt ? (
          <Text size="sm" c="dimmed">
            Last check {new Date(status.lastRunAt).toLocaleString()}
          </Text>
        ) : null}
      </Group>

      {state === 'needs-signin' ? (
        <Text size="sm" maw={560} data-testid="github-needs-sign-in">
          The saved GitHub sign-in no longer works. Sign in again to keep checking your linked repositories.
        </Text>
      ) : null}
      {state === 'store-problem' ? (
        <Text size="sm" maw={560} data-testid="github-store-problem">
          {STORE_PROBLEM} Signing out deletes any saved sign-in. You can sign in again once secure storage works.
        </Text>
      ) : null}

      {pending ? (
        <Alert title={<ServiceTitle>Finish signing in</ServiceTitle>} role="status" data-testid="github-code">
          <Text size="sm">
            Open{' '}
            <a className="gg-link" href={pending.verificationUri} target="_blank" rel="noreferrer noopener">
              {pending.verificationUri}
            </a>{' '}
            and enter this code:
          </Text>
          <Code fz="lg" my="xs" aria-label={`Your code is ${pending.userCode.split('').join(' ')}`}>
            {pending.userCode}
          </Code>
          <Text size="xs" c="dimmed">
            This page checks for you every few seconds. Only enter a code that you just asked GameGrid for.
          </Text>
        </Alert>
      ) : null}

      <Group>
        {(state === 'signed-out' || state === 'needs-signin') && !pending ? (
          <Button onClick={() => void signIn()} loading={starting} data-testid="github-sign-in">
            {state === 'needs-signin' ? 'Sign in again' : 'Sign in to GitHub'}
          </Button>
        ) : null}
        {pending ? (
          <Button variant="default" onClick={() => void cancel()} data-testid="github-cancel">
            Cancel
          </Button>
        ) : null}
        {state === 'signed-in' ? (
          <Button variant="default" onClick={() => void checkNow()} loading={checking} data-testid="github-refresh">
            Check now
          </Button>
        ) : null}
        {!pending && (state === 'signed-in' || state === 'store-problem' || state === 'needs-signin') ? (
          <Button variant="default" onClick={() => void act('/git/github/sign-out', 'Signed out.')} data-testid="github-sign-out">
            Sign out
          </Button>
        ) : null}
      </Group>
      {/* Always here, so screen readers hear each new result (a polite live region). */}
      <Text size="sm" role="status" aria-live="polite" maw={560} data-testid="github-message">
        {message}
      </Text>
      {otherApp ? (
        <GithubClientId onChanged={(saved) => void appChanged(saved)} />
      ) : (
        <Group>
          <Button variant="subtle" size="compact-sm" onClick={() => setOtherApp(true)} data-testid="github-other-app">
            Use a different GitHub App
          </Button>
        </Group>
      )}
    </Stack>
  )
}
