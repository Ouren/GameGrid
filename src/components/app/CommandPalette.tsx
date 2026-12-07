'use client'

import '@mantine/spotlight/styles.css'

import { createSpotlight, Spotlight, type SpotlightActionData, type SpotlightActionGroupData } from '@mantine/spotlight'
import { useRouter } from 'next/navigation'
import React, { useEffect, useMemo, useRef, useState } from 'react'

import { STATIC_PALETTE_ROUTES, type PaletteHit } from '@/model/palette'

import { onProfileChange } from './profileApi'
import { searchPaletteAction } from './paletteActions'
import { onProjectsChange } from './projectView'
import { useModalPause } from './runtimeActivity'

const [paletteStore, paletteControls] = createSpotlight()

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (next: boolean) => void
}) {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<PaletteHit[]>([])
  const [scopeVersion, setScopeVersion] = useState(0)
  const reqSeq = useRef(0)

  // Pause background indexing/jobs while the command palette dialog is open.
  useModalPause(open)

  useEffect(() => {
    const invalidate = () => {
      reqSeq.current += 1
      setHits([])
      setScopeVersion((v) => v + 1)
    }
    const offProjects = onProjectsChange(invalidate)
    const offProfile = onProfileChange(invalidate)
    return () => {
      offProjects()
      offProfile()
    }
  }, [])

  useEffect(() => {
    if (open) paletteControls.open()
    else paletteControls.close()
  }, [open])

  useEffect(() => {
    if (!open) return
    const id = ++reqSeq.current
    const timer = window.setTimeout(() => {
      void searchPaletteAction(query).then((rows) => {
        if (reqSeq.current === id) setHits(rows)
      })
    }, query ? 120 : 0)
    return () => window.clearTimeout(timer)
  }, [open, query, scopeVersion])

  const actions = useMemo<(SpotlightActionData | SpotlightActionGroupData)[]>(() => {
    const q = query.trim().toLowerCase()
    const matchingNav = STATIC_PALETTE_ROUTES.filter((r) => {
      if (!q) return true
      return (
        r.label.toLowerCase().includes(q) ||
        (r.description?.toLowerCase().includes(q) ?? false) ||
        (r.keywords?.some((k) => k.toLowerCase().includes(q)) ?? false)
      )
    })

    const grouped = new Map<string, PaletteHit[]>()
    for (const h of hits) {
      const list = grouped.get(h.group) ?? []
      list.push(h)
      grouped.set(h.group, list)
    }
    if (matchingNav.length > 0) grouped.set('Navigate', matchingNav)

    const out: (SpotlightActionData | SpotlightActionGroupData)[] = []
    for (const groupName of ['Assets', 'Versions', 'Tasks', 'Review queues', 'Milestones', 'Navigate'] as const) {
      const items = grouped.get(groupName)
      if (!items?.length) continue
      out.push({
        group: groupName,
        actions: items.map((item) => ({
          id: item.id,
          label: item.label,
          description: item.description,
          keywords: item.keywords,
          onClick: () => {
            onOpenChange(false)
            router.push(item.href)
          },
        })),
      })
    }
    return out
  }, [hits, query, router, onOpenChange])

  return (
    <Spotlight
      store={paletteStore}
      data-testid="command-palette"
      actions={actions}
      query={query}
      onQueryChange={setQuery}
      onSpotlightClose={() => onOpenChange(false)}
      filter={(_q, a) => a}
      shortcut={null}
      nothingFound="No matching assets, versions, tasks, queues, or routes."
      searchProps={{
        placeholder: 'Jump to asset, v12, GGT-14, review queue, or page...',
        'aria-label': 'Command palette search',
      }}
    />
  )
}
