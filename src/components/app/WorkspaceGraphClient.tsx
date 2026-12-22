'use client'

import { Badge, Box, Button, Group, SegmentedControl, Stack, Text, TextInput } from '@mantine/core'
import React, { useDeferredValue, useMemo, useState } from 'react'

import { DependencyGraph } from '@/components/app/DependencyGraph'

export interface WorkspaceGraphFileItem {
  id: string
  name: string
  relPath: string
  assetType: string
  incomingCount: number
  outgoingCount: number
  totalRefs: number
}

function shortenLabel(relPath: string, max = 38): string {
  if (relPath.length <= max) return relPath
  return `…${relPath.slice(-(max - 1))}`
}

/** Full-screen workspace dependency graph explorer with searchable file quick-select. */
export function WorkspaceGraphClient({
  files,
  initialFileId,
}: {
  files: WorkspaceGraphFileItem[]
  initialFileId: string | null
}) {
  const [selectedFileId, setSelectedFileId] = useState<string | null>(
    initialFileId && files.some((f) => f.id === initialFileId)
      ? initialFileId
      : (files[0]?.id ?? null),
  )
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [visibleLimit, setVisibleLimit] = useState(100)
  const hasConnected = useMemo(() => files.some((f) => f.totalRefs > 0), [files])
  const hasUnconnected = useMemo(() => files.some((f) => f.totalRefs === 0), [files])
  const [scope, setScope] = useState<'all' | 'connected'>(hasConnected ? 'connected' : 'all')
  const effectiveScope = hasConnected ? scope : 'all'
  const effectiveSelectedFileId =
    selectedFileId && files.some((f) => f.id === selectedFileId)
      ? selectedFileId
      : initialFileId && files.some((f) => f.id === initialFileId)
        ? initialFileId
        : (files[0]?.id ?? null)

  const filteredFiles = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    return files.filter((file) => {
      if (effectiveScope === 'connected' && file.totalRefs === 0 && file.id !== effectiveSelectedFileId) return false
      if (!q) return true
      return (
        file.name.toLowerCase().includes(q) ||
        file.relPath.toLowerCase().includes(q) ||
        file.assetType.toLowerCase().includes(q)
      )
    })
  }, [files, deferredQuery, effectiveScope, effectiveSelectedFileId])

  const shownFiles = useMemo(() => {
    if (filteredFiles.length <= visibleLimit) return filteredFiles
    const slice = filteredFiles.slice(0, visibleLimit)
    if (effectiveSelectedFileId && !slice.some((f) => f.id === effectiveSelectedFileId)) {
      const active = filteredFiles.find((f) => f.id === effectiveSelectedFileId)
      if (active) return [active, ...slice]
    }
    return slice
  }, [filteredFiles, visibleLimit, effectiveSelectedFileId])

  const activeFile = useMemo(
    () => (effectiveSelectedFileId ? files.find((f) => f.id === effectiveSelectedFileId) ?? null : null),
    [files, effectiveSelectedFileId],
  )

  const handleSelect = (id: string) => {
    setSelectedFileId(id)
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.set('fileId', id)
      window.history.replaceState(null, '', url.toString())
    }
  }

  return (
    <Box
      data-testid="workspace-graph"
      style={{
        display: 'flex',
        gap: 12,
        alignItems: 'stretch',
        minHeight: 'calc(100vh - 150px)',
      }}
    >
      <Stack
        gap="xs"
        component="aside"
        aria-label="Project files"
        style={{
          width: 280,
          flex: '0 0 280px',
          border: '1px solid var(--mantine-color-default-border)',
          borderRadius: 'var(--mantine-radius-sm)',
          background: 'var(--gg-panel, var(--mantine-color-body))',
          padding: 10,
          maxHeight: 'calc(100vh - 150px)',
          overflow: 'hidden',
        }}
      >
        <TextInput
          size="xs"
          aria-label="Search project files"
          placeholder="Find file..."
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          rightSection={
            query ? (
              <Button
                size="compact-xs"
                variant="subtle"
                aria-label="Clear file search"
                onClick={() => setQuery('')}
                px={4}
              >
                ×
              </Button>
            ) : undefined
          }
        />

        {hasConnected && hasUnconnected && (
          <SegmentedControl
            size="xs"
            fullWidth
            aria-label="File list filter"
            value={effectiveScope}
            onChange={(v) => setScope(v as 'all' | 'connected')}
            data={[
              { label: 'With links', value: 'connected' },
              { label: 'All files', value: 'all' },
            ]}
          />
        )}

        <Text size="xs" c="dimmed">
          {`${filteredFiles.length} file${filteredFiles.length === 1 ? '' : 's'}`}
        </Text>

        <Stack
          gap={2}
          role="listbox"
          aria-label="Files to inspect"
          style={{ flex: 1, overflowY: 'auto', minHeight: 0, paddingRight: 2 }}
        >
          {filteredFiles.length === 0 ? (
            <Text size="xs" c="dimmed" py="sm">
              No files match this filter.
            </Text>
          ) : (
            shownFiles.map((file) => {
              const isActive = file.id === effectiveSelectedFileId
              return (
                <button
                  key={file.id}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  onClick={() => handleSelect(file.id)}
                  data-testid="workspace-graph-file"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 8px',
                    borderRadius: 'var(--mantine-radius-sm)',
                    border: 'none',
                    borderLeft: isActive
                      ? '3px solid var(--mantine-primary-color-filled)'
                      : '3px solid transparent',
                    background: isActive
                      ? 'var(--mantine-primary-color-light)'
                      : 'transparent',
                    color: 'var(--mantine-color-text)',
                    cursor: 'pointer',
                  }}
                >
                  <Group justify="space-between" gap={4} wrap="nowrap">
                    <Text size="xs" fw={isActive ? 700 : 500} truncate="end" style={{ minWidth: 0 }}>
                      {file.name}
                    </Text>
                    {file.totalRefs > 0 && (
                      <Badge size="xs" variant="light" style={{ flex: '0 0 auto' }}>
                        {file.totalRefs}
                      </Badge>
                    )}
                  </Group>
                  <Text size="xs" c="dimmed" truncate="end" title={file.relPath} style={{ fontSize: 11 }}>
                    {shortenLabel(file.relPath)}
                  </Text>
                </button>
              )
            })
          )}
          {filteredFiles.length > shownFiles.length ? (
            <Button
              type="button"
              variant="subtle"
              size="compact-xs"
              mt={4}
              data-testid="workspace-graph-show-more"
              onClick={() => setVisibleLimit((n) => n + 100)}
            >
              Show more ({filteredFiles.length - shownFiles.length} remaining)
            </Button>
          ) : null}
        </Stack>
      </Stack>

      <Stack gap="xs" style={{ flex: 1, minWidth: 0 }}>
        {activeFile ? (
          <DependencyGraph
            key={activeFile.id}
            fileId={activeFile.id}
            defaultOpen
            fullScreen
          />
        ) : (
          <Box
            p="md"
            style={{
              border: '1px solid var(--mantine-color-default-border)',
              borderRadius: 'var(--mantine-radius-sm)',
              background: 'var(--gg-card, var(--mantine-color-body))',
            }}
          >
            <Text size="sm" c="dimmed">
              Select a file from the list to explore its dependency graph.
            </Text>
          </Box>
        )}
      </Stack>
    </Box>
  )
}
