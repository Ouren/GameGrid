'use client'

import { Button, Group, Stack, Text, TextInput } from '@mantine/core'
import React, { useState, useSyncExternalStore } from 'react'

import { getDesktopBridge } from '@/lib/desktopBridge'
import { clientIdMessage } from './githubView'

const subscribe = () => () => undefined
const canSet = () => typeof getDesktopBridge()?.githubSetClientId === 'function'

/**
 * The GitHub App's Client ID. This page only asks: the desktop app shows its own confirmation, which
 * a page can't reach, and nothing changes unless the user agrees there.
 */
export function GithubClientId({ onChanged }: { onChanged: (saved: boolean) => void }) {
  const desktop = useSyncExternalStore(subscribe, canSet, () => false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  if (!desktop) return null

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setMessage(null)
    const result = await window.gamegrid!.githubSetClientId!(value.trim()).catch(() => ({ ok: false, reason: 'failed' }))
    setBusy(false)
    setMessage(clientIdMessage(result))
    if (result.ok) setValue('')
    onChanged(result.ok)
  }

  return (
    <Stack gap={4} data-testid="github-client-id">
      <form onSubmit={(e) => void save(e)}>
        <Group gap="xs" align="flex-end">
          <TextInput
            label="GitHub App Client ID"
            description="Public, not a secret. You’re asked to confirm before it’s saved. Changing it signs you out."
            value={value}
            onChange={(e) => setValue(e.currentTarget.value)}
            w={360}
            autoComplete="off"
            spellCheck={false}
            data-testid="github-client-id-input"
          />
          <Button type="submit" variant="default" disabled={!value.trim()} loading={busy} data-testid="github-client-id-save">
            Use this App
          </Button>
        </Group>
      </form>
      {message ? (
        <Text size="sm" role="status" data-testid="github-client-id-message">
          {message}
        </Text>
      ) : null}
    </Stack>
  )
}
