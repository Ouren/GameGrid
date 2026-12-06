'use client'

import { NativeSelect, Stack, Text } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useEffect, useState, useTransition } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'

import { listProjects, selectProject } from './projectSelectActions'

/**
 * The current project, in the sidebar. With one project it is just its name; with several it is a select.
 * Projects are made, renamed and deleted in Settings > Local projects. The choice is saved in the profile's preferences, and every page that
 * lists tasks, assets or versions follows it.
 */
export function ProjectSelector() {
  const router = useRouter()
  const { set } = usePrefs()
  const [data, setData] = useState<{ projects: { id: number; name: string }[]; current: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  useEffect(() => {
    let stop = false
    const t = setTimeout(() => {
      if (!stop) void listProjects().then((d) => !stop && setData(d))
    }, 100)
    return () => {
      stop = true
      clearTimeout(t)
    }
  }, [])

  if (!data) return null

  const switchTo = (id: number) =>
    start(async () => {
      setError(null)
      const r = await selectProject(id)
      if (!r.ok) return setError(r.error)
      set('currentProject', id as never)
      setData(await listProjects())
      router.refresh()
    })

  const current = data.projects.find((p) => p.id === data.current)
  return (
    <Stack gap={4} mb="sm" data-testid="project-selector" role="group" aria-label="Project">
      {data.projects.length > 1 ? (
        <NativeSelect label="Project" size="xs" data-testid="project-select" value={String(data.current)} disabled={pending} onChange={(e) => switchTo(Number(e.currentTarget.value))} data={data.projects.map((p) => ({ value: String(p.id), label: p.name }))} />
      ) : (
        <Text size="xs" data-testid="project-current">
          Project: {current?.name ?? 'My project'}
        </Text>
      )}
      {error ? (
        <Text size="xs" c="red" role="alert" data-testid="project-error">
          {error}
        </Text>
      ) : null}
    </Stack>
  )
}
