'use client'

import { Button, Group, NativeSelect, Stack, Text, TextInput } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useEffect, useState, useTransition } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'

import { createProject, listProjects, selectProject } from './projectActions'
import { Tip } from './Tip'

/**
 * The current project, in the sidebar. With one project it is just its name and a "New project" button;
 * with several it is a select. The choice is saved in the profile's preferences, and every page that
 * lists tasks, assets or versions follows it.
 */
export function ProjectSelector() {
  const router = useRouter()
  const { set } = usePrefs()
  const [data, setData] = useState<{ projects: { id: number; name: string }[]; current: number } | null>(null)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  useEffect(() => {
    let stop = false
    void listProjects().then((d) => !stop && setData(d))
    return () => {
      stop = true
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

  const create = () =>
    start(async () => {
      setError(null)
      const r = await createProject(name)
      if (!r.ok) return setError(r.error)
      set('currentProject', r.id as never)
      setName('')
      setAdding(false)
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
      {adding ? (
        <form
          aria-label="New project"
          onSubmit={(e) => {
            e.preventDefault()
            create()
          }}
        >
          <TextInput size="xs" aria-label="New project name" data-testid="project-new-name" value={name} maxLength={100} onChange={(e) => setName(e.currentTarget.value)} />
          <Group gap={4} mt={4}>
            <Button size="compact-sm" type="submit" loading={pending} disabled={!name.trim()} data-testid="project-create">
              Create
            </Button>
            <Button size="compact-sm" type="button" variant="subtle" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </Group>
        </form>
      ) : (
        <Tip label="Tasks, assets and versions are kept per project" position="right">
          <Button size="compact-sm" variant="subtle" data-testid="project-new" onClick={() => setAdding(true)}>
            New project
          </Button>
        </Tip>
      )}
      {error ? (
        <Text size="xs" c="red" role="alert" data-testid="project-error">
          {error}
        </Text>
      ) : null}
    </Stack>
  )
}
