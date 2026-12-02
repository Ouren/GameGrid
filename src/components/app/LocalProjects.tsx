'use client'

import { Badge, Button, Group, Stack, Text, TextInput } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'

import { createProject, deleteProject, projectOverview, renameProject, selectProject } from './projectActions'
import Link from 'next/link'

import { blockerDetails, cannotDeleteText, contentsText, projectNameProblem } from './projectView'
import type { ProjectCounts } from './projectView'

type Overview = { projects: { id: number; name: string; counts: ProjectCounts }[]; current: number }

/**
 * Settings > Local projects: every project with what is in it, the one in use marked, and switch, create, rename and
 * delete. Only a project with nothing in it can be deleted, and never the last one; GameGrid never deletes a user's
 * tasks, assets or folders to make that possible. (The sidebar only chooses the project in use.)
 */
export function LocalProjects() {
  const router = useRouter()
  const { set } = usePrefs()
  const [data, setData] = useState<Overview | null | 'failed'>(null)
  const [renaming, setRenaming] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const [adding, setAdding] = useState('')
  const [confirming, setConfirming] = useState<number | null>(null)
  const [blocked, setBlocked] = useState<number | null>(null)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [pending, start] = useTransition()
  const back = useRef<string | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await projectOverview())
    } catch {
      setData('failed')
    }
  }, [])
  useEffect(() => {
    const t = setTimeout(() => void load(), 0)
    return () => clearTimeout(t)
  }, [load])
  useEffect(() => {
    if (renaming === null && confirming === null && back.current) {
      document.getElementById(back.current)?.focus()
      back.current = null
    }
  }, [renaming, confirming])

  if (data === null) return <Text size="sm">Loading…</Text>
  if (data === 'failed')
    return (
      <Group gap="xs">
        <Text size="sm" c="red" role="alert">
          Could not read the projects.
        </Text>
        <Button size="compact-sm" variant="default" onClick={() => void load()}>
          Try again
        </Button>
      </Group>
    )

  const names = data.projects.map((p) => p.name)
  const only = data.projects.length < 2

  const switchTo = (id: number) =>
    start(async () => {
      setMsg(null)
      const r = await selectProject(id)
      if (!r.ok) return setMsg({ text: r.error, bad: true })
      set('currentProject', id as never)
      await load()
      router.refresh()
    })

  const save = (id: number) => {
    const others = data.projects.filter((p) => p.id !== id).map((p) => p.name)
    const problem = projectNameProblem(draft, others)
    if (problem) return setMsg({ text: problem, bad: true })
    start(async () => {
      const r = await renameProject(id, draft)
      if (!r.ok) return setMsg({ text: r.error, bad: true })
      back.current = `project-rename-${id}`
      setRenaming(null)
      setMsg({ text: `Renamed to “${draft.trim()}”.`, bad: false })
      await load()
      router.refresh()
    })
  }

  const add = () => {
    const problem = projectNameProblem(adding, names)
    if (problem) return setMsg({ text: problem, bad: true })
    start(async () => {
      const r = await createProject(adding)
      if (!r.ok) return setMsg({ text: r.error, bad: true })
      set('currentProject', r.id as never)
      setAdding('')
      setMsg({ text: `Created “${adding.trim()}” and switched to it.`, bad: false })
      await load()
      router.refresh()
    })
  }

  const remove = (id: number, name: string) =>
    start(async () => {
      const r = await deleteProject(id)
      setConfirming(null)
      if (!r.ok) return setMsg({ text: r.error, bad: true })
      setMsg({ text: `Deleted “${name}”.`, bad: false })
      const fresh = await projectOverview()
      setData(fresh)
      set('currentProject', fresh.current as never)
      router.refresh()
    })

  return (
    <Stack gap="sm" maw={640}>
      <Text size="sm" c="dimmed">
        Tasks, assets and versions are kept per project. The project in use is chosen in the sidebar or here, and is remembered for your profile.
      </Text>
      <ul aria-label="Local projects" data-testid="project-list" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {data.projects.map((p) => {
          const inUse = p.id === data.current
          const stop = cannotDeleteText(p.counts)
          return (
            <li key={p.id} data-testid="project-row" data-current={inUse ? 'true' : 'false'} className="gg-note-card">
              {renaming === p.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    save(p.id)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      back.current = `project-rename-${p.id}`
                      setRenaming(null)
                    }
                  }}
                >
                  <Group gap="xs" align="flex-end">
                    <TextInput size="xs" label="Project name" data-testid="project-rename-input" value={draft} maxLength={120} autoFocus onChange={(e) => setDraft(e.currentTarget.value)} />
                    <Button type="submit" size="compact-md" loading={pending} data-testid="project-rename-save">
                      Save
                    </Button>
                    <Button type="button" size="compact-md" variant="subtle" onClick={() => { back.current = `project-rename-${p.id}`; setRenaming(null) }}>
                      Cancel
                    </Button>
                  </Group>
                </form>
              ) : (
                <Stack gap={4}>
                  <Group gap="xs" justify="space-between" wrap="wrap">
                    <Group gap={8}>
                      <Text span fw={600} size="sm" data-testid="project-name" style={{ overflowWrap: 'anywhere' }}>
                        {p.name}
                      </Text>
                      {inUse ? (
                        <Badge variant="light" data-testid="project-in-use">
                          In use
                        </Badge>
                      ) : null}
                    </Group>
                    <Group gap={4}>
                      {inUse ? null : (
                        <Button size="compact-sm" variant="default" loading={pending} aria-label={`Switch to ${p.name}`} data-testid="project-switch" onClick={() => switchTo(p.id)}>
                          Switch to
                        </Button>
                      )}
                      <Button
                        size="compact-sm"
                        variant="subtle"
                        id={`project-rename-${p.id}`}
                        aria-label={`Rename ${p.name}`}
                        data-testid="project-rename"
                        onClick={() => {
                          setDraft(p.name)
                          setMsg(null)
                          setConfirming(null)
                          setRenaming(p.id)
                        }}
                      >
                        Rename
                      </Button>
                      {only ? null : (
                        <Button
                          size="compact-sm"
                          variant="subtle"
                          color="red"
                          id={`project-delete-${p.id}`}
                          aria-label={`Delete ${p.name}`}
                          data-testid="project-delete"
                          onClick={() => {
                            setMsg(null)
                            setBlocked(stop ? (blocked === p.id ? null : p.id) : null)
                            setConfirming(stop ? null : p.id)
                          }}
                        >
                          Delete
                        </Button>
                      )}
                    </Group>
                  </Group>
                  <Text size="xs" c="dimmed" data-testid="project-contents">
                    {contentsText(p.counts)}
                  </Text>
                  {blocked === p.id ? (
                    <div data-testid="project-blockers" role="group" aria-label={`What stops “${p.name}” from being deleted`} className="gg-note-card" style={{ padding: '6px 10px' }}>
                      <Text size="sm">“{p.name}” can’t be deleted yet. GameGrid never deletes these for you, and never touches your folders on disk.</Text>
                      <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                        {blockerDetails(p.counts).map((b) => (
                          <li key={b.key} data-testid="project-blocker" data-blocker={b.key}>
                            <Text span size="sm" fw={600}>
                              {b.text}.
                            </Text>{' '}
                            <Text span size="sm">
                              {b.help}
                            </Text>
                            {b.href ? (
                              <>
                                {' '}
                                <Link className="gg-link" href={b.href} data-testid="project-blocker-link">
                                  {b.hrefLabel}
                                </Link>
                              </>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                      {inUse ? null : (
                        <Text size="xs" c="dimmed" mt={4}>
                          The pages above show the project in use: switch to “{p.name}” first to work on its things.
                        </Text>
                      )}
                    </div>
                  ) : null}
                  {confirming === p.id ? (
                    <Group gap="xs" data-testid="project-confirm" role="group" aria-label={`Delete ${p.name}?`}>
                      <Text size="sm">
                        Delete “{p.name}”? Nothing is in it. This can’t be undone. Your folders on disk are never touched.
                        {inUse ? ' GameGrid switches to another project first.' : ''}
                      </Text>
                      <Button size="compact-sm" color="red" loading={pending} data-testid="project-delete-confirm" onClick={() => remove(p.id, p.name)}>
                        Yes, delete
                      </Button>
                      <Button size="compact-sm" variant="subtle" data-testid="project-delete-keep" onClick={() => { back.current = `project-delete-${p.id}`; setConfirming(null) }}>
                        Keep it
                      </Button>
                    </Group>
                  ) : null}
                </Stack>
              )}
            </li>
          )
        })}
      </ul>
      {only ? (
        <Text size="xs" c="dimmed">
          The last project can’t be deleted.
        </Text>
      ) : null}
      <form
        aria-label="New project"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <Group gap="xs" align="flex-end">
          <TextInput size="xs" label="New project name" data-testid="project-new-name" value={adding} maxLength={120} onChange={(e) => setAdding(e.currentTarget.value)} />
          <Button type="submit" size="compact-md" variant="default" loading={pending} data-testid="project-create">
            Create and switch
          </Button>
        </Group>
      </form>
      <Text size="sm" role={msg?.bad ? 'alert' : 'status'} c={msg?.bad ? 'red' : 'dimmed'} data-testid="project-message">
        {msg?.text ?? ''}
      </Text>
    </Stack>
  )
}
