'use client'

import { Alert, Button, Group, NativeSelect, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useState, useTransition } from 'react'

import { compareHref } from './compareTargets'
import { Hint } from './PageHeader'
import { addVersionToAsset, createAssetFromFiles, listAssets } from './assetActions'

const TYPES = ['character', 'environment', 'prop', 'vfx', 'ui', 'audio', 'animation', 'other']

/**
 * Shown while files are selected in the browser: make them a new asset (with its first version) or a
 * new version of an existing asset. The version number assigns itself.
 */
export function SelectionBar({ selected, onClear }: { selected: number[]; onClear: () => void }) {
  const router = useRouter()
  const [mode, setMode] = useState<null | 'asset' | 'version'>(null)
  const [name, setName] = useState('')
  const [type, setType] = useState('other')
  const [assets, setAssets] = useState<{ id: number; name: string }[] | null>(null)
  const [assetId, setAssetId] = useState('')
  const [desc, setDesc] = useState('')
  const [msg, setMsg] = useState<{ text: string; bad: boolean; href?: string } | null>(null)
  const [pending, start] = useTransition()

  if (selected.length === 0 && !msg) return null

  const openVersion = () => {
    setMode('version')
    setMsg(null)
    start(async () => {
      const list = await listAssets()
      setAssets(list)
      setAssetId(list[0] ? String(list[0].id) : '')
    })
  }

  const done = (versionId: number, text: string) => {
    setMsg({ text, bad: false, href: `/versions/${versionId}` })
    setMode(null)
    setName('')
    setDesc('')
    onClear()
    router.refresh()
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

  return (
    <Stack gap="xs" mb="sm" p="xs" data-testid="selection-bar" role="region" aria-label="Selected files" style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 4 }}>
      {selected.length > 0 ? (
        <Group gap="xs">
          <Text size="sm" fw={600} data-testid="selection-count" role="status">
            {selected.length} selected
          </Text>
          <Button size="compact-sm" variant="default" onClick={() => { setMode('asset'); setMsg(null) }} aria-expanded={mode === 'asset'} data-testid="create-asset-open">
            Create asset…
          </Button>
          <Button size="compact-sm" variant="default" onClick={openVersion} aria-expanded={mode === 'version'} data-testid="add-version-open">
            Add as new version of…
          </Button>
          {selected.length === 2 ? (
            <Button size="compact-sm" variant="default" component={Link} href={compareHref(selected[0]!, selected[1]!)} data-testid="compare-selected">
              Compare
            </Button>
          ) : null}
          <Button size="compact-sm" variant="subtle" onClick={() => { onClear(); setMode(null) }} data-testid="selection-clear">
            Clear selection
          </Button>
        </Group>
      ) : null}

      {mode === 'asset' ? <Hint>This makes a new asset with the selected files as version 1.</Hint> : null}
      {mode === 'version' ? <Hint>The selected files become the chosen asset&rsquo;s next version. The version number is assigned for you.</Hint> : null}

      {mode === 'asset' ? (
        <form
          aria-label="Create asset"
          onSubmit={(e) => {
            e.preventDefault()
            createAsset()
          }}
        >
          <Group align="flex-end" gap="xs">
            <TextInput label="Asset name" data-testid="asset-name" value={name} maxLength={120} onChange={(e) => setName(e.currentTarget.value)} />
            <NativeSelect label="Type" data-testid="asset-type" value={type} onChange={(e) => setType(e.currentTarget.value)} data={TYPES} />
            <Button type="submit" loading={pending} disabled={!name.trim()} data-testid="create-asset-confirm">
              Create
            </Button>
          </Group>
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
          <Group align="flex-end" gap="xs">
            {assets && assets.length === 0 ? (
              <Text size="sm">There are no assets yet. Create one first.</Text>
            ) : (
              <NativeSelect label="Asset" data-testid="version-asset" value={assetId} onChange={(e) => setAssetId(e.currentTarget.value)} data={(assets ?? []).map((a) => ({ value: String(a.id), label: a.name }))} />
            )}
            <TextInput label="Description (optional)" data-testid="version-description" value={desc} maxLength={200} onChange={(e) => setDesc(e.currentTarget.value)} />
            <Button type="submit" loading={pending} disabled={!assetId} data-testid="add-version-confirm">
              Add version
            </Button>
          </Group>
        </form>
      ) : null}

      {msg ? (
        <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid="selection-message">
          {msg.text}{' '}
          {msg.href ? (
            <Link className="gg-link" href={msg.href} data-testid="created-link">
              Open the version
            </Link>
          ) : null}
        </Alert>
      ) : null}
    </Stack>
  )
}
