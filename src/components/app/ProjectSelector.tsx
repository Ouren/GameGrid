'use client'

import { Group, NativeSelect, Stack, Text } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useEffect, useState, useTransition } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'

import { onProfileChange } from './profileApi'
import { listProjects, selectProject } from './projectSelectActions'
import { announceProjectsChange, onProjectsChange, syncProjectSelection } from './projectView'

/** An entity page (`/files/12`, `/versions/3/...`) belongs to one project: after a switch it would be another project's record. */
const DETAIL_ROUTE = /^\/(files|assets|versions|tasks|milestones|review)\/\d+(?:[/?#]|$)/

/** Where to go after a switch: the list the open entity page belongs to, or null when the page is a list or overview that just refreshes. */
export function collectionRootAfterSwitch(pathname: string): string | null {
  const m = DETAIL_ROUTE.exec(pathname)
  return m ? `/${m[1]}` : null
}

/**
 * The current project, in the sidebar. With one project it is just its name; with several it is a select.
 * Projects are made, renamed and deleted in Settings > Local projects. The choice is saved in the profile's preferences, and every page that
 * lists tasks, assets or versions follows it.
 */
export function ProjectSelector() {
  const router = useRouter()
  const { syncCurrentProject, set } = usePrefs()
  const [data, setData] = useState<{ projects: { id: number; name: string }[]; current: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const reqRef = React.useRef(0)
  const syncProjectRef = React.useRef<(id: number) => void>(() => {})
  useEffect(() => {
    syncProjectRef.current = (id: number) => syncProjectSelection(id, { syncCurrentProject, set })
  }, [syncCurrentProject, set])

  useEffect(() => {
    let stop = false
    const refresh = () => {
      const seq = ++reqRef.current
      void listProjects().then(
        (d) => {
          if (!stop && seq === reqRef.current) {
            setData(d)
            syncProjectRef.current(d.current)
          }
        },
        () => {},
      )
    }
    const t = setTimeout(() => {
      if (!stop) refresh()
    }, 100)
    const offProjects = onProjectsChange((source) => {
      if (source !== 'sidebar') refresh()
    })
    const offProfile = onProfileChange(refresh)
    return () => {
      stop = true
      clearTimeout(t)
      offProjects()
      offProfile()
    }
  }, [])

  if (!data) return null

  const switchTo = (id: number) =>
    start(async () => {
      setError(null)
      const r = await selectProject(id)
      if (!r.ok) return setError(r.error)
      syncProjectRef.current(id)
      const seq = ++reqRef.current
      const fresh = await listProjects()
      if (seq === reqRef.current) setData(fresh)
      announceProjectsChange('sidebar')
      const root = collectionRootAfterSwitch(window.location.pathname)
      if (root) router.replace(root)
      router.refresh()
    })

  const current = data.projects.find((p) => p.id === data.current)
  return (
    <Stack gap={2} data-testid="project-selector" role="group" aria-label="Project">
      {data.projects.length > 1 ? (
        <>
          <Group justify="space-between" align="center" gap={6} wrap="nowrap">
            <Text component="label" htmlFor="gg-project-select" size="xs" fw={500} style={{ color: 'inherit' }}>
              Project
            </Text>
            <Link prefetch={false} href="/setup?mode=new-project" className="gg-projlink" style={{ whiteSpace: 'nowrap', flexShrink: 0 }} data-testid="sidebar-new-project">
              + New
            </Link>
          </Group>
          <NativeSelect id="gg-project-select" aria-label="Project" size="xs" data-testid="project-select" value={String(data.current)} disabled={pending} onChange={(e) => switchTo(Number(e.currentTarget.value))} data={data.projects.map((p) => ({ value: String(p.id), label: p.name }))} />
        </>
      ) : (
        <Group justify="space-between" align="center" gap={6} wrap="nowrap">
          <Link prefetch={false} href="/settings#h-projects" className="gg-projlink" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} data-testid="project-current">
            Project: {current?.name ?? 'My project'}
          </Link>
          <Link prefetch={false} href="/setup?mode=new-project" className="gg-projlink" style={{ whiteSpace: 'nowrap', flexShrink: 0 }} data-testid="sidebar-new-project">
            + New
          </Link>
        </Group>
      )}
      {error ? (
        <Text size="xs" c="red" role="alert" data-testid="project-error">
          {error}
        </Text>
      ) : null}
    </Stack>
  )
}
