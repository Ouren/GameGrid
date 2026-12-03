'use client'

import { Button, Group, Stack, Text } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useState, useTransition } from 'react'

import { deleteAsset, deleteFacts, deleteVersion, removeFileFromAsset } from './entityActions'
import type { DeleteFacts } from './entityActions'
import { Tip } from './Tip'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The sentence that says, before anything is deleted, what goes and what stays. */
export function deleteSentence(kind: 'asset' | 'version', name: string, f: DeleteFacts): string {
  const goes: string[] = []
  if (kind === 'asset') goes.push(plural(f.versions, 'version'))
  if (f.reviews) goes.push(plural(f.reviews, 'review change'))
  if (f.publishes) goes.push(plural(f.publishes, 'publish record'))
  if (f.notes) goes.push(plural(f.notes, 'note'))
  const head = `Delete the ${kind} ${name}${goes.length ? ` with ${goes.join(', ')}` : ''} from GameGrid? This cannot be undone.`
  const stays = `${f.tasks ? `${plural(f.tasks, 'task')} ${f.tasks === 1 ? 'stays' : 'stay'}, no longer linked to it. ` : ''}This only removes GameGrid's own record. No file on your computer is deleted or changed, and the files stay in your library.`
  return `${head} ${stays}`
}

/** Delete an asset or a version: asks first, says what goes with it, then leaves the page that no longer exists. */
export function DeleteEntity({ kind, id, name, compact }: { kind: 'asset' | 'version'; id: number; name: string; compact?: boolean }) {
  const router = useRouter()
  const [facts, setFacts] = useState<DeleteFacts | null>(null)
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  const ask = () =>
    start(async () => {
      setError(null)
      const f = await deleteFacts(kind, id)
      if (!f) return setError(`Could not check what deleting this ${kind} removes.`)
      setFacts(f)
      setAsking(true)
    })
  const confirm = () =>
    start(async () => {
      const r = kind === 'asset' ? await deleteAsset(id) : await deleteVersion(id)
      if (!r.ok) return setError(r.error)
      router.push(r.assetId ? `/assets/${r.assetId}` : '/assets')
      router.refresh()
    })

  if (asking && facts) {
    return (
      <Stack gap="xs" role="alert" data-testid={`${kind}-delete-ask`} style={{ maxWidth: 560 }}>
        <Text size="sm">{deleteSentence(kind, name, facts)}</Text>
        <Group gap="xs">
          <Button color="red" size={compact ? 'compact-sm' : 'sm'} loading={pending} data-testid={`${kind}-delete-confirm`} onClick={confirm}>
            Yes, delete {kind}
          </Button>
          <Button variant="default" size={compact ? 'compact-sm' : 'sm'} onClick={() => setAsking(false)}>
            Keep
          </Button>
        </Group>
        {error ? (
          <Text size="sm" c="red" role="alert">
            {error}
          </Text>
        ) : null}
      </Stack>
    )
  }
  return (
    <>
      <Button variant={compact ? 'subtle' : 'default'} color="red" size={compact ? 'compact-sm' : 'sm'} loading={pending} data-testid={`${kind}-delete`} aria-label={`Delete ${kind} ${name}`} onClick={ask}>
        {compact ? 'Delete' : `Delete ${kind}…`}
      </Button>
      {error ? (
        <Text size="sm" c="red" role="alert">
          {error}
        </Text>
      ) : null}
    </>
  )
}

/** Takes one file out of an asset. The file itself is not deleted. */
export function RemoveAssetFile({ assetId, fileId, name }: { assetId: number; fileId: number; name: string }) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  return (
    <>
      <Tip label="Takes the file out of this asset; the file itself is not deleted.">
        <Button
          size="compact-sm"
          variant="subtle"
          color="red"
          loading={pending}
          data-testid="asset-file-remove"
          aria-label={`Remove ${name} from this asset`}
          onClick={() =>
            start(async () => {
              const r = await removeFileFromAsset(assetId, fileId)
              if (r.ok) router.refresh()
              else setError(r.error)
            })
          }
        >
          Remove
        </Button>
      </Tip>
      {error ? (
        <Text size="xs" c="red" role="alert">
          {error}
        </Text>
      ) : null}
    </>
  )
}
