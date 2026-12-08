'use client'

import { useRouter } from 'next/navigation'
import React, { useState } from 'react'

import { ConfirmAction } from './ConfirmAction'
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
  if (f.tags) goes.push(plural(f.tags, 'tag'))
  const head = `Delete the ${kind} ${name}${goes.length ? ` with ${goes.join(', ')}` : ''} from GameGrid? This cannot be undone.`
  const stays = `${f.tasks ? `${plural(f.tasks, 'task')} ${f.tasks === 1 ? 'stays' : 'stay'}, no longer linked to it. ` : ''}This only removes GameGrid's own record. No file on your computer is deleted or changed, and the files stay in your library.`
  return `${head} ${stays}`
}

/** Delete an asset or a version: asks first, says what goes with it, then leaves the page that no longer exists. */
export function DeleteEntity({ kind, id, name, compact }: { kind: 'asset' | 'version'; id: number; name: string; compact?: boolean }) {
  const router = useRouter()
  const [facts, setFacts] = useState<DeleteFacts | null>(null)
  const [error, setError] = useState<string | null>(null)

  const ask = async (): Promise<boolean> => {
    setError(null)
    const f = await deleteFacts(kind, id)
    if (!f) {
      setError(`Could not check what deleting this ${kind} removes.`)
      return false
    }
    setFacts(f)
    return true
  }

  const confirm = async (): Promise<boolean> => {
    const r = kind === 'asset' ? await deleteAsset(id, facts ?? undefined) : await deleteVersion(id, facts ?? undefined)
    if (!r.ok) {
      setError(r.error)
      // Show what is there now, so the next "Yes" is for the counts the user can see.
      const fresh = await deleteFacts(kind, id)
      if (fresh) setFacts(fresh)
      return false
    }
    router.push(r.assetId ? `/assets/${r.assetId}` : '/assets')
    router.refresh()
    return true
  }

  return (
    <ConfirmAction
      label={compact ? 'Delete' : `Delete ${kind}…`}
      ariaLabel={`Delete ${kind} ${name}`}
      prompt={facts ? deleteSentence(kind, name, facts) : null}
      confirmLabel={`Yes, delete ${kind}`}
      cancelLabel="Keep"
      layout="stack"
      role="alert"
      initialFocus="panel"
      size={compact ? 'compact-sm' : 'sm'}
      triggerVariant={compact ? 'subtle' : 'default'}
      error={error}
      onRequestOpen={ask}
      onConfirm={confirm}
      triggerTestId={`${kind}-delete`}
      panelTestId={`${kind}-delete-ask`}
      confirmTestId={`${kind}-delete-confirm`}
      cancelTestId={`${kind}-delete-keep`}
    />
  )
}

/** Takes one file out of an asset. Asks first; the file itself is not deleted. */
export function RemoveAssetFile({ assetId, fileId, name }: { assetId: number; fileId: number; name: string }) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)

  return (
    <ConfirmAction
      label="Remove"
      ariaLabel={`Remove ${name} from this asset`}
      prompt={`Take ${name} out of this asset? The file stays in your library, and no file on your computer is changed.`}
      confirmLabel="Yes, take it out"
      cancelLabel="Keep"
      layout="stack"
      role="alert"
      initialFocus="panel"
      size="compact-sm"
      triggerVariant="subtle"
      error={error}
      wrapTrigger={(button) => <Tip label="Takes the file out of this asset; the file itself is not deleted.">{button}</Tip>}
      onConfirm={async () => {
        setError(null)
        const r = await removeFileFromAsset(assetId, fileId)
        if (!r.ok) {
          setError(r.error)
          return false
        }
        router.refresh()
        return true
      }}
      triggerTestId="asset-file-remove"
      panelTestId="asset-file-ask"
      confirmTestId="asset-file-confirm"
      cancelTestId="asset-file-keep"
    />
  )
}
