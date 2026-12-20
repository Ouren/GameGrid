'use client'

import { Alert, Button, Group, Stack, Text, TextInput } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useState, useSyncExternalStore } from 'react'

import { GameIcon } from './GameIcon'

export interface ExternalToolInfo {
  id: string
  name: string
  execPath: string
  argsTemplate: string[]
  extensions: string[]
  enabled: boolean
}

declare global {
  interface Window {
    /** Set by the Electron preload. Absent in a plain browser and in tests. */
    gamegrid?: {
      pickFolder(): Promise<{ path: string } | null>
      /** Open with the OS default app / show in the file manager. The page never sees the path. */
      openFile?(fileId: number): Promise<{ ok: boolean; reason?: string }>
      revealFile?(fileId: number): Promise<{ ok: boolean; reason?: string }>
      listTools?(): Promise<ExternalToolInfo[]>
      saveTools?(tools: ExternalToolInfo[]): Promise<{ ok: boolean; reason?: string; tools: ExternalToolInfo[] }>
      detectTools?(): Promise<Omit<ExternalToolInfo, 'id'>[]>
      pickExecutable?(): Promise<{ path: string } | null>
      openFileWithTool?(fileId: number, toolId: string): Promise<{ ok: boolean; reason?: string }>
      openLogFolder?(): Promise<{ ok: boolean; reason?: string }>
      /** The app confirms in its own dialog. 'busy': a change is already in progress. */
      githubSetClientId?(clientId: string): Promise<{ ok: boolean; reason?: string }>
      /** First thing in the Send / Create click, before any save: arms main's next GitHub write for 30 s. */
      armGithubSend?(): Promise<{ ok: true } | { ok: false; reason: 'no-input' | 'cooling-down' | 'busy'; retryAt?: string }>
      /** Opt-in read-only local agent (MCP) access toggle. Never exposes the token to the renderer. */
      getAgentStatus?(): Promise<{ enabled: boolean; url: string | null; mcpScriptPath: string }>
      setAgentEnabled?(enabled: boolean): Promise<{ enabled: boolean; url: string | null; mcpScriptPath: string }>
    }
  }
}

const OS_LABEL: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }

export function AddSourceForm({ os, project }: { os: string; project: { id: number; name: string } }) {
  const router = useRouter()
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const canPick = useSyncExternalStore(
    () => () => undefined,
    () => typeof window.gamegrid?.pickFolder === 'function',
    () => false,
  )

  async function pick() {
    try {
      const r = await window.gamegrid?.pickFolder()
      if (r?.path) {
        setPath(r.path)
        if (!name.trim()) setName(r.path.split(/[\\/]/).filter(Boolean).pop() ?? '')
      }
    } catch {
      setError('Could not open the folder picker. Type the path instead.')
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setDone(null)
    try {
      const res = await fetch('/api/folder-sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), mappings: { [os]: path.trim() }, project: project.id }),
      })
      const body = (await res.json().catch(() => ({}))) as { errors?: { message?: string }[] }
      if (!res.ok) {
        setError(body.errors?.[0]?.message ?? 'Could not add the folder.')
      } else {
        setDone(`Added "${name.trim()}". Indexing starts shortly.`)
        setName('')
        setPath('')
        router.refresh()
      }
    } catch {
      setError('Could not reach the app. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} aria-label="Add folder">
      <Stack gap="sm" maw={560}>
        <TextInput
          label="Name"
          description="A short label for this folder in GameGrid."
          data-testid="add-source-name"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          required
        />
        <Group gap="xs" align="flex-end" wrap="nowrap">
          <TextInput
            label={`Folder path (${OS_LABEL[os] ?? os})`}
            description={canPick ? 'Choose a folder, or type its full path.' : 'Type the full path of the folder. The folder picker works only in the desktop app, not in a browser.'}
            data-testid="add-source-path"
            value={path}
            onChange={(e) => setPath(e.currentTarget.value)}
            required
            style={{ flex: 1, minWidth: 0 }}
          />
          <Button variant="default" onClick={() => void pick()} disabled={!canPick} leftSection={<GameIcon name="source" size={18} />} data-testid="add-source-pick">
            Choose folder&hellip;
          </Button>
        </Group>
        <Text size="sm" data-testid="add-source-project">
          It will belong to the current project, <strong>{project.name}</strong>.
        </Text>
        {error ? (
          <Alert color="red" role="alert" title="Not added" data-testid="source-error">
            {error}
          </Alert>
        ) : null}
        {done ? (
          <Alert color="green" role="status">
            {done}
          </Alert>
        ) : null}
        <Button type="submit" loading={busy} disabled={!name.trim() || !path.trim()} data-testid="add-source-submit" w="fit-content">
          Add folder
        </Button>
      </Stack>
    </form>
  )
}
