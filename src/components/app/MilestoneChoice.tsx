'use client'

import { Text } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useState } from 'react'

import { FIELD_WORD, choiceError } from './milestoneView'
import type { MilestoneFieldKey } from './milestoneView'

/**
 * A milestone field where GameGrid and GitHub both changed: both values side by side and one choice, in the same style
 * as a task's conflict ("Keep mine" / "Use GitHub's"). Nothing is sent to GitHub: "Use GitHub's" takes its value here,
 * "Keep mine" keeps yours. GitHub's text is drawn as text only.
 */
export function MilestoneChoice({ milestoneId, field, mine, theirs }: { milestoneId: number; field: MilestoneFieldKey; mine: string | null; theirs: string | null }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const label = FIELD_WORD[field]

  const choose = async (choice: 'mine' | 'theirs') => {
    setBusy(true)
    setError(null)
    const res = await fetch(`/runtime/milestones/${milestoneId}/remote`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ field, choice }) }).catch(() => null)
    setBusy(false)
    if (res?.ok) return router.refresh()
    setError(choiceError(res?.status ?? 0))
  }

  return (
    <div className="gg-fconflict" role="group" aria-label={`${label}: your value and GitHub's differ`} data-testid={`milestone-conflict-${field}`}>
      <div className="gg-fboth">
        <div>
          <b>Yours</b>
          {mine ?? <i>empty</i>}
        </div>
        <div>
          <b>On GitHub</b>
          {theirs ?? <i>empty</i>}
        </div>
      </div>
      <div className="gg-fbtns">
        <button type="button" className="gg-minibtn gg-minibtn-primary" disabled={busy} data-testid="milestone-keep-mine" onClick={() => void choose('mine')}>
          Keep mine
        </button>
        <button type="button" className="gg-minibtn" disabled={busy} data-testid="milestone-use-theirs" onClick={() => void choose('theirs')}>
          Use GitHub&rsquo;s
        </button>
      </div>
      {error ? (
        <Text size="xs" c="red" role="alert" data-testid="milestone-choice-error">
          {error}
        </Text>
      ) : null}
    </div>
  )
}
