'use client'

import { Badge } from '@mantine/core'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { TrackerMark } from './TrackerMark'
import { GIT_SECTION_ID, LINKS_CHANGED, linksUrl, summariseLinks } from './sourceLinks'
import type { LinkedSummary, LinkRow } from './sourceLinks'
import { useRuntimeEvents } from './useRuntimeEvents'

/** The badge itself: nothing when nothing is linked. The word is "linked"; the name says which service and repository. */
export function LinkedBadge({ summary }: { summary: LinkedSummary | null }) {
  if (!summary) return null
  return (
    <Badge
      component="a"
      href={summary.href}
      variant="light"
      color="blue"
      aria-label={summary.label}
      title={summary.label}
      data-testid="source-linked"
      ml="xs"
      leftSection={<TrackerMark size={12} />}
      style={{ whiteSpace: 'nowrap', textDecoration: 'none' }}
      onClick={(e) => {
        // The list below fills in after its own load: until the card is there, go to the heading.
        const id = summary.href.slice(1)
        if (document.getElementById(id)) return
        e.preventDefault()
        document.getElementById(GIT_SECTION_ID)?.scrollIntoView({ block: 'start' })
      }}
    >
      {summary.text}
    </Badge>
  )
}

/**
 * Beside a source's status: "linked" when a git repository in that folder is linked to a remote. It
 * reads the repository list the page already has (no new data, nothing asked of the remote) and
 * reads it again when the folder's scan changes or a link is made or removed on this page.
 */
export function SourceLinked({ sourceId }: { sourceId: string }) {
  const [summary, setSummary] = useState<LinkedSummary | null>(null)
  // Only the newest answer counts: a slower, older one must not undo a link or unlink.
  const latest = useRef(0)

  const load = useCallback(async () => {
    const mine = ++latest.current
    try {
      const res = await fetch(linksUrl(sourceId), { cache: 'no-store' })
      if (!res.ok) return // keep what is shown: a failed read says nothing about the links
      const body = (await res.json()) as { docs?: LinkRow[]; totalDocs?: number }
      if (mine === latest.current) setSummary(summariseLinks(body.docs ?? [], body.totalDocs))
    } catch {
      /* the same */
    }
  }, [sourceId])

  const eventTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const first = setTimeout(() => void load(), 0)
    const onChanged = () => void load()
    window.addEventListener(LINKS_CHANGED, onChanged)
    return () => {
      clearTimeout(first)
      if (eventTimer.current) clearTimeout(eventTimer.current)
      window.removeEventListener(LINKS_CHANGED, onChanged)
    }
  }, [load])

  useRuntimeEvents((e) => {
    if (e.name !== 'reconnected' && !(e.name === 'sourceStatus' && String(e.data?.sourceId) === sourceId)) return
    if (eventTimer.current) clearTimeout(eventTimer.current)
    eventTimer.current = setTimeout(() => {
      eventTimer.current = null
      void load()
    }, 300)
  })

  return <LinkedBadge summary={summary} />
}
