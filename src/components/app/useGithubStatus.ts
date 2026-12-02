'use client'

import { useCallback, useEffect, useState } from 'react'

import type { GithubStatus } from './githubView'

type Shared = { status: GithubStatus | null; failed: boolean }

/**
 * Every place on a page that shows the GitHub sign-in (the account card, the project's issues under it) reads
 * the same answer: whichever of them reads it again, they all follow. Without this the card could say
 * "Signed in" while the part below it still said "sign in again".
 */
const listeners = new Set<(s: Shared) => void>()
let latest: Shared | null = null

const publish = (s: Shared) => {
  latest = s
  for (const l of listeners) l(s)
}

/** Reads the status and tells every place that shows it. */
export async function refreshGithubStatus(): Promise<GithubStatus | null> {
  try {
    const res = await fetch('/git/github/status', { cache: 'no-store' })
    if (!res.ok) throw new Error('status')
    const next = (await res.json()) as GithubStatus
    publish({ status: next, failed: false })
    return next
  } catch {
    publish({ status: null, failed: true })
    return null
  }
}

/** For tests: forget what was read. */
export function forgetGithubStatus() {
  latest = null
}

/** The GitHub sign-in status. `status` is null while loading and when it can't be read (`failed`). */
export function useGithubStatus() {
  const [shared, setShared] = useState<Shared>({ status: null, failed: false })

  useEffect(() => {
    listeners.add(setShared)
    // One that mounts later starts from what the others already know, then reads again.
    const t = setTimeout(() => {
      if (latest) setShared(latest)
      void refreshGithubStatus()
    }, 0)
    return () => {
      clearTimeout(t)
      listeners.delete(setShared)
    }
  }, [])

  const reload = useCallback(() => refreshGithubStatus(), [])
  return { status: shared.status, failed: shared.failed, reload }
}
