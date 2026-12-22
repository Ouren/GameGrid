'use client'

import { Badge, Button, Group, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useCallback, useEffect, useRef, useState, useTransition } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'

import { LoadDemoButton } from './LoadDemoButton'
import { createProject, deleteProject, projectOverview, renameProject, selectProject } from './projectActions'
import { announceProjectsChange, contentsText, deleteImpactSummary, isEmptyProject, onProjectsChange, projectNameProblem, syncProjectSelection } from './projectView'
import type { ProjectCounts } from './projectView'

type Overview = { projects: { id: number; name: string; counts: ProjectCounts }[]; current: number }

/**
 * Settings > Local projects: every project with what is in it, the one in use marked, switch, create, rename and
 * delete ("Really Delete?" with exact-name confirmation when non-empty or last project). Folder sources become
 * Unassigned and no files on disk or issues on GitHub are ever deleted.
 */
export function LocalProjects() {
  const router = useRouter()
  const { syncCurrentProject, set } = usePrefs()
  const syncProject = (id: number) => syncProjectSelection(id, { syncCurrentProject, set })
  const [data, setData] = useState<Overview | null | 'failed'>(null)
  const [renaming, setRenaming] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const [adding, setAdding] = useState('')
  const [confirming, setConfirming] = useState<number | null>(null)
  const [confirmDraft, setConfirmDraft] = useState('')
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [justCreated, setJustCreated] = useState(false)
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
    const offProjects = onProjectsChange((source) => {
      if (source !== 'settings') void load()
    })
    return () => {
      clearTimeout(t)
      offProjects()
    }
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

  const switchTo = (id: number, name: string) =>
    start(async () => {
      setMsg(null)
      setJustCreated(false)
      const r = await selectProject(id)
      if (!r.ok) return setMsg({ text: r.error, bad: true })
      syncProject(id)
      setMsg({ text: `Switched to “${name}”.`, bad: false })
      await load()
      announceProjectsChange('settings')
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
      announceProjectsChange('settings')
      router.refresh()
    })
  }

  const add = () => {
    const problem = projectNameProblem(adding, names)
    if (problem) return setMsg({ text: problem, bad: true })
    start(async () => {
      setJustCreated(false)
      const r = await createProject(adding)
      if (!r.ok) return setMsg({ text: r.error, bad: true })
      syncProject(r.id)
      setAdding('')
      setJustCreated(true)
      setMsg({ text: `Created “${adding.trim()}” and switched to it.`, bad: false })
      await load()
      announceProjectsChange('settings')
      router.refresh()
    })
  }

  const remove = (id: number, name: string, counts: ProjectCounts, needsName: boolean) =>
    start(async () => {
      const r = needsName ? await deleteProject(id, confirmDraft, counts) : await deleteProject(id)
      setConfirming(null)
      setConfirmDraft('')
      if (!r.ok) {
        setMsg({ text: r.error, bad: true })
        await load()
        return
      }
      setMsg({
        text: r.recreatedDefault ? `Deleted “${name}” and created a fresh empty “My project”.` : `Deleted “${name}”.`,
        bad: false,
      })
      const fresh = await projectOverview()
      setData(fresh)
      syncProject(fresh.current)
      announceProjectsChange('settings')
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
          const empty = isEmptyProject(p.counts)
          const needsName = !empty || only
          const impact = deleteImpactSummary(p.counts)
          const nameMatches = confirmDraft.trim() === p.name.trim()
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
                        <Button size="compact-sm" variant="default" loading={pending} aria-label={`Switch to ${p.name}`} data-testid="project-switch" onClick={() => switchTo(p.id, p.name)}>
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
                          setConfirmDraft('')
                          setRenaming(p.id)
                        }}
                      >
                        Rename
                      </Button>
                      <Button
                        size="compact-sm"
                        variant="subtle"
                        color="red"
                        id={`project-delete-${p.id}`}
                        aria-label={`Delete ${p.name}`}
                        data-testid="project-delete"
                        onClick={() => {
                          setMsg(null)
                          setRenaming(null)
                          setConfirmDraft('')
                          setConfirming(confirming === p.id ? null : p.id)
                        }}
                      >
                        Delete
                      </Button>
                    </Group>
                  </Group>
                  <Text size="xs" c="dimmed" data-testid="project-contents">
                    {contentsText(p.counts)}
                  </Text>
                  {confirming === p.id ? (
                    <Stack
                      gap="xs"
                      data-testid="project-confirm"
                      role="group"
                      aria-label={`Delete ${p.name}?`}
                      className="gg-note-card"
                      style={{ padding: '8px 10px' }}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          back.current = `project-delete-${p.id}`
                          setConfirming(null)
                          setConfirmDraft('')
                        }
                      }}
                    >
                      {needsName ? (
                        <>
                          <Text size="sm" fw={600}>
                            Really delete “{p.name}”? This cannot be undone.
                          </Text>
                          {impact.length ? (
                            <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="project-delete-impact">
                              {impact.map((line) => (
                                <li key={line}>
                                  <Text size="xs">{line}</Text>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          <Text size="xs" c="dimmed">
                            Folder sources become Unassigned — no files on disk are touched, and nothing on GitHub is deleted or closed.
                            {only ? ' GameGrid will create a fresh empty “My project” afterward.' : ''}
                          </Text>
                          <TextInput
                            size="xs"
                            label={`Type “${p.name}” to confirm`}
                            data-testid="project-delete-name-input"
                            value={confirmDraft}
                            maxLength={120}
                            autoFocus
                            onChange={(e) => setConfirmDraft(e.currentTarget.value)}
                          />
                        </>
                      ) : (
                        <Text size="sm">
                          Delete “{p.name}”? Nothing is in it. This can’t be undone. Folder sources become Unassigned — no files on disk are touched, and nothing on GitHub is deleted or closed.
                          {inUse ? ' GameGrid switches to another project first.' : ''}
                        </Text>
                      )}
                      <Group gap="xs">
                        <Button
                          size="compact-sm"
                          color="red"
                          loading={pending}
                          disabled={needsName && !nameMatches}
                          data-testid="project-delete-confirm"
                          onClick={() => remove(p.id, p.name, p.counts, needsName)}
                        >
                          Yes, delete
                        </Button>
                        <Button
                          size="compact-sm"
                          variant="subtle"
                          data-testid="project-delete-keep"
                          onClick={() => {
                            back.current = `project-delete-${p.id}`
                            setConfirming(null)
                            setConfirmDraft('')
                          }}
                        >
                          Keep it
                        </Button>
                      </Group>
                    </Stack>
                  ) : null}
                </Stack>
              )}
            </li>
          )
        })}
      </ul>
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
          <Button component={Link} prefetch={false} href="/setup?mode=new-project" size="compact-md" variant="subtle" data-testid="project-new-wizard">
            New project wizard…
          </Button>
          <LoadDemoButton size="compact-md" variant="subtle" testId="project-load-demo" onLoaded={load} />
        </Group>
      </form>
      <Group gap="xs" align="center" wrap="wrap">
        <Text size="sm" role={msg?.bad ? 'alert' : 'status'} c={msg?.bad ? 'red' : 'dimmed'} data-testid="project-message">
          {msg?.text ?? ''}
        </Text>
        {justCreated ? (
          <Link prefetch={false} href="/setup?mode=project-setup" className="gg-link" style={{ fontSize: 13 }} data-testid="project-post-create-setup">
            Set up folders &amp; GitHub issues
          </Link>
        ) : null}
      </Group>
    </Stack>
  )
}
