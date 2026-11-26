'use client'

import { Button, Group, Stack, Text, TextInput } from '@mantine/core'
import React, { useState, useTransition } from 'react'

import { addTag, hideTag, resetTag } from './tagActions'
import { Tip } from './Tip'

export interface EditableTag {
  name: string
  source: 'derived' | 'manual'
  overridden: boolean
}

/** Add, hide and restore tags on one file. Overrides are stored apart, so re-analysis never undoes them. */
export function TagEditor({ fileId, tags, hidden }: { fileId: number; tags: EditableTag[]; hidden: string[] }) {
  const [name, setName] = useState('')
  const [pending, start] = useTransition()

  return (
    <Stack gap="sm">
      <Stack gap={4} role="list" aria-label="Effective tags">
        {tags.length === 0 ? <Text size="sm">No tags yet.</Text> : null}
        {tags.map((t) => (
          <Group key={t.name} gap="xs" role="listitem" data-testid="tag-row">
            <Text span>{t.name}</Text>
            <Text span size="xs" c="dimmed">
              {t.source === 'derived' ? 'derived from the file' : 'added by you'}
            </Text>
            {t.source === 'manual' ? (
              <Tip label="Remove the tag you added">
                <Button size="compact-sm" variant="default" disabled={pending} aria-label={`Remove tag ${t.name}`} onClick={() => start(() => resetTag(fileId, t.name))}>
                  Remove
                </Button>
              </Tip>
            ) : (
              <Tip label="Hide this tag on this file. You can restore it.">
                <Button size="compact-sm" variant="default" disabled={pending} aria-label={`Hide tag ${t.name}`} onClick={() => start(() => hideTag(fileId, t.name))}>
                  Hide
                </Button>
              </Tip>
            )}
          </Group>
        ))}
      </Stack>

      {hidden.length > 0 ? (
        <Stack gap={4} role="list" aria-label="Tags hidden by you">
          <Text size="sm" fw={600}>
            Hidden by you
          </Text>
          {hidden.map((h) => (
            <Group key={h} gap="xs" role="listitem">
              <Text span td="line-through">
                {h}
              </Text>
              <Button size="compact-sm" variant="default" disabled={pending} aria-label={`Restore tag ${h}`} onClick={() => start(() => resetTag(fileId, h))}>
                Restore
              </Button>
            </Group>
          ))}
        </Stack>
      ) : null}

      <form
        aria-label="Add a tag"
        onSubmit={(e) => {
          e.preventDefault()
          const n = name.trim()
          if (!n) return
          setName('')
          start(() => addTag(fileId, n))
        }}
      >
        <Group align="flex-end" gap="xs">
          <TextInput label="New tag" aria-label="New tag name" data-testid="tag-add-input" value={name} onChange={(e) => setName(e.currentTarget.value)} />
          <Button type="submit" disabled={pending || !name.trim()} data-testid="tag-add-submit">
            Add tag
          </Button>
        </Group>
      </form>
    </Stack>
  )
}
