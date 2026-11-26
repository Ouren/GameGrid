'use client'

import { Button, Checkbox, Group, NativeSelect, SegmentedControl, Stack, Text, Textarea, TextInput, Title } from '@mantine/core'
import React, { useCallback, useEffect, useState, useTransition } from 'react'

import { deleteDefinition, listDefinitions, reorderDefinitions, saveDefinition } from './definitionActions'
import type { DefinitionRow } from './definitionActions'
import { Hint } from './PageHeader'
import { Tip } from './Tip'

const ENTITY_LABEL = { assets: 'Assets', versions: 'Versions', tasks: 'Tasks' } as const
const TYPE_LABEL: Record<string, string> = { text: 'Text', number: 'Number', boolean: 'Yes / no', select: 'Choice from a list', date: 'Date', url: 'Web link (http or https)' }

interface Draft {
  id: number | null
  key: string
  label: string
  type: string
  options: string
  required: boolean
}
const blank = (): Draft => ({ id: null, key: '', label: '', type: 'text', options: '', required: false })

/**
 * Custom fields (Settings): add, edit, reorder and delete field definitions, per kind of thing. The
 * rules (key format, type, a choice field needs options) are checked by the server; its messages show
 * under the matching input. Fields show up in the same order on the asset, version and task forms.
 */
export function FieldDefinitionsSettings() {
  const [entity, setEntity] = useState<keyof typeof ENTITY_LABEL>('assets')
  const [rows, setRows] = useState<DefinitionRow[] | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<number | null>(null)
  const [pending, start] = useTransition()

  const load = useCallback(async (e: string) => setRows(await listDefinitions(e)), [])
  useEffect(() => {
    let stop = false
    void listDefinitions(entity).then((r) => !stop && setRows(r))
    return () => {
      stop = true
    }
  }, [entity])

  const open = (d: Draft) => {
    setErrors({})
    setError(null)
    setNote(null)
    setDraft(d)
  }

  const save = () =>
    start(async () => {
      if (!draft) return
      setErrors({})
      setError(null)
      const r = await saveDefinition({ id: draft.id, entity, key: draft.key, label: draft.label, type: draft.type, options: draft.options.split('\n'), required: draft.required })
      if (r.ok) {
        setNote(`Saved "${draft.label.trim()}".`)
        setDraft(null)
        await load(entity)
      } else {
        setError(r.error)
        setErrors(r.fieldErrors)
      }
    })

  const move = (i: number, d: -1 | 1) =>
    start(async () => {
      if (!rows) return
      const j = i + d
      if (j < 0 || j >= rows.length) return
      const next = [...rows]
      ;[next[i], next[j]] = [next[j], next[i]]
      setRows(next)
      const r = await reorderDefinitions(entity, next.map((x) => x.id))
      setNote(r.ok ? `Moved "${rows[i].label}" ${d < 0 ? 'up' : 'down'}.` : (r.error ?? 'Could not reorder.'))
      if (!r.ok) await load(entity)
    })

  const remove = (id: number) =>
    start(async () => {
      const r = await deleteDefinition(id)
      setConfirming(null)
      setNote(r.ok ? 'Field deleted. Values already saved under it stay in the data.' : (r.error ?? 'Could not delete the field.'))
      await load(entity)
    })

  return (
    <section aria-labelledby="h-cf" data-testid="custom-fields-section">
      <Title order={2} size="h3" id="h-cf" mb={4}>
        Custom fields
      </Title>
      <Text size="sm" c="dimmed" mb="xs">
        Extra fields that show up on the forms for assets, versions and tasks.
      </Text>
      <SegmentedControl
        aria-label="Which kind of item the fields belong to"
        data-testid="fd-entity"
        value={entity}
        onChange={(v) => {
          setEntity(v as keyof typeof ENTITY_LABEL)
          setDraft(null)
          setNote(null)
          setRows(null)
        }}
        data={Object.entries(ENTITY_LABEL).map(([value, label]) => ({ value, label }))}
      />

      {rows === null ? <Text size="sm">Loading&hellip;</Text> : null}
      {rows && rows.length === 0 ? (
        <>
          <Text size="sm" mt="xs">No custom fields for {ENTITY_LABEL[entity].toLowerCase()} yet.</Text>
          <Hint>Use the button below to define one. It then appears on the forms for {ENTITY_LABEL[entity].toLowerCase()}.</Hint>
        </>
      ) : null}
      {rows && rows.length > 1 ? <Hint>Forms show the fields in the order listed here.</Hint> : null}
      <Stack gap={4} component="ul" aria-label="Custom fields, in the order they are shown" mt="xs" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {(rows ?? []).map((r, i) => (
          <li key={r.id} data-testid="fd-row" data-key={r.key}>
            <Group gap={6}>
              <Text span size="sm" fw={600}>
                {r.label}
              </Text>
              <Text span size="xs" c="dimmed">
                {r.key} · {TYPE_LABEL[r.type] ?? r.type}
                {r.required ? ' · required' : ''}
                {r.type === 'select' ? ` · ${r.options.length} choice${r.options.length === 1 ? '' : 's'}` : ''}
              </Text>
              <Button size="compact-sm" variant="default" data-testid="fd-edit" aria-label={`Edit field ${r.label}`} onClick={() => open({ id: r.id, key: r.key, label: r.label, type: r.type, options: r.options.join('\n'), required: r.required })}>
                Edit
              </Button>
              <Button size="compact-sm" variant="subtle" data-testid="fd-up" disabled={i === 0 || pending} aria-label={`Move ${r.label} up`} onClick={() => move(i, -1)}>
                Up
              </Button>
              <Button size="compact-sm" variant="subtle" data-testid="fd-down" disabled={i === rows!.length - 1 || pending} aria-label={`Move ${r.label} down`} onClick={() => move(i, 1)}>
                Down
              </Button>
              {confirming === r.id ? (
                <>
                  <Text span size="sm">
                    Delete this field?
                  </Text>
                  <Button size="compact-sm" color="red" loading={pending} data-testid="fd-delete-confirm" onClick={() => remove(r.id)}>
                    Yes, delete
                  </Button>
                  <Button size="compact-sm" variant="subtle" onClick={() => setConfirming(null)}>
                    Keep
                  </Button>
                </>
              ) : (
                <Tip label="Asks first. Values already saved under this field stay in the data.">
                  <Button size="compact-sm" variant="subtle" color="red" data-testid="fd-delete" aria-label={`Delete field ${r.label}`} onClick={() => setConfirming(r.id)}>
                    Delete
                  </Button>
                </Tip>
              )}
            </Group>
          </li>
        ))}
      </Stack>

      <Group mt="xs">
        <Button variant="default" data-testid="fd-add" onClick={() => open(blank())}>
          Add field
        </Button>
      </Group>

      {note ? (
        <Text size="sm" role="status" data-testid="fd-note">
          {note}
        </Text>
      ) : null}

      {draft ? (
        <div role="group" aria-label={draft.id === null ? 'New custom field' : 'Edit custom field'} data-testid="fd-editor">
          <Stack gap="xs" mt="sm" maw={560}>
            <TextInput
              label="Key"
              description="Lower case letters, digits and underscores, starting with a letter. It cannot be changed later."
              data-testid="fd-key"
              value={draft.key}
              disabled={draft.id !== null}
              maxLength={40}
              error={errors.key ? <span data-testid="fd-error-key" role="alert">{errors.key}</span> : undefined}
              onChange={(e) => setDraft({ ...draft, key: e.currentTarget.value })}
            />
            <TextInput label="Label" description="The name people see on the form." data-testid="fd-label" value={draft.label} maxLength={120} error={errors.label ? <span data-testid="fd-error-label" role="alert">{errors.label}</span> : undefined} onChange={(e) => setDraft({ ...draft, label: e.currentTarget.value })} />
            <NativeSelect label="Type" data-testid="fd-type" value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.currentTarget.value })} data={Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))} />
            {draft.type === 'select' ? (
              <Textarea
                label="Choices"
                description="One choice per line."
                data-testid="fd-options"
                value={draft.options}
                autosize
                minRows={3}
                error={errors.options ? <span data-testid="fd-error-options" role="alert">{errors.options}</span> : undefined}
                onChange={(e) => setDraft({ ...draft, options: e.currentTarget.value })}
              />
            ) : null}
            <Checkbox label="Required" description="A required field must have a value whenever custom fields are saved." data-testid="fd-required" checked={draft.required} onChange={(e) => setDraft({ ...draft, required: e.currentTarget.checked })} />
            {error ? (
              <Text size="sm" c="red" role="alert" data-testid="fd-error">
                {error}
              </Text>
            ) : null}
            <Group>
              <Button type="button" loading={pending} data-testid="fd-save" onClick={save}>
                Save field
              </Button>
              <Button type="button" variant="subtle" onClick={() => setDraft(null)} data-testid="fd-cancel">
                Cancel
              </Button>
            </Group>
          </Stack>
        </div>
      ) : null}
    </section>
  )
}
