'use client'

import { Alert, Button, Group, NativeSelect, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useEffect, useRef, useState, useTransition } from 'react'

import { sameNamedAsset } from '@/naming/assetFromFiles'

import { compareHref } from '@/model/compareTargets'
import { Hint } from './PageHeader'
import { addVersionToAsset, createAssetFromFiles, listAssets, referencedDependenciesForFiles, suggestAssetFromFiles } from './assetActions'
import { bulkReviewFiles } from './reviewActions'
import { bulkTagFiles } from './tagActions'
import { linkFilesToTask } from './taskApi'
import { TaskPicker } from './TaskPicker'

const TYPES = ['character', 'environment', 'prop', 'vfx', 'ui', 'audio', 'animation', 'other']
const REVIEW_CHOICES = [
  { value: 'approved', label: 'Approved' },
  { value: 'needs-changes', label: 'Needs changes' },
  { value: 'pending', label: 'Pending' },
]

/**
 * Shown while files are selected in the browser: make them a new asset (with its first version) or a
 * new version of an existing asset. The version number assigns itself.
 */
export function SelectionBar({
  selected,
  onClear,
  onAddFiles,
}: {
  selected: number[]
  onClear: () => void
  onAddFiles?: (ids: number[]) => void
}) {
  const router = useRouter()
  const [mode, setMode] = useState<null | 'asset' | 'version' | 'task' | 'tag' | 'review'>(null)
  // The name and type are filled from the selected files. The name is shown as text; changing it is a deliberate step.
  const [name, setName] = useState('')
  const [type, setType] = useState('other')
  const [editingName, setEditingName] = useState(false)
  const [typedName, setTypedName] = useState(false)
  const [typedType, setTypedType] = useState(false)
  const nameInput = useRef<HTMLInputElement>(null)
  const changeButton = useRef<HTMLButtonElement>(null)
  const focusing = useRef<'field' | 'button' | null>(null)
  const [assets, setAssets] = useState<{ id: number; name: string }[] | null>(null)
  const [assetId, setAssetId] = useState('')
  const [desc, setDesc] = useState('')
  const [bulkTag, setBulkTag] = useState('')
  const [bulkReviewStatus, setBulkReviewStatus] = useState('approved')
  const [bulkReviewNote, setBulkReviewNote] = useState('')
  const [exportingFormat, setExportingFormat] = useState<null | 'csv' | 'json'>(null)
  const [msg, setMsg] = useState<{ text: string; bad: boolean; href?: string; linkLabel?: string } | null>(null)
  const [extraDeps, setExtraDeps] = useState<{
    forKey: string
    data: { ids: number[]; names: string[]; truncated: boolean }
  } | null>(null)
  const [pending, start] = useTransition()

  const key = selected.join(',')
  // The focus follows the swap between the name as text and the field, so a keyboard user is not left on a button that went.
  useEffect(() => {
    if (focusing.current === 'field') nameInput.current?.focus()
    if (focusing.current === 'button') changeButton.current?.focus()
    focusing.current = null
  }, [editingName])
  // A new selection refills what the person has not typed themselves.
  useEffect(() => {
    if (mode !== 'asset' || !selected.length || (typedName && typedType)) return
    let stale = false
    void suggestAssetFromFiles(selected).then((s) => {
      if (stale) return
      if (!typedName) setName(s.name)
      if (!typedType) setType(s.type)
    })
    return () => {
      stale = true
    }
    // selected is read through its key: the parent passes a new array each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, key, typedName, typedType])

  const depsKey = (mode === 'asset' || mode === 'version') && selected.length > 0 ? `${mode}:${key}` : ''
  useEffect(() => {
    if (!depsKey) return
    let stale = false
    void referencedDependenciesForFiles(selected).then((data) => {
      if (!stale) setExtraDeps(data.ids.length > 0 ? { forKey: depsKey, data } : null)
    })
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depsKey])
  const visibleExtraDeps = depsKey && extraDeps?.forKey === depsKey ? extraDeps.data : null

  if (selected.length === 0 && !msg) return null

  const openAsset = () => {
    setMode('asset')
    setMsg(null)
    setEditingName(false)
    setTypedName(false)
    setTypedType(false)
    start(async () => {
      const [list, s] = await Promise.all([listAssets(), suggestAssetFromFiles(selected)])
      setAssets(list)
      setName(s.name)
      setType(s.type)
    })
  }

  const openVersion = (preferred?: number) => {
    setMode('version')
    setMsg(null)
    start(async () => {
      const list = await listAssets()
      setAssets(list)
      setAssetId(preferred && list.some((a) => a.id === preferred) ? String(preferred) : list[0] ? String(list[0].id) : '')
    })
  }

  /** Back to what the files say, and the field closes. */
  const useFilesName = () => {
    focusing.current = 'button'
    setEditingName(false)
    setTypedName(false)
    start(async () => {
      const s = await suggestAssetFromFiles(selected)
      setName(s.name)
    })
  }

  const done = (versionId: number, text: string) => {
    setMsg({ text, bad: false, href: `/versions/${versionId}`, linkLabel: 'Open the version' })
    setMode(null)
    setName('')
    setDesc('')
    onClear()
    router.refresh()
  }

  const linkSelectedToTask = async (taskId: string) => {
    setMsg(null)
    try {
      const r = await linkFilesToTask(taskId, selected)
      if (r.added > 0) {
        const extra = r.already ? ` (${r.already} already linked.)` : ''
        setMsg({ text: `Linked ${r.added} file${r.added === 1 ? '' : 's'} to the task.${extra}`, bad: false, href: `/tasks/${taskId}`, linkLabel: 'Open the task' })
        setMode(null)
        onClear()
        router.refresh()
      } else {
        setMsg({ text: 'Already linked to that task.', bad: false, href: `/tasks/${taskId}`, linkLabel: 'Open the task' })
      }
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'Could not link files to the task.', bad: true })
    }
  }

  const createAsset = () =>
    start(async () => {
      const r = await createAssetFromFiles(name, type, selected)
      if (r.ok) done(r.versionId, `Created asset "${name.trim()}" with version 1.`)
      else setMsg({ text: r.error, bad: true })
    })
  const createVersion = () =>
    start(async () => {
      const r = await addVersionToAsset(Number(assetId), selected, desc)
      if (r.ok) done(r.versionId, 'Added a new version.')
      else setMsg({ text: r.error, bad: true })
    })

  const applyBulkTag = (action: 'add' | 'remove') =>
    start(async () => {
      const r = await bulkTagFiles(selected, bulkTag, action)
      if (r.ok) {
        setMsg({
          text: `${r.action === 'add' ? 'Added' : 'Hid'} tag "${r.tag}" on ${r.count} file${r.count === 1 ? '' : 's'}.`,
          bad: false,
        })
        setBulkTag('')
        setMode(null)
        router.refresh()
      } else {
        setMsg({ text: r.error, bad: true })
      }
    })

  const applyBulkReview = () =>
    start(async () => {
      const r = await bulkReviewFiles(selected, bulkReviewStatus, bulkReviewNote)
      if (r.ok) {
        const skipped = r.skippedUnversioned > 0 ? ` (${r.skippedUnversioned} unversioned skipped.)` : ''
        setMsg({
          text: `Marked ${r.updated} version${r.updated === 1 ? '' : 's'} as ${r.status}.${skipped}`,
          bad: false,
        })
        setBulkReviewNote('')
        setMode(null)
        router.refresh()
      } else {
        setMsg({ text: r.error, bad: true })
      }
    })

  const downloadManifest = async (format: 'csv' | 'json') => {
    setMsg(null)
    setExportingFormat(format)
    try {
      const res = await fetch('/runtime/files/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileIds: selected, format }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        setMsg({ text: body.error ?? 'Could not export manifest.', bad: true })
        return
      }
      const blob = await res.blob()
      const day = new Date().toISOString().slice(0, 10)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `gamegrid-manifest-${day}.${format}`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      setMsg({ text: `Exported ${selected.length} file${selected.length === 1 ? '' : 's'} as ${format.toUpperCase()}.`, bad: false })
    } catch {
      setMsg({ text: 'Could not export manifest.', bad: true })
    } finally {
      setExportingFormat(null)
    }
  }

  const sameAsset = mode === 'asset' ? sameNamedAsset(assets ?? [], name) : undefined

  return (
    <Stack gap="xs" mb="sm" p="sm" data-testid="selection-bar" role="region" aria-label="Selected files" style={{ background: 'var(--gg-card)', border: '1px solid var(--mantine-color-default-border)', borderRadius: 8, boxShadow: 'var(--mantine-shadow-xs)' }}>
      {selected.length > 0 ? (
        <Group gap="xs" align="center" wrap="wrap">
          <Text size="sm" fw={600} className="gg-num" data-testid="selection-count" role="status">
            {selected.length} selected
          </Text>
          <Button size="compact-sm" variant="default" onClick={openAsset} aria-expanded={mode === 'asset'} data-testid="create-asset-open">
            Create asset…
          </Button>
          <Button size="compact-sm" variant="default" onClick={() => openVersion()} aria-expanded={mode === 'version'} data-testid="add-version-open">
            Add as new version of…
          </Button>
          <Button size="compact-sm" variant="default" onClick={() => { setMode((m) => (m === 'task' ? null : 'task')); setMsg(null) }} aria-expanded={mode === 'task'} data-testid="link-task-open">
            Link to task…
          </Button>
          <Button size="compact-sm" variant="default" onClick={() => { setMode((m) => (m === 'tag' ? null : 'tag')); setMsg(null) }} aria-expanded={mode === 'tag'} data-testid="bulk-tag-open">
            Tag…
          </Button>
          <Button size="compact-sm" variant="default" onClick={() => { setMode((m) => (m === 'review' ? null : 'review')); setMsg(null) }} aria-expanded={mode === 'review'} data-testid="bulk-review-open">
            Review…
          </Button>
          {selected.length === 2 ? (
            <Button size="compact-sm" variant="default" component={Link} prefetch={false} href={compareHref(selected[0]!, selected[1]!)} data-testid="compare-selected">
              Compare
            </Button>
          ) : null}
          <Button size="compact-sm" variant="default" loading={exportingFormat === 'csv'} onClick={() => void downloadManifest('csv')} data-testid="export-manifest-csv">
            Export CSV
          </Button>
          <Button size="compact-sm" variant="default" loading={exportingFormat === 'json'} onClick={() => void downloadManifest('json')} data-testid="export-manifest-json">
            Export JSON
          </Button>
          <Button size="compact-sm" variant="subtle" onClick={() => { onClear(); setMode(null) }} data-testid="selection-clear">
            Clear selection
          </Button>
        </Group>
      ) : null}

      {mode === 'asset' ? <Hint>This makes a new asset with the selected files as version 1. Its name and type come from the files.</Hint> : null}
      {mode === 'version' ? <Hint>The selected files become the chosen asset&rsquo;s next version. The version number is assigned for you.</Hint> : null}
      {mode === 'task' ? <Hint>Link the selected files to an existing task.</Hint> : null}
      {mode === 'tag' ? <Hint>Add or hide a tag across all selected files.</Hint> : null}
      {mode === 'review' ? <Hint>Update review status on every versioned file in this selection.</Hint> : null}

      {mode === 'asset' ? (
        <form
          aria-label="Create asset"
          onSubmit={(e) => {
            e.preventDefault()
            createAsset()
          }}
        >
          <Stack gap={6}>
            <Group gap="xs" align="center" wrap="wrap">
              <Text size="sm">Name:</Text>
              {editingName ? (
                <>
                  <TextInput
                    size="xs"
                    aria-label="Asset name"
                    data-testid="asset-name"
                    value={name}
                    maxLength={120}
                    ref={nameInput}
                    onChange={(e) => {
                      setName(e.currentTarget.value)
                      setTypedName(true)
                    }}
                  />
                  <Button type="button" size="compact-sm" variant="subtle" data-testid="asset-name-reset" onClick={useFilesName}>
                    {selected.length > 1 ? 'Use the files’ name' : 'Use the file’s name'}
                  </Button>
                </>
              ) : (
                <>
                  <Text size="sm" fw={600} data-testid="asset-name-shown" style={{ overflowWrap: 'anywhere' }}>
                    {name || 'Reading the files…'}
                  </Text>
                  <Button type="button" size="compact-sm" variant="subtle" data-testid="asset-name-change" ref={changeButton} onClick={() => { focusing.current = 'field'; setEditingName(true) }}>
                    Change name…
                  </Button>
                </>
              )}
            </Group>
            {editingName ? <Hint>The asset’s name is what tasks, versions and GitHub’s Asset field show. Only change it if you are certain.</Hint> : null}
            {sameAsset ? (
              <Alert color="yellow" role="status" data-testid="asset-name-exists">
                An asset named “{sameAsset.name}” already exists in this project.{' '}
                <Link prefetch={false} className="gg-link" href={`/assets/${sameAsset.id}`} data-testid="asset-name-exists-link">
                  Open it
                </Link>
                . Did you mean to add these files to it?{' '}
                <Button type="button" size="compact-sm" variant="default" data-testid="asset-name-exists-version" onClick={() => openVersion(sameAsset.id)}>
                  Add as new version of “{sameAsset.name}”
                </Button>
              </Alert>
            ) : null}
            <Group align="flex-end" gap="sm" wrap="wrap">
              <NativeSelect
                label="Type"
                data-testid="asset-type"
                value={type}
                onChange={(e) => {
                  setType(e.currentTarget.value)
                  setTypedType(true)
                }}
                data={TYPES}
              />
              <Button type="submit" loading={pending} disabled={!name.trim()} data-testid="create-asset-confirm">
                Create
              </Button>
              {onAddFiles && visibleExtraDeps && visibleExtraDeps.ids.length > 0 ? (
                <Button
                  type="button"
                  size="compact-sm"
                  variant="light"
                  data-testid="include-referenced-deps"
                  onClick={() => onAddFiles(visibleExtraDeps.ids)}
                  title={visibleExtraDeps.names.slice(0, 8).join(', ')}
                >
                  Include referenced textures/materials (+{visibleExtraDeps.ids.length})
                </Button>
              ) : null}
            </Group>
          </Stack>
        </form>
      ) : null}

      {mode === 'version' ? (
        <form
          aria-label="Add as new version"
          onSubmit={(e) => {
            e.preventDefault()
            createVersion()
          }}
        >
          <Group align="flex-end" gap="sm" wrap="wrap">
            {assets && assets.length === 0 ? (
              <Text size="sm">There are no assets yet. Create one first.</Text>
            ) : (
              <NativeSelect label="Asset" data-testid="version-asset" value={assetId} onChange={(e) => setAssetId(e.currentTarget.value)} data={(assets ?? []).map((a) => ({ value: String(a.id), label: a.name }))} />
            )}
            <TextInput label="Description (optional)" data-testid="version-description" value={desc} maxLength={200} onChange={(e) => setDesc(e.currentTarget.value)} />
            <Button type="submit" loading={pending} disabled={!assetId} data-testid="add-version-confirm">
              Add version
            </Button>
            {onAddFiles && visibleExtraDeps && visibleExtraDeps.ids.length > 0 ? (
              <Button
                type="button"
                size="compact-sm"
                variant="light"
                data-testid="include-referenced-deps"
                onClick={() => onAddFiles(visibleExtraDeps.ids)}
                title={visibleExtraDeps.names.slice(0, 8).join(', ')}
              >
                Include referenced textures/materials (+{visibleExtraDeps.ids.length})
              </Button>
            ) : null}
          </Group>
        </form>
      ) : null}

      {mode === 'task' ? <TaskPicker onPick={linkSelectedToTask} /> : null}

      {mode === 'tag' ? (
        <form
          aria-label="Bulk tag selected files"
          onSubmit={(e) => {
            e.preventDefault()
            applyBulkTag('add')
          }}
        >
          <Group align="flex-end" gap="sm" wrap="wrap">
            <TextInput
              label="Tag name"
              placeholder="e.g. hero-prop"
              maxLength={64}
              value={bulkTag}
              onChange={(e) => setBulkTag(e.currentTarget.value)}
              data-testid="bulk-tag-input"
            />
            <Button type="submit" loading={pending} disabled={!bulkTag.trim()} data-testid="bulk-tag-add">
              Add tag
            </Button>
            <Button type="button" variant="default" loading={pending} disabled={!bulkTag.trim()} onClick={() => applyBulkTag('remove')} data-testid="bulk-tag-remove">
              Hide tag
            </Button>
          </Group>
        </form>
      ) : null}

      {mode === 'review' ? (
        <form
          aria-label="Bulk review selected files"
          onSubmit={(e) => {
            e.preventDefault()
            applyBulkReview()
          }}
        >
          <Group align="flex-end" gap="sm" wrap="wrap">
            <NativeSelect
              label="Review status"
              value={bulkReviewStatus}
              onChange={(e) => setBulkReviewStatus(e.currentTarget.value)}
              data={REVIEW_CHOICES}
              data-testid="bulk-review-status"
            />
            <TextInput
              label="Note (optional)"
              maxLength={200}
              value={bulkReviewNote}
              onChange={(e) => setBulkReviewNote(e.currentTarget.value)}
              data-testid="bulk-review-note"
            />
            <Button type="submit" loading={pending} data-testid="bulk-review-apply">
              Apply review
            </Button>
          </Group>
        </form>
      ) : null}

      {msg ? (
        <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid="selection-message">
          {msg.text}{' '}
          {msg.href ? (
            <Link prefetch={false} className="gg-link" href={msg.href} data-testid="created-link">
              {msg.linkLabel ?? 'Open the version'}
            </Link>
          ) : null}
        </Alert>
      ) : null}
    </Stack>
  )
}
