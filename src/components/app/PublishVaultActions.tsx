'use client'

import { Badge, Button, Group, Text } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useState } from 'react'

export function PublishVaultActions({ publishId }: { publishId: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)

  const restore = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/runtime/publish-vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore', publishId }),
      })
      const data = (await res.json().catch(() => null)) as { restoredRelPath?: string; error?: string } | null
      if (!res.ok) {
        setMsg({ text: data?.error ?? 'Could not restore snapshot.', bad: true })
        return
      }
      setMsg({ text: `Restored copy: ${data?.restoredRelPath ?? ''}`, bad: false })
      router.refresh()
    } catch {
      setMsg({ text: 'Could not restore snapshot.', bad: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Group gap="xs" mt={4} wrap="wrap" data-testid="publish-vault-actions">
      <Badge size="xs" variant="light" color="blue">
        Archived
      </Badge>
      <Button
        size="compact-xs"
        variant="default"
        component="a"
        href={`/runtime/publish-vault/${encodeURIComponent(publishId)}/raw`}
      >
        Download snapshot
      </Button>
      <Button size="compact-xs" variant="default" loading={busy} onClick={() => void restore()}>
        Copy-restore
      </Button>
      {msg ? (
        <Text size="xs" c={msg.bad ? 'red' : 'green'} role="status">
          {msg.text}
        </Text>
      ) : null}
    </Group>
  )
}
