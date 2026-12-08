'use client'

import { Button, Group, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, TextInput } from '@mantine/core'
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
      {tags.length === 0 && hidden.length === 0 ? (
        <Text size="sm">No tags yet.</Text>
      ) : (
        <Table aria-label="Tags on this file" withRowBorders>
          <TableThead>
            <TableTr>
              <TableTh>Tag</TableTh>
              <TableTh>Source</TableTh>
              <TableTh w={1}>
                <span className="gg-sr">Action</span>
              </TableTh>
            </TableTr>
          </TableThead>
          <TableTbody>
            {tags.length === 0 ? (
              <TableTr>
                <TableTd colSpan={3}>
                  <Text size="sm">No tags yet.</Text>
                </TableTd>
              </TableTr>
            ) : null}
            {tags.map((t) => (
              <TableTr key={t.name} data-testid="tag-row">
                <TableTd style={{ overflowWrap: 'anywhere' }}>{t.name}</TableTd>
                <TableTd>
                  <Text span size="xs" c="dimmed">
                    {t.source === 'derived' ? 'derived from the file' : 'added by you'}
                  </Text>
                </TableTd>
                <TableTd>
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
                </TableTd>
              </TableTr>
            ))}
            {hidden.length > 0 ? (
              <>
                <TableTr>
                  <TableTh colSpan={3} scope="colgroup">
                    Hidden by you ({hidden.length})
                  </TableTh>
                </TableTr>
                {hidden.map((h) => (
                  <TableTr key={h} data-testid="tag-hidden-row">
                    <TableTd colSpan={2} style={{ overflowWrap: 'anywhere' }}>
                      <Text span td="line-through">
                        {h}
                      </Text>
                    </TableTd>
                    <TableTd>
                      <Button size="compact-sm" variant="default" disabled={pending} aria-label={`Restore tag ${h}`} onClick={() => start(() => resetTag(fileId, h))}>
                        Restore
                      </Button>
                    </TableTd>
                  </TableTr>
                ))}
              </>
            ) : null}
          </TableTbody>
        </Table>
      )}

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
