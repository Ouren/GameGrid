'use client'

import { Group, NativeSelect, Text } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useState } from 'react'

/** A folder's project on the Sources page: a picker, and an "Unassigned" badge while it has none. */
export function SourceProject({ sourceId, sourceName, projectId, projects }: { sourceId: string; sourceName: string; projectId: number | null; projects: { id: number; name: string }[] }) {
  const router = useRouter()
  // What the picker shows: the user's choice at once, put back if the save fails.
  const [chosen, setChosen] = useState<{ from: number | null; to: number | null }>({ from: projectId, to: projectId })
  const value = chosen.from === projectId ? chosen.to : projectId
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)

  const change = async (next: number) => {
    setChosen({ from: projectId, to: next })
    setBusy(true)
    setMsg(null)
    let ok = false
    try {
      const r = await fetch(`/api/folder-sources/${sourceId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: next }) })
      ok = r.ok
    } catch {
      ok = false
    }
    setBusy(false)
    if (!ok) {
      setChosen({ from: projectId, to: projectId })
      return setMsg({ text: 'Could not change the project.', bad: true })
    }
    setMsg({ text: 'Project saved.', bad: false })
    router.refresh()
  }

  return (
    <Group gap="xs" wrap="nowrap" align="center">
      {value === null ? (
        <span data-testid="source-unassigned" title="This folder belongs to no project yet"style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: '2px solid var(--mantine-color-orange-7)', borderRadius: 4, padding: '0 6px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
          <span aria-hidden="true">{'▲'}</span> Unassigned
        </span>
      ) : null}
      <NativeSelect
        size="xs"
        aria-label={`Project of ${sourceName}`}
        data-testid="source-project"
        disabled={busy}
        value={value === null ? '' : String(value)}
        onChange={(e) => {
          if (e.currentTarget.value) void change(Number(e.currentTarget.value))
        }}
        data={[...(value === null ? [{ value: '', label: 'Choose a project…' }] : []), ...projects.map((p) => ({ value: String(p.id), label: p.name }))]}
      />
      <Text span size="xs" role={msg?.bad ? 'alert' : 'status'} c={msg?.bad ? 'red' : undefined} data-testid="source-project-message">
        {msg?.text ?? ''}
      </Text>
    </Group>
  )
}
