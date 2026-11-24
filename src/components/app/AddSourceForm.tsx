'use client'

import { Alert, Button, Stack, TextInput } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useState } from 'react'

const OS_LABEL: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }

export function AddSourceForm({ os }: { os: string }) {
  const router = useRouter()
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setDone(null)
    try {
      const res = await fetch('/api/folder-sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), mappings: { [os]: path.trim() } }),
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
          aria-label="Source name"
          data-testid="add-source-name"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          required
        />
        <TextInput
          label={`Folder path (${OS_LABEL[os] ?? os})`}
          aria-label="Folder path"
          description="Type the full path of the folder. A native folder picker comes later."
          data-testid="add-source-path"
          value={path}
          onChange={(e) => setPath(e.currentTarget.value)}
          required
        />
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
