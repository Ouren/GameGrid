'use client'

import { Alert, Button, Group, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useEffect, useRef, useState, useTransition } from 'react'

import { addVersionToAsset, searchFilesToAdd } from './assetActions'
import { Hint } from './PageHeader'

export interface NewVersionQuickFile {
  id: number
  name: string
  relPath: string
}

export interface NewVersionFormProps {
  assetId: number
  nextVersionNumber: number
  latestVersion?: {
    number: number
    files: NewVersionQuickFile[]
  } | null
  assetFiles?: NewVersionQuickFile[]
}

/**
 * Inline `+ New version` workflow on `/assets/[id]`. Reuses `addVersionToAsset` and
 * `searchFilesToAdd` so version numbering and non-code file checks stay in one place.
 */
export function NewVersionForm({ assetId, nextVersionNumber, latestVersion, assetFiles = [] }: NewVersionFormProps) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [results, setResults] = useState<NewVersionQuickFile[] | null>(null)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [selected, setSelected] = useState<NewVersionQuickFile[]>([])
  const [description, setDescription] = useState('')
  const [msg, setMsg] = useState<{ text: string; bad: boolean; versionId?: number; createdNumber?: number } | null>(null)
  const [searching, startSearch] = useTransition()
  const [creating, startCreate] = useTransition()

  const openBtnRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const returnFocus = useRef(false)

  useEffect(() => {
    if (open) {
      searchInputRef.current?.focus()
    } else if (returnFocus.current) {
      returnFocus.current = false
      openBtnRef.current?.focus()
    }
  }, [open])

  const selectedIds = new Set(selected.map((f) => f.id))

  const addPicked = (files: NewVersionQuickFile[]) => {
    setSelected((prev) => {
      const seen = new Set(prev.map((f) => f.id))
      const next = [...prev]
      for (const f of files) {
        if (!seen.has(f.id)) {
          seen.add(f.id)
          next.push(f)
        }
      }
      return next
    })
  }

  const removePicked = (id: number) => {
    setSelected((prev) => prev.filter((f) => f.id !== id))
  }

  const runSearch = () => {
    const text = q.trim()
    if (!text) return
    setSearchError(null)
    startSearch(async () => {
      try {
        setResults(await searchFilesToAdd(text))
      } catch {
        setSearchError('Could not search files.')
        setResults(null)
      }
    })
  }

  const cancel = () => {
    returnFocus.current = true
    setOpen(false)
    setSearchError(null)
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (selected.length === 0) return
    setMsg(null)
    startCreate(async () => {
      const r = await addVersionToAsset(
        assetId,
        selected.map((f) => f.id),
        description,
      )
      if (r.ok) {
        setMsg({ text: `Created v${nextVersionNumber}.`, bad: false, versionId: r.versionId, createdNumber: nextVersionNumber })
        setSelected([])
        setDescription('')
        setQ('')
        setResults(null)
        setSearchError(null)
        returnFocus.current = true
        setOpen(false)
        router.refresh()
      } else {
        setMsg({ text: r.error, bad: true })
      }
    })
  }

  const latestFiles = latestVersion?.files ?? []

  return (
    <Stack gap="xs" mt="sm" maw={640}>
      <Group gap="xs">
        <Button
          ref={openBtnRef}
          type="button"
          size="compact-sm"
          variant="default"
          aria-expanded={open}
          data-testid="new-version-open"
          onClick={() => {
            setMsg(null)
            setOpen((v) => !v)
          }}
        >
          + New version
        </Button>
      </Group>

      {open ? (
        <div
          role="region"
          aria-label={`New version v${nextVersionNumber} panel`}
          data-testid="new-version-form"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !creating) {
              e.stopPropagation()
              cancel()
            }
          }}
          style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 6, padding: 12 }}
        >
          <Stack gap="sm">
            {latestFiles.length > 0 || assetFiles.length > 0 ? (
              <Group gap="xs" wrap="wrap">
                {latestFiles.length > 0 && latestVersion ? (
                  <Button
                    type="button"
                    size="compact-sm"
                    variant="default"
                    data-testid="new-version-use-latest"
                    onClick={() => addPicked(latestFiles)}
                  >
                    Use v{latestVersion.number} files ({latestFiles.length})
                  </Button>
                ) : null}
                {assetFiles.length > 0 ? (
                  <Button
                    type="button"
                    size="compact-sm"
                    variant="default"
                    data-testid="new-version-use-asset-files"
                    onClick={() => addPicked(assetFiles)}
                  >
                    Use asset files ({assetFiles.length})
                  </Button>
                ) : null}
              </Group>
            ) : null}

            <Group align="flex-end" gap="xs">
              <TextInput
                ref={searchInputRef}
                label="Search files by name"
                data-testid="new-version-file-search"
                value={q}
                onChange={(e) => setQ(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    runSearch()
                  }
                }}
              />
              <Button
                type="button"
                variant="default"
                loading={searching}
                disabled={!q.trim()}
                data-testid="new-version-file-search-submit"
                onClick={runSearch}
              >
                Search
              </Button>
            </Group>
            <Hint>Up to 20 matching non-code files present on disk are shown.</Hint>

            {searchError ? (
              <Text size="sm" style={{ color: 'var(--gg-bad)' }} role="alert" data-testid="new-version-search-error">
                {searchError}
              </Text>
            ) : null}

            {results ? (
              results.length === 0 ? (
                <Text size="sm" data-testid="new-version-search-empty">
                  No matching files.
                </Text>
              ) : (
                <ul aria-label="Matching files" style={{ margin: 0, paddingLeft: 18 }}>
                  {results.map((f) => {
                    const already = selectedIds.has(f.id)
                    return (
                      <li key={f.id} data-testid="new-version-search-result">
                        {f.name}{' '}
                        <Text span size="xs" c="dimmed">
                          {f.relPath}
                        </Text>{' '}
                        <Button
                          type="button"
                          size="compact-sm"
                          variant="default"
                          disabled={already}
                          data-testid="new-version-search-add"
                          aria-label={already ? `${f.name} already selected` : `Add ${f.name} to new version`}
                          onClick={() => addPicked([f])}
                        >
                          {already ? 'Selected' : 'Add'}
                        </Button>
                      </li>
                    )
                  })}
                </ul>
              )
            ) : null}

            <form aria-label={`Create v${nextVersionNumber}`} onSubmit={submit}>
              <Stack gap="xs">
                <div>
                  <Text size="sm" fw={600} data-testid="new-version-selected-count">
                    Selected files ({selected.length})
                  </Text>
                  {selected.length === 0 ? (
                    <Text size="xs" c="dimmed">
                      Pick at least one file above to create this version.
                    </Text>
                  ) : (
                    <ul aria-label="Selected files" style={{ margin: '4px 0 0', paddingLeft: 18 }} data-testid="new-version-selected-list">
                      {selected.map((f) => (
                        <li key={f.id} data-testid="new-version-selected-item">
                          {f.name}{' '}
                          <Text span size="xs" c="dimmed">
                            {f.relPath}
                          </Text>{' '}
                          <Button
                            type="button"
                            size="compact-sm"
                            variant="subtle"
                            color="red"
                            data-testid="new-version-selected-remove"
                            aria-label={`Remove ${f.name}`}
                            onClick={() => removePicked(f.id)}
                          >
                            Remove
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <TextInput
                  label="Description (optional)"
                  data-testid="new-version-description"
                  value={description}
                  maxLength={200}
                  onChange={(e) => setDescription(e.currentTarget.value)}
                />

                <Group gap="xs">
                  <Button type="submit" loading={creating} disabled={selected.length === 0} data-testid="new-version-submit">
                    Create v{nextVersionNumber}
                  </Button>
                  <Button type="button" variant="subtle" data-testid="new-version-cancel" onClick={cancel}>
                    Cancel
                  </Button>
                </Group>
              </Stack>
            </form>
          </Stack>
        </div>
      ) : null}

      {msg ? (
        <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid={msg.bad ? 'new-version-error' : 'new-version-status'}>
          {msg.text}{' '}
          {msg.versionId ? (
            <Link prefetch={false} className="gg-link" href={`/versions/${msg.versionId}`} data-testid="new-version-created-link">
              Open v{msg.createdNumber ?? nextVersionNumber}
            </Link>
          ) : null}
        </Alert>
      ) : null}
    </Stack>
  )
}
