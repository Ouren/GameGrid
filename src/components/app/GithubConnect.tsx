'use client'

import { Alert, Badge, Button, Code, Group, Stack, Text } from '@mantine/core'
import React, { useCallback, useEffect, useState } from 'react'

import { Tip } from './Tip'

interface Pending {
  userCode: string
  verificationUri: string
  expiresAt: string
  intervalSec: number
}
interface Status {
  available: boolean
  configured: boolean
  signedIn: boolean
  poller: 'idle' | 'polling' | 'needs-signin' | 'not-configured' | 'paused'
  lastRunAt?: string
  pendingSignIn?: Pending
}

const post = (path: string) => fetch(path, { method: 'POST', cache: 'no-store' }).then((r) => r.json() as Promise<Record<string, unknown>>)

const POLLER_LABEL: Record<Status['poller'], string> = {
  idle: 'Idle',
  polling: 'Checking GitHub',
  'needs-signin': 'Needs sign-in',
  'not-configured': 'Not configured',
  paused: 'Paused',
}

/**
 * "Connect GitHub" (Settings). Device-code sign-in: the browser only ever sees the short user code
 * and the verification link. Tokens stay on the server (Connections/Online owns /git/github/*).
 */
export function GithubConnect() {
  const [status, setStatus] = useState<Status | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/git/github/status', { cache: 'no-store' })
      if (!res.ok) throw new Error('status')
      const s = (await res.json()) as Status
      setStatus(s)
      if (s.pendingSignIn) setPending(s.pendingSignIn)
    } catch {
      setStatus(null)
    }
  }, [])

  useEffect(() => {
    const t = setTimeout(() => void load(), 0)
    return () => clearTimeout(t)
  }, [load])

  // While a code is showing, ask whether it was authorized, every intervalSec, until anything but "pending".
  const code = pending?.userCode
  const every = pending?.intervalSec ?? 5
  useEffect(() => {
    if (!code) return
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      try {
        const r = (await post('/git/github/sign-in-poll')) as { status?: string }
        if (stop) return
        if (r.status === 'pending') {
          timer = setTimeout(() => void tick(), Math.max(1, every) * 1000)
          return
        }
        setPending(null)
        setMessage(r.status === 'authorized' ? 'Signed in to GitHub.' : r.status === 'denied' ? 'Sign-in was denied.' : r.status === 'expired' ? 'The code expired. Start again.' : 'Sign-in stopped. Try again.')
        void load()
      } catch {
        if (!stop) setMessage('Lost contact while waiting. Try again.')
        setPending(null)
      }
    }
    timer = setTimeout(() => void tick(), Math.max(1, every) * 1000)
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [code, every, load])

  async function signIn() {
    setMessage(null)
    try {
      const r = (await post('/git/github/sign-in')) as Partial<Pending> & { error?: string }
      if (r.error || !r.userCode || !r.verificationUri) {
        setMessage(r.error === 'not_configured' ? 'GitHub is not configured in this build.' : r.error === 'unavailable' ? 'GitHub sign-in is only available in the desktop app.' : 'Could not reach GitHub. Check your connection.')
        return
      }
      setPending({ userCode: r.userCode, verificationUri: r.verificationUri, expiresAt: r.expiresAt ?? '', intervalSec: r.intervalSec ?? 5 })
    } catch {
      setMessage('Could not start sign-in.')
    }
  }

  async function act(path: string, done: string) {
    setMessage(null)
    try {
      await post(path)
      setMessage(done)
    } catch {
      setMessage('That did not work. Try again.')
    }
    void load()
  }

  if (!status) {
    return (
      <Text size="sm" c="dimmed" data-testid="github-unavailable">
        GitHub status is not available.
      </Text>
    )
  }
  if (!status.configured) {
    return (
      <Text size="sm" data-testid="github-not-configured">
        GitHub not configured.
      </Text>
    )
  }

  return (
    <Stack gap="sm" data-testid="github-connect">
      <Group gap="xs">
        <Badge variant="light" color={status.signedIn ? 'green' : 'gray'} aria-label={`GitHub: ${status.signedIn ? 'signed in' : 'signed out'}`}>
          {status.signedIn ? 'Signed in' : 'Signed out'}
        </Badge>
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

      {pending ? (
        <Alert title="Finish signing in" role="status" data-testid="github-code">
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
            This page checks for you every few seconds. The code is not a password.
          </Text>
        </Alert>
      ) : null}

      <Group>
        {!status.signedIn && !pending ? (
          <Button onClick={() => void signIn()} disabled={!status.available} data-testid="github-sign-in">
            Sign in to GitHub
          </Button>
        ) : null}
        {pending ? (
          <Button variant="default" onClick={() => setPending(null)}>
            Cancel
          </Button>
        ) : null}
        {status.signedIn ? (
          <>
            <Button variant="default" onClick={() => void act('/git/github/refresh', 'Checking GitHub now.')} data-testid="github-refresh">
              Check now
            </Button>
            <Button variant="default" onClick={() => void act('/git/github/sign-out', 'Signed out.')} data-testid="github-sign-out">
              Sign out
            </Button>
          </>
        ) : null}
      </Group>
      {!status.available ? (
        <Text size="xs" c="dimmed">
          Sign-in works in the desktop app.
        </Text>
      ) : null}
      {message ? (
        <Text size="sm" role="status">
          {message}
        </Text>
      ) : null}
    </Stack>
  )
}
