'use client'

import { Alert, Button, Group, NativeSelect, Stack, Text, TextInput } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useEffect, useRef, useState, useTransition } from 'react'

import { CustomFieldsForm, customFieldsToSend } from './CustomFieldsForm'
import type { CustomValues, FieldDef } from './CustomFieldsForm'
import { assetRenameFacts, updateAsset, updateVersion } from './entityActions'
import { renameWarning } from './assetView'
import type { AssetRenameFacts } from './assetView'

const ASSET_TYPES = ['character', 'environment', 'prop', 'vfx', 'ui', 'audio', 'animation', 'other']
const ASSET_STATUSES = ['todo', 'in-progress', 'review', 'approved', 'final']

/** Edit an asset's name, type, status and custom fields. Server messages show next to each field. */
export function AssetForm({ id, name, assetType, status, customFields, defs }: { id: number; name: string; assetType: string; status: string; customFields: CustomValues; defs: FieldDef[] }) {
  const router = useRouter()
  const [d, setD] = useState({ name, assetType, status, cf: customFields })
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [pending, start] = useTransition()
  // The name is shown as text: changing it is a deliberate step, and saving a changed name asks first.
  const [editingName, setEditingName] = useState(false)
  const [asking, setAsking] = useState<AssetRenameFacts | null | 'loading'>(null)
  const focusing = useRef<'field' | 'button' | null>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const changeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (focusing.current === 'field') nameInput.current?.focus()
    if (focusing.current === 'button') changeButton.current?.focus()
    focusing.current = null
  }, [editingName])

  /** Save asks first when the name changed (not for a trailing space), then saves everything. */
  const save = () => {
    if (d.name.trim() !== name.trim()) {
      setAsking('loading')
      void assetRenameFacts(id).then(setAsking)
      return
    }
    submit()
  }

  const submit = () =>
    start(async () => {
      setAsking(null)
      setError(null)
      setSaved(false)
      setFieldErrors({})
      const r = await updateAsset(id, { name: d.name, assetType: d.assetType, status: d.status, customFields: customFieldsToSend(defs, customFields, d.cf) })
      if (r.ok) {
        setSaved(true)
        setEditingName(false)
        router.refresh()
      } else {
        setError(r.error)
        setFieldErrors(r.fieldErrors)
      }
    })

  return (
    <form
      aria-label="Edit asset"
      data-testid="asset-form"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
    >
      <Stack gap="xs" maw={560}>
        {editingName ? (
          <Stack gap={4}>
            <TextInput label="Name" data-testid="asset-edit-name" ref={nameInput} value={d.name} maxLength={120} error={fieldErrors.name} onChange={(e) => setD({ ...d, name: e.currentTarget.value })} />
            <Group gap="xs">
              <Text size="xs" c="dimmed" style={{ flex: 1 }}>
                The asset’s name is what tasks, versions and GitHub’s Asset field show. Only change it if you are certain.
              </Text>
              <Button
                type="button"
                size="compact-sm"
                variant="subtle"
                data-testid="asset-name-keep"
                onClick={() => {
                  focusing.current = 'button'
                  setD({ ...d, name })
                  setAsking(null)
                  setEditingName(false)
                }}
              >
                Keep the old name
              </Button>
            </Group>
          </Stack>
        ) : (
          <Group gap="xs" align="center">
            <Text size="sm">Name:</Text>
            <Text size="sm" fw={600} data-testid="asset-edit-name-shown" style={{ overflowWrap: 'anywhere' }}>
              {d.name}
            </Text>
            <Button type="button" size="compact-sm" variant="subtle" ref={changeButton} data-testid="asset-name-change" onClick={() => { focusing.current = 'field'; setEditingName(true) }}>
              Change name…
            </Button>
          </Group>
        )}
        <Group gap="xs">
          <NativeSelect label="Type" data-testid="asset-edit-type" value={d.assetType} onChange={(e) => setD({ ...d, assetType: e.currentTarget.value })} data={ASSET_TYPES} />
          <NativeSelect label="Status" data-testid="asset-edit-status" value={d.status} onChange={(e) => setD({ ...d, status: e.currentTarget.value })} data={ASSET_STATUSES} />
        </Group>
        <CustomFieldsForm defs={defs} values={d.cf} onChange={(cf) => setD({ ...d, cf })} errors={fieldErrors} idPrefix="asset-cf" />
        {error ? (
          <Alert color="red" role="alert" data-testid="asset-error">
            {error}
          </Alert>
        ) : null}
        {asking !== null ? (
          <Alert color="yellow" role="group" aria-label="Rename this asset?" data-testid="asset-rename-confirm">
            {asking === 'loading' ? (
              <Text size="sm" role="status">
                Counting what uses it…
              </Text>
            ) : (
              <Stack gap={4}>
                {renameWarning(name, d.name, asking ?? { tasks: 0, linked: 0, versions: 0 }).map((line, i) => (
                  <Text key={i} size="sm" data-testid="asset-rename-line">
                    {line}
                  </Text>
                ))}
                <Group gap="xs">
                  <Button type="button" size="compact-sm" loading={pending} data-testid="asset-rename-yes" onClick={submit}>
                    Rename
                  </Button>
                  <Button type="button" size="compact-sm" variant="subtle" data-testid="asset-rename-no" onClick={() => { focusing.current = 'button'; setD({ ...d, name }); setAsking(null); setEditingName(false) }}>
                    Keep the old name
                  </Button>
                </Group>
              </Stack>
            )}
          </Alert>
        ) : null}
        {saved ? (
          <Alert color="green" role="status" data-testid="asset-saved">
            Saved.
          </Alert>
        ) : null}
        <Group>
          <Button type="submit" loading={pending} disabled={!d.name.trim()} data-testid="asset-save">
            Save asset
          </Button>
        </Group>
      </Stack>
    </form>
  )
}

/** Edit a version's description and custom fields. */
export function VersionForm({ id, description, customFields, defs }: { id: number; description: string; customFields: CustomValues; defs: FieldDef[] }) {
  const router = useRouter()
  const [d, setD] = useState({ description, cf: customFields })
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [pending, start] = useTransition()

  const submit = () =>
    start(async () => {
      setError(null)
      setSaved(false)
      setFieldErrors({})
      const r = await updateVersion(id, { description: d.description, customFields: customFieldsToSend(defs, customFields, d.cf) })
      if (r.ok) {
        setSaved(true)
        router.refresh()
      } else {
        setError(r.error)
        setFieldErrors(r.fieldErrors)
      }
    })

  return (
    <form
      aria-label="Edit version"
      data-testid="version-form"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <Stack gap="xs" maw={560}>
        <TextInput label="Description" description="Shown beside the version number in the asset's list of versions." data-testid="version-edit-description" value={d.description} maxLength={200} onChange={(e) => setD({ ...d, description: e.currentTarget.value })} />
        <CustomFieldsForm defs={defs} values={d.cf} onChange={(cf) => setD({ ...d, cf })} errors={fieldErrors} idPrefix="version-cf" />
        {error ? (
          <Alert color="red" role="alert" data-testid="version-error">
            {error}
          </Alert>
        ) : null}
        {saved ? (
          <Alert color="green" role="status" data-testid="version-saved">
            Saved.
          </Alert>
        ) : null}
        <Group>
          <Button type="submit" variant="default" loading={pending} data-testid="version-save">
            Save version
          </Button>
        </Group>
      </Stack>
    </form>
  )
}
