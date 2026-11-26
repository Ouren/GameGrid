'use client'

import { Alert, Button, Group, Stack, Text, TextInput } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useState, useTransition } from 'react'

import { addFilesToVersion, removeFileFromVersion, searchFilesToAdd } from './assetActions'
import { Hint } from './PageHeader'
import { Tip } from './Tip'

/** One "Remove" button per file row on the version page. A file with a current publish cannot be removed. */
export function RemoveFileButton({ versionId, fileId, name }: { versionId: number; fileId: number; name: string }) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  return (
    <>
      <Tip label="Takes the file out of this version; the file itself is not deleted. A file published from this version cannot be removed.">
        <Button
          size="compact-sm"
          variant="subtle"
          color="red"
          loading={pending}
          data-testid="version-file-remove"
          aria-label={`Remove ${name} from this version`}
          onClick={() =>
            start(async () => {
              const r = await removeFileFromVersion(versionId, fileId)
              if (r.ok) router.refresh()
              else setError(r.error)
            })
          }
        >
          Remove
        </Button>
      </Tip>
      {error ? (
        <Text size="xs" c="red" role="alert" data-testid="version-file-error">
          {error}
        </Text>
      ) : null}
    </>
  )
}

/** Search files by name and add them to the version. */
export function AddFilesBox({ versionId }: { versionId: number }) {
  const router = useRouter()
  const [q, setQ] = useState('')
  const [results, setResults] = useState<{ id: number; name: string; relPath: string }[] | null>(null)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [pending, start] = useTransition()

  const search = () =>
    start(async () => {
      setMsg(null)
      setResults(await searchFilesToAdd(q))
    })
  const add = (id: number, name: string) =>
    start(async () => {
      const r = await addFilesToVersion(versionId, [id])
      setMsg({ text: r.ok ? `Added ${name}.` : r.error, bad: !r.ok })
      if (r.ok) router.refresh()
    })

  return (
    <Stack gap="xs" maw={560}>
      <form
        aria-label="Add files to this version"
        onSubmit={(e) => {
          e.preventDefault()
          search()
        }}
      >
        <Group align="flex-end" gap="xs">
          <TextInput label="Add files by name" data-testid="version-add-search" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
          <Button type="submit" variant="default" loading={pending} disabled={!q.trim()} data-testid="version-add-submit">
            Search
          </Button>
        </Group>
      </form>
      <Hint>Type part of a file name. Up to 20 matches are shown; code files and missing files are left out.</Hint>
      {results ? (
        results.length === 0 ? (
          <Text size="sm">No matching files.</Text>
        ) : (
          <ul aria-label="Matching files" style={{ margin: 0, paddingLeft: 18 }}>
            {results.map((f) => (
              <li key={f.id} data-testid="version-add-result">
                {f.name} <Text span size="xs" c="dimmed">{f.relPath}</Text>{' '}
                <Button size="compact-sm" variant="default" data-testid="version-add-file" aria-label={`Add ${f.name} to this version`} onClick={() => add(f.id, f.name)}>
                  Add
                </Button>
              </li>
            ))}
          </ul>
        )
      ) : null}
      {msg ? (
        <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid="version-add-message">
          {msg.text}
        </Alert>
      ) : null}
    </Stack>
  )
}
