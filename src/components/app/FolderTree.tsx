'use client'

import { Button, Stack, Text, UnstyledButton } from '@mantine/core'
import React, { useMemo, useState } from 'react'

import type { TreeDir } from './browserActions'

interface Props {
  sources: { id: string; name: string; count: number }[]
  dirs: TreeDir[]
  /** `${sourceId}:${dir}` or '' for everything. */
  selected: string
  onSelect: (folder: string) => void
  error?: boolean
  onRetry?: () => void
}

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

/** A plain tree: text and counts only (no icons), keyboard reachable, one tab stop per item. */
export const FolderTree = React.memo(function FolderTree({ sources, dirs, selected, onSelect, error, onRetry }: Props) {
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const children = useMemo(() => {
    const m = new Map<string, TreeDir[]>()
    for (const d of dirs) {
      const k = `${d.sourceId}:${parentOf(d.path)}`
      const list = m.get(k)
      if (list) list.push(d)
      else m.set(k, [d])
    }
    return m
  }, [dirs])

  const toggle = (key: string) =>
    setOpen((prev) => {
      const n = new Set(prev)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })

  const renderNode = (key: string, label: string, count: number, level: number, kids: TreeDir[]) => {
    const expanded = open.has(key)
    const isSel = selected === key
    return (
      <li key={key} role="treeitem" aria-expanded={kids.length ? expanded : undefined} aria-selected={isSel} aria-level={level}>
        <div style={{ display: 'flex', alignItems: 'center', paddingLeft: (level - 1) * 14 }}>
          {kids.length ? (
            <UnstyledButton
              onClick={() => toggle(key)}
              aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`}
              style={{ width: 24, height: 24, textAlign: 'center' }}
            >
              {expanded ? '▾' : '▸'}
            </UnstyledButton>
          ) : (
            <span style={{ width: 24 }} />
          )}
          <UnstyledButton
            onClick={() => onSelect(key)}
            data-testid="tree-folder"
            style={{ flex: 1, minHeight: 24, padding: '2px 4px', fontWeight: isSel ? 700 : 400, textDecoration: isSel ? 'underline' : 'none' }}
          >
            {label} <span style={{ opacity: 0.7 }}>({count})</span>
          </UnstyledButton>
        </div>
        {kids.length && expanded ? (
          <ul role="group" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {kids.map((d) => renderNode(`${d.sourceId}:${d.path}`, base(d.path), d.count, level + 1, children.get(`${d.sourceId}:${d.path}`) ?? []))}
          </ul>
        ) : null}
      </li>
    )
  }

  return (
    <nav aria-label="Folders">
      {error ? (
        <Stack gap={4} mb="xs" role="alert" data-testid="tree-error">
          <Text size="xs" c="red">
            Could not load folders.
          </Text>
          {onRetry ? (
            <Button size="compact-xs" variant="default" w="fit-content" data-testid="tree-retry" onClick={onRetry}>
              Try again
            </Button>
          ) : null}
        </Stack>
      ) : null}
      <ul role="tree" aria-label="Folder tree" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        <li role="treeitem" aria-selected={selected === ''}>
          <UnstyledButton onClick={() => onSelect('')} data-testid="tree-all" style={{ minHeight: 24, padding: '2px 4px', fontWeight: selected === '' ? 700 : 400 }}>
            All files
          </UnstyledButton>
        </li>
        {sources.map((s) => renderNode(`${s.id}:`, s.name, s.count, 1, children.get(`${s.id}:`) ?? []))}
      </ul>
    </nav>
  )
})
