'use client'

import { Alert, Badge, Button, Group, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import React, { useCallback, useEffect, useState } from 'react'

import { Hint } from './PageHeader'
import { useModalPause } from './runtimeActivity'
import { LINKS_CHANGED, SOURCES_CHANGED, repoCardId } from './sourceLinks'
import { Tip } from './Tip'
import { ServiceTitle, TrackerMark } from './TrackerMark'
import { useRuntimeEvents } from './useRuntimeEvents'

/** How often the list is reloaded while a scan can still add to it. */
const SCANNING_POLL_MS = 2000

interface SourceScan {
  state: string
  phase?: string
  git?: { lastScanAt?: string }
}

/** A source that may still turn up a repository: scanning, or not yet checked for git. */
const stillLooking = (s: SourceScan) =>
  s.state === 'starting' || (s.state === 'watching' && (s.phase === 'scanning' || !s.git?.lastScanAt))

interface Repo {
  id: number | string
  sourceId: string
  rootRelPath?: string | null
  defaultBranch?: string | null
  githubRepo?: string | null
  originSuggestion?: string | null
  lastScanAt?: string | null
  branches?: unknown[] | null
  tags?: unknown[] | null
  truncated?: boolean | null
  scanFailure?: { reason?: string; link?: string } | null
}

const FAILURE_TEXT: Record<string, string> = {
  time: 'reading took too long',
  memory: 'reading needed too much memory',
  crashed: 'the reader stopped',
  corrupt: 'the repository data is damaged or too large',
}
/** Why a worktree's `.git` file was not followed out of the added folder. */
const LINK_TEXT: Record<string, string> = {
  'not-local': 'it leads to a network or device path, or to another drive',
  missing: 'what it points to is not there',
  shape: 'it does not lead straight to a git worktree folder',
  'back-pointer': 'that worktree does not point back to this folder',
  commondir: 'that worktree does not belong to its repository',
}

function failureText(repo: Repo): string {
  const f = repo.scanFailure
  if (f?.reason === 'link-refused') return `Git link not followed: ${LINK_TEXT[f.link ?? ''] ?? 'it could not be checked'}`
  return `${repo.lastScanAt ? 'History not updated' : 'History not read'}: ${FAILURE_TEXT[f?.reason ?? ''] ?? 'it could not be read'}`
}

interface Commit {
  id: number | string
  oid: string
  message?: string | null
  authorName?: string | null
  authoredAt?: string | null
  source: 'local' | 'github'
}

/** Mirrors MAX_REFS in src/git (server code, not imported here). A list this long was cut off. */
const MAX_REFS = 2000

const OWNER_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

async function setLink(id: Repo['id'], githubRepo: string | null): Promise<string | null> {
  try {
    const res = await fetch(`/git/repos/${encodeURIComponent(String(id))}/github`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ githubRepo }),
    })
    if (res.ok) return null
    const b = (await res.json().catch(() => ({}))) as { error?: string }
    return b.error === 'not owner/name' ? 'Use the form owner/name.' : b.error === 'no such repo' ? 'That repository is no longer indexed.' : 'Could not save the link.'
  } catch {
    return 'Could not save the link.'
  }
}

function Commits({ repoId }: { repoId: Repo['id'] }) {
  const [rows, setRows] = useState<Commit[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let stop = false
    void fetch(`/api/git-commits?where[repo][equals]=${encodeURIComponent(String(repoId))}&sort=-authoredAt&limit=20&depth=0`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('bad'))))
      .then((b: { docs: Commit[] }) => !stop && setRows(b.docs))
      .catch(() => !stop && setFailed(true))
    return () => {
      stop = true
    }
  }, [repoId])
  if (failed) return <Text size="sm">Could not load commits.</Text>
  if (!rows) return <Text size="sm">Loading commits&hellip;</Text>
  if (rows.length === 0) return <Text size="sm">No commits found.</Text>
  return (
    <ul style={{ margin: 0, paddingLeft: 18 }} aria-label="Recent commits" data-testid="git-commits">
      {rows.map((c) => (
        <li key={c.id}>
          <Text span size="sm">
            {(c.message ?? '').split('\n')[0] || '(no message)'}
          </Text>{' '}
          <Text span size="xs" c="dimmed">
            {c.oid.slice(0, 7)} &middot; {c.authorName ?? 'unknown'} &middot; {c.authoredAt ? new Date(c.authoredAt).toLocaleDateString() : ''} &middot; {c.source}
          </Text>
        </li>
      ))}
    </ul>
  )
}

function RepoCard({ repo, scanning, onChanged }: { repo: Repo; scanning: boolean; onChanged: () => void }) {
  const [confirming, setConfirming] = useState<null | { kind: 'link'; value: string } | { kind: 'unlink' }>(null)
  const [manual, setManual] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [showCommits, setShowCommits] = useState(false)
  const place = repo.rootRelPath ? repo.rootRelPath : '(source root)'
  useModalPause(confirming !== null)

  async function apply() {
    if (!confirming) return
    const err = await setLink(repo.id, confirming.kind === 'link' ? confirming.value : null)
    setError(err)
    if (!err) {
      // The "linked" badge in the Sources table above follows at once.
      window.dispatchEvent(new Event(LINKS_CHANGED))
      setConfirming(null)
      setManual('')
      onChanged()
    }
  }

  return (
    <Stack gap="xs" data-testid="git-repo" id={repoCardId(repo.id)} tabIndex={-1} p="sm" style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 4, scrollMarginTop: 72 }}>
      <Group gap="xs">
        <Text fw={600}>{place}</Text>
        {repo.scanFailure ? (
          <Badge variant="light" color="red" data-testid="git-read-failed">
            {failureText(repo)}
          </Badge>
        ) : null}
        {!repo.lastScanAt && !repo.scanFailure ? (
          <Badge variant="light" color={scanning ? 'blue' : 'orange'} data-testid="git-history-state">
            {scanning ? 'Reading history…' : 'History not read yet'}
          </Badge>
        ) : null}
        {repo.defaultBranch ? <Badge variant="light">{repo.defaultBranch}</Badge> : null}
        {(repo.branches?.length ?? 0) >= MAX_REFS || (repo.tags?.length ?? 0) >= MAX_REFS ? (
          <Badge variant="light" color="orange" data-testid="git-too-many-refs">
            Too many refs, showing {MAX_REFS} of a kind at most
          </Badge>
        ) : null}
        {repo.lastScanAt && repo.truncated ? (
          <Badge variant="outline" color="gray" data-testid="git-history-partial">
            Partial history
          </Badge>
        ) : null}
        {repo.githubRepo ? (
          <Badge variant="light" color="green" leftSection={<TrackerMark size={12} />} aria-label={`Linked to GitHub repository ${repo.githubRepo}`}>
            GitHub: {repo.githubRepo}
          </Badge>
        ) : (
          <Badge variant="outline" color="gray">
            Not linked to GitHub
          </Badge>
        )}
      </Group>

      {confirming ? (
        <Alert role="alertdialog" aria-label="Confirm GitHub link" title={<ServiceTitle>{confirming.kind === 'link' ? `Link this folder to ${confirming.value}?` : `Remove the link to ${repo.githubRepo}?`}</ServiceTitle>} data-testid="git-confirm">
          <Text size="sm" mb="xs">
            {confirming.kind === 'link' ? 'GameGrid will then check that repository on GitHub for new commits. You can unlink it at any time.' : 'GameGrid will stop checking GitHub for this folder. Local commits stay.'}
          </Text>
          <Group>
            <Button size="compact-sm" onClick={() => void apply()} data-testid="git-confirm-yes">
              {confirming.kind === 'link' ? 'Link' : 'Unlink'}
            </Button>
            <Button size="compact-sm" variant="default" onClick={() => setConfirming(null)}>
              Cancel
            </Button>
          </Group>
        </Alert>
      ) : (
        <Group gap="xs" align="flex-end">
          {!repo.githubRepo && repo.originSuggestion ? (
            <Button size="compact-sm" variant="default" onClick={() => setConfirming({ kind: 'link', value: repo.originSuggestion! })} data-testid="git-suggest">
              Link to {repo.originSuggestion} (suggested from the git remote)
            </Button>
          ) : null}
          {repo.githubRepo ? (
            <Button size="compact-sm" variant="default" onClick={() => setConfirming({ kind: 'unlink' })} data-testid="git-unlink">
              Unlink
            </Button>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (!OWNER_NAME.test(manual.trim())) setError('Use the form owner/name.')
                else {
                  setError(null)
                  setConfirming({ kind: 'link', value: manual.trim() })
                }
              }}
            >
              <Group gap="xs" align="flex-end">
                <TextInput size="xs" label="Or type owner/name" value={manual} onChange={(e) => setManual(e.currentTarget.value)} data-testid="git-manual" />
                <Tip label="Shows a confirmation before anything is linked">
                  <Button size="compact-sm" type="submit" variant="default">
                    Review
                  </Button>
                </Tip>
              </Group>
            </form>
          )}
          <Button size="compact-sm" variant="subtle" onClick={() => setShowCommits((v) => !v)} aria-expanded={showCommits}>
            {showCommits ? 'Hide commits' : 'Show commits'}
          </Button>
          {repo.githubRepo ? (
            <Link prefetch={false} className="gg-link" href="/tasks" style={{ fontSize: 13 }}>
              Sync issues
            </Link>
          ) : null}
        </Group>
      )}
      {error ? (
        <Text size="sm" c="red" role="alert">
          {error}
        </Text>
      ) : null}
      {showCommits ? <Commits repoId={repo.id} /> : null}
    </Stack>
  )
}

/** Git repositories found inside the folder sources, with the confirm step for linking one to GitHub. */
export function GitRepos() {
  const [repos, setRepos] = useState<Repo[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [scanning, setScanning] = useState(false)

  const load = useCallback(async () => {
    try {
      // Status first: if it says the check is done, the list read after it is complete.
      const status = await fetch('/runtime/status', { cache: 'no-store' })
        .then((r) => (r.ok ? (r.json() as Promise<{ sources: SourceScan[] }>) : null))
        .catch(() => null)
      const res = await fetch('/api/git-repos?limit=100&depth=0&sort=rootRelPath', { cache: 'no-store' })
      if (!res.ok) throw new Error('bad')
      setRepos(((await res.json()) as { docs: Repo[] }).docs)
      setScanning(Boolean(status?.sources.some(stillLooking)))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])
  const eventTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const t = setTimeout(() => void load(), 0)
    const onSourcesChanged = () => void load()
    window.addEventListener(SOURCES_CHANGED, onSourcesChanged)
    return () => {
      clearTimeout(t)
      if (eventTimer.current) clearTimeout(eventTimer.current)
      window.removeEventListener(SOURCES_CHANGED, onSourcesChanged)
    }
  }, [load])
  useEffect(() => {
    if (!scanning) return
    const t = setInterval(() => void load(), SCANNING_POLL_MS)
    return () => clearInterval(t)
  }, [scanning, load])
  // A source that was just added or rescanned starts a new round; coalesce sourceStatus bursts, reload immediately on reconnect.
  useRuntimeEvents((e) => {
    if (e.name === 'reconnected') {
      if (eventTimer.current) {
        clearTimeout(eventTimer.current)
        eventTimer.current = null
      }
      void load()
      return
    }
    if (e.name !== 'sourceStatus') return
    if (eventTimer.current) clearTimeout(eventTimer.current)
    eventTimer.current = setTimeout(() => {
      eventTimer.current = null
      void load()
    }, 300)
  })

  if (failed) return <Text size="sm">Git repositories are not available.</Text>
  if (!repos) return <Text size="sm">Loading repositories&hellip;</Text>
  if (repos.length === 0 && scanning)
    return (
      <div role="status" data-testid="git-scanning">
        <Text size="sm">Still scanning&hellip;</Text>
        <Hint>Repositories are listed here as GameGrid finds them. A large folder can take several minutes.</Hint>
      </div>
    )
  if (repos.length === 0)
    return (
      <>
        <Text size="sm">No git repositories found in your folders.</Text>
        <Hint>Add a folder that contains a git repository. It is listed here after GameGrid has scanned the folder.</Hint>
      </>
    )
  return (
    <Stack gap="sm" data-testid="git-repos">
      {repos.map((r) => (
        <RepoCard key={r.id} repo={r} scanning={scanning} onChanged={() => void load()} />
      ))}
    </Stack>
  )
}
