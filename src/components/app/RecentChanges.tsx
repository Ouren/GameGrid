'use client'

import { Button, Group, NativeSelect, Stack, TextInput } from '@mantine/core'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import React, { useMemo, useState } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'

import { HistoryList } from './HistoryList'
import { SINCE_CHOICES, recentUrl, sinceIso } from './recentQuery'
import type { RecentFilters, SinceChoice } from './recentQuery'
import { Tip } from './Tip'

const TYPES = [
  { value: '', label: 'All changes' },
  { value: 'added', label: 'Added' },
  { value: 'changed', label: 'Changed' },
  { value: 'moved', label: 'Moved' },
  { value: 'removed', label: 'Removed' },
  { value: 'restored', label: 'Restored' },
]
const SINCE_LABEL: Record<SinceChoice, string> = { any: 'Any time', today: 'Today', week: 'Last 7 days', custom: 'Since a date' }

/** Read from event handlers only. */
const nowMs = () => Date.now()

/** The Recent changes filters and list. The filters live in the address, so Back returns to them. */
export function RecentChanges({ sources }: { sources: { id: string; name: string }[] }) {
  const router = useRouter()
  const pathname = usePathname() ?? '/history'
  const params = useSearchParams()
  const since = params.get('since') as SinceChoice
  const filters: RecentFilters = {
    source: sources.some((s) => s.id === params.get('source')) ? params.get('source')! : '',
    type: TYPES.some((t) => t.value === params.get('type')) ? params.get('type')! : '',
    since: SINCE_CHOICES.includes(since) ? since : 'any',
    from: params.get('from') ?? '',
  }
  const change = (patch: Partial<RecentFilters>) => {
    if (patch.since !== undefined) setClock(nowMs())
    const next = { ...filters, ...patch }
    const q = new URLSearchParams()
    if (next.source) q.set('source', next.source)
    if (next.type) q.set('type', next.type)
    if (next.since !== 'any') q.set('since', next.since)
    if (next.since === 'custom' && next.from) q.set('from', next.from)
    router.replace(q.size ? `${pathname}?${q.toString()}` : pathname, { scroll: false })
  }
  // The period is measured from when it was chosen (or Refresh pressed), not from every render.
  const [clock, setClock] = useState(() => Date.now())
  const key = JSON.stringify(filters)
  // Engine files (.import, .uid, Unity .meta ...) are left out unless the profile shows them.
  const hideEngine = !usePrefs().prefs.fileBrowser.showEngineFiles
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `filters`
  const url = useMemo(() => recentUrl(filters, clock, hideEngine), [key, clock, hideEngine])
  const [round, setRound] = useState(0)

  return (
    <Stack gap="md">
      <Group align="flex-end" gap="xs" role="search" aria-label="Filter changes">
        <NativeSelect label="Folder" data-testid="recent-source" value={filters.source} onChange={(e) => change({ source: e.currentTarget.value })} data={[{ value: '', label: 'All folders' }, ...sources.map((s) => ({ value: s.id, label: s.name }))]} />
        <NativeSelect label="Change" data-testid="recent-type" value={filters.type} onChange={(e) => change({ type: e.currentTarget.value })} data={TYPES} />
        <NativeSelect label="When" data-testid="recent-since" value={filters.since} onChange={(e) => change({ since: e.currentTarget.value as SinceChoice })} data={SINCE_CHOICES.map((v) => ({ value: v, label: SINCE_LABEL[v] }))} />
        {filters.since === 'custom' ? (
          <TextInput
            type="date"
            label="Since"
            description={sinceIso('custom', filters.from, 0) ? undefined : 'Enter a date from 1970 on. Showing all times until then.'}
            data-testid="recent-from"
            defaultValue={filters.from}
            onChange={(e) => {
              // Only a complete date (or an emptied box) goes to the address, so typing is not interrupted.
              const v = e.currentTarget.value
              if (!v || sinceIso('custom', v, 0)) change({ from: v })
            }}
          />
        ) : null}
        <Tip label="Read the list again, counting the chosen period from now">
          <Button
            variant="default"
            data-testid="recent-refresh"
            onClick={() => {
              setClock(Date.now())
              setRound((n) => n + 1)
            }}
          >
            Refresh
          </Button>
        </Tip>
      </Group>
      <HistoryList refresh={round} url={url} withFiles emptyText={filters.source || filters.type || filters.since !== 'any' ? 'No changes match these filters.' : 'No changes yet. Add a folder on the Sources page and GameGrid records what happens to its files.'} />
    </Stack>
  )
}
