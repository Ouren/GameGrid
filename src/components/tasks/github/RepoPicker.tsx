'use client'

import { Alert, Button, Checkbox, Group, Stack, Text } from '@mantine/core'
import React, { useEffect, useState } from 'react'

import { Hint } from '@/components/app/PageHeader'
import { ServiceTitle } from '@/components/app/TrackerMark'
import { DEFAULT_ACCOUNT_ID } from '@/github/broker'

import { REPO_MAX, sortRepos, type ConnectionRepo } from './githubTasksView'

export async function getTaskGithubJson<T>(url: string): Promise<{ ok: true; body: T } | { ok: false; error: string }> {
  try {
    const r = await fetch(url, { cache: 'no-store' })
    const body = (await r.json().catch(() => null)) as (T & { error?: unknown }) | null
    if (r.ok && body) return { ok: true, body }
    return { ok: false, error: typeof body?.error === 'string' ? body.error : 'GameGrid could not load this. Try again.' }
  } catch {
    return { ok: false, error: 'GameGrid could not load this. Try again.' }
  }
}

/**
 * The repos the GitHub App is installed on, to tick (at most 20).
 * onSave answers an error to show under the buttons, or nothing when it worked: the picker stays, so Save is the retry.
 */
export function RepoPicker({
  chosen,
  onSave,
  onCancel,
  saveLabel,
  removing,
}: {
  chosen: ConnectionRepo[]
  onSave: (repos: ConnectionRepo[]) => Promise<string | void>
  onCancel?: () => void
  saveLabel: string
  removing?: boolean
}) {
  const [repos, setRepos] = useState<ConnectionRepo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [picked, setPicked] = useState<ConnectionRepo[]>(chosen)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    void getTaskGithubJson<{ repos: ConnectionRepo[] }>(`/runtime/task-connections/repos?account=${encodeURIComponent(DEFAULT_ACCOUNT_ID)}`).then((r) => {
      if (!live) return
      if (r.ok) setRepos(r.body.repos)
      else setError(r.error)
    })
    return () => {
      live = false
    }
  }, [attempt])

  const has = (r: ConnectionRepo) => picked.some((p) => p.repoId === r.repoId)
  const dropped = chosen.filter((c) => !picked.some((p) => p.repoId === c.repoId))
  return (
    <fieldset data-testid="tgh-repo-picker" style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 4, padding: '4px 8px', margin: 0 }}>
      <legend style={{ fontSize: 14, fontWeight: 500 }}>
        <ServiceTitle>Repos for this project</ServiceTitle>
      </legend>
      {error ? (
        <Group gap="xs" align="center">
          <Text size="sm" c="red" role="alert" data-testid="tgh-repos-error">
            {error}
          </Text>
          <Button type="button" size="compact-sm" variant="default" data-testid="tgh-repos-retry" onClick={() => (setError(null), setAttempt(attempt + 1))}>
            Try again
          </Button>
        </Group>
      ) : repos === null ? (
        <Text size="sm" role="status">
          Asking GitHub for the repos the App is installed on…
        </Text>
      ) : repos.length ? (
        <Stack gap={4} style={{ maxHeight: 220, overflowY: 'auto' }}>
          {sortRepos(repos, chosen).map((r) => (
            <Checkbox
              key={r.repoId}
              label={r.fullName}
              data-testid="tgh-repo"
              checked={has(r)}
              disabled={!has(r) && picked.length >= REPO_MAX}
              onChange={(e) => setPicked(e.currentTarget.checked ? [...picked, r] : picked.filter((p) => p.repoId !== r.repoId))}
            />
          ))}
        </Stack>
      ) : (
        <>
          <Text size="sm">The GitHub App is not installed on any repo you can see.</Text>
          <Hint>
            Install it on the repos your project uses: see <code>docs/integrations/github-app-setup.md</code>, step 2.
          </Hint>
        </>
      )}
      <Hint>None is chosen by default. At most {REPO_MAX} repos per project.</Hint>
      {removing && dropped.length ? (
        <Alert color="orange" role="status" mt={4} data-testid="tgh-repo-drop-warning">
          Tasks linked to issues in {dropped.map((d) => d.fullName).join(', ')} are unlinked and stay as local tasks.
        </Alert>
      ) : null}
      <Group gap="xs" mt={4}>
        <Button
          type="button"
          size="compact-md"
          loading={busy}
          disabled={!repos}
          data-testid="tgh-repos-save"
          onClick={async () => {
            setBusy(true)
            setSaveError(null)
            const failed = await onSave(picked)
            setBusy(false)
            if (failed) setSaveError(failed)
          }}
        >
          {saveLabel}
        </Button>
        {onCancel ? (
          <Button type="button" size="compact-md" variant="subtle" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </Group>
      {saveError ? (
        <Alert color="red" role="alert" mt={4} data-testid="tgh-repos-save-error">
          {saveError} The choice is kept: {saveLabel} again to retry.
        </Alert>
      ) : null}
    </fieldset>
  )
}
