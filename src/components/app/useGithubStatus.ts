'use client'

import { useCallback, useEffect, useState } from 'react'

import type { GithubStatus } from './githubView'

/** The GitHub sign-in status. `status` is null while loading and when it can't be read (`failed`). */
export function useGithubStatus() {
  const [status, setStatus] = useState<GithubStatus | null>(null)
  const [failed, setFailed] = useState(false)

  const reload = useCallback(async (): Promise<GithubStatus | null> => {
    try {
      const res = await fetch('/git/github/status', { cache: 'no-store' })
      if (!res.ok) throw new Error('status')
      const next = (await res.json()) as GithubStatus
      setStatus(next)
      setFailed(false)
      return next
    } catch {
      setStatus(null)
      setFailed(true)
      return null
    }
  }, [])

  useEffect(() => {
    const t = setTimeout(() => void reload(), 0)
    return () => clearTimeout(t)
  }, [reload])

  return { status, failed, reload }
}
