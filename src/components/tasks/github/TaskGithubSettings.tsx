'use client'

/**
 * A project's GitHub issues (T2 S3; contract §4 and §7): connect, pick repos, sync now, match GitHub
 * users to profiles, import issues and disconnect. Shown in Settings → Connections → GitHub, under the account, for the chosen project.
 * Sign-in itself is the GitHub section of Settings (the Czar's), which this only points to.
 */
import { Alert, Button, Checkbox, Group, NativeSelect, Stack, Text, TextInput, Title } from '@mantine/core'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { Hint } from '@/components/app/PageHeader'
import { apiSend } from '@/components/app/taskApi'
import { connectState, sourcesLine } from '@/components/app/githubView'
import { ServiceTitle } from '@/components/app/TrackerMark'
import { refreshGithubStatus, useGithubStatus } from '@/components/app/useGithubStatus'
import { DEFAULT_ACCOUNT_ID } from '@/github/broker'

import { escapeCancels, useReturnFocus } from './useReturnFocus'
import { WriteSetup } from './WriteSetup'
import { REPO_MAX, connectionStateText, editsText, fieldsErrorText, halfRowsText, importOffer, missingIssueFieldsText, repoSyncText, sortRepos, splitLoginRows, type ConnectionRepo, type ImportFilterView, type ImportPreview, type TaskConnection } from './githubTasksView'

type Msg = { text: string; bad: boolean } | null

async function getJson<T>(url: string): Promise<{ ok: true; body: T } | { ok: false; error: string }> {
  try {
    const r = await fetch(url, { cache: 'no-store' })
    const body = (await r.json().catch(() => null)) as (T & { error?: unknown }) | null
    if (r.ok && body) return { ok: true, body }
    return { ok: false, error: typeof body?.error === 'string' ? body.error : 'GameGrid could not load this. Try again.' }
  } catch {
    return { ok: false, error: 'GameGrid could not load this. Try again.' }
  }
}

function Message({ msg, testId }: { msg: Msg; testId: string }) {
  if (!msg) return null
  return (
    <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid={`${testId}-${msg.bad ? 'error' : 'ok'}`}>
      {msg.text}
    </Alert>
  )
}

/** The repos the GitHub App is installed on, to tick (at most 20). */
/** onSave answers an error to show under the buttons, or nothing when it worked: the picker stays, so Save is the retry. */
function RepoPicker({ chosen, onSave, onCancel, saveLabel, removing }: { chosen: ConnectionRepo[]; onSave: (repos: ConnectionRepo[]) => Promise<string | void>; onCancel?: () => void; saveLabel: string; removing?: boolean }) {
  const [repos, setRepos] = useState<ConnectionRepo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [picked, setPicked] = useState<ConnectionRepo[]>(chosen)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    void getJson<{ repos: ConnectionRepo[] }>(`/runtime/task-connections/repos?account=${encodeURIComponent(DEFAULT_ACCOUNT_ID)}`).then((r) => {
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
      <legend style={{ fontSize: 14, fontWeight: 500 }}><ServiceTitle>Repos for this project</ServiceTitle></legend>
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

/** GitHub logins matched to profiles, so issue assignees come across (contract §4.1). */
function LoginMatches({ conn, onSaved }: { conn: TaskConnection; onSaved: (c: TaskConnection) => void }) {
  const [rows, setRows] = useState<{ login: string; profile: string }[]>(() => conn.loginMap.map((e) => ({ login: e.login, profile: String(e.profile) })))
  const [profiles, setProfiles] = useState<{ id: number; name: string }[]>([])
  const [profilesError, setProfilesError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [msg, setMsg] = useState<Msg>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    void getJson<{ docs: { id: number; name: string }[] }>('/api/profiles?limit=200&depth=0&sort=name&where[deletedAt][exists]=false').then((r) => {
      if (!live) return
      if (r.ok) setProfiles(r.body.docs)
      else setProfilesError(r.error)
    })
    return () => {
      live = false
    }
  }, [attempt])
  const save = async () => {
    // A row with only one half filled in is not saved: say so, and keep it on screen to finish.
    const { loginMap, half } = splitLoginRows(rows)
    setBusy(true)
    const r = await apiSend<{ connection: TaskConnection }>(`/runtime/task-connections/${conn.id}`, 'PATCH', { loginMap }, 'Could not save the matches.')
    setBusy(false)
    if (!r.ok) return setMsg({ text: r.error, bad: true })
    onSaved(r.doc.connection)
    if (half.length) {
      setRows(rows.filter((row) => row.login.trim() || row.profile))
      return setMsg({ text: halfRowsText(loginMap.length, half), bad: true })
    }
    setMsg({ text: 'Saved. Assignees follow on the next sync.', bad: false })
  }
  return (
    <fieldset data-testid="tgh-logins" style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 4, padding: '4px 8px', margin: 0 }}>
      <legend style={{ fontSize: 14, fontWeight: 500 }}><ServiceTitle>GitHub users and profiles</ServiceTitle></legend>
      <Hint>An issue’s assignees become the task’s assignees only for the GitHub users matched here. Others are left out.</Hint>
      {profilesError ? (
        <Group gap="xs" align="center">
          <Text size="sm" c="red" role="alert" data-testid="tgh-profiles-error">
            The profiles could not be loaded, so none can be chosen. {profilesError}
          </Text>
          <Button type="button" size="compact-sm" variant="default" onClick={() => (setProfilesError(null), setAttempt(attempt + 1))}>
            Try again
          </Button>
        </Group>
      ) : null}
      <Stack gap={4}>
        {rows.map((row, i) => (
          <Group key={i} gap="xs" align="flex-end">
            <TextInput size="xs" label="GitHub user" data-testid="tgh-login" value={row.login} maxLength={39} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, login: e.currentTarget.value } : r)))} />
            <NativeSelect
              size="xs"
              label="Profile"
              data-testid="tgh-login-profile"
              value={row.profile}
              onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, profile: e.currentTarget.value } : r)))}
              data={[{ value: '', label: '(choose)' }, ...profiles.map((p) => ({ value: String(p.id), label: p.name }))]}
            />
            <Button type="button" size="compact-sm" variant="subtle" aria-label={`Remove the match for ${row.login || 'this row'}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              Remove
            </Button>
          </Group>
        ))}
      </Stack>
      <Group gap="xs" mt={4}>
        <Button type="button" size="compact-md" variant="default" data-testid="tgh-login-add" onClick={() => setRows([...rows, { login: '', profile: '' }])}>
          Add a match
        </Button>
        <Button type="button" size="compact-md" loading={busy} data-testid="tgh-logins-save" onClick={() => void save()}>
          Save matches
        </Button>
      </Group>
      <Message msg={msg} testId="tgh-logins" />
    </fieldset>
  )
}

/** What a sync's answer says, in one line. */
function syncedText(res: SyncAnswer, conn: TaskConnection): Msg {
  if (!res) return { text: 'A sync is already running. It finishes by itself.', bad: false }
  if (res.state === 'idle') return { text: `Synced: ${res.items} issue${res.items === 1 ? '' : 's'} read, ${res.tasksChanged} task${res.tasksChanged === 1 ? '' : 's'} updated.`, bad: Boolean(res.error) }
  if (res.state === 'waiting') return { text: 'GitHub asked GameGrid to wait. Sync starts again by itself.', bad: false }
  return { text: connectionStateText(conn).text, bad: true }
}
type SyncAnswer = { state: string; items: number; tasksChanged: number; error?: string } | null
/** A connect's or a save's answer when it added repos: the read it ran at once. */
type AddedAnswer = { connection: TaskConnection; added?: string[]; sync?: SyncAnswer | { state: 'error'; error: string } }

/** What the read after a connect or a save said, after `saved`; null when it added no repo. */
function readAfterSave(saved: string, doc: AddedAnswer): Msg {
  if (!doc.added?.length) return null
  const read = doc.sync && 'items' in doc.sync ? syncedText(doc.sync, doc.connection) : doc.sync === undefined ? null : { text: 'The new repos couldn’t be read. Each repo’s line says why; Sync now tries again.', bad: true }
  return read ? { text: `${saved} ${read.text}`, bad: read.bad } : { text: saved, bad: false }
}

/**
 * Bring issues in as tasks: a count and a preview first, always (contract §4.5). `request` is the import
 * offer's click: it chooses the repo, open and closed issues (what the offer counted) and shows the preview.
 */
function ImportIssues({ conn, request, onImported, onRequestDone }: { conn: TaskConnection; request: { repo: string; seq: number } | null; onImported: () => void; onRequestDone: () => void }) {
  const [repo, setRepo] = useState('')
  const [state, setState] = useState<'open' | 'closed' | 'all'>('open')
  const [labels, setLabels] = useState('')
  const [milestone, setMilestone] = useState('')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [msg, setMsg] = useState<Msg>(null)
  const [busy, setBusy] = useState(false)
  const filter = (): ImportFilterView => ({
    ...(repo ? { repo } : {}),
    state,
    ...(labels.trim() ? { labels: labels.split(',').map((l) => l.trim()).filter(Boolean).slice(0, 10) } : {}),
    ...(milestone.trim() ? { milestone: milestone.trim() } : {}),
  })
  const run = async (dryRun: boolean, chosen: ImportFilterView = filter()) => {
    setBusy(true)
    setMsg(null)
    const r = await apiSend<ImportPreview>(`/runtime/task-connections/${conn.id}/import`, 'POST', { filter: chosen, dryRun }, 'Could not import.')
    setBusy(false)
    if (!r.ok) return setMsg({ text: r.error, bad: true })
    if (dryRun) return setPreview(r.doc)
    setPreview(null)
    const failed = r.doc.failed ? ` ${r.doc.failed} could not be imported${r.doc.failures?.length ? ` (#${r.doc.failures.map((f) => f.number).join(', #')})` : ''}.` : ''
    setMsg({ text: `Imported ${r.doc.created ?? 0} issues as tasks.${failed}`, bad: Boolean(r.doc.failed) })
    onImported()
  }
  const changed = () => setPreview(null)
  const previewButton = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLFieldSetElement>(null)
  // The offer's click moves the focus to Preview once its preview has loaded (a loading button can't take it).
  const focusPreview = useRef(false)
  useEffect(() => {
    if (!busy && focusPreview.current) {
      focusPreview.current = false
      previewButton.current?.focus()
    }
  }, [busy])
  // The offer's click: its filter, then the preview, with the focus on the import.
  const seq = request?.seq
  useEffect(() => {
    if (!request) return
    const chosen: ImportFilterView = { ...(request.repo ? { repo: request.repo } : {}), state: 'all' }
    const t = setTimeout(() => {
      setRepo(request.repo)
      setState('all')
      setLabels('')
      setMilestone('')
      box.current?.scrollIntoView({ block: 'nearest' })
      focusPreview.current = true
      void run(true, chosen)
      // Done with: mounting the import again never runs it again.
      onRequestDone()
    }, 0)
    return () => clearTimeout(t)
    // Only a new click runs it, never a re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq])
  return (
    <fieldset ref={box} data-testid="tgh-import" style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 4, padding: '4px 8px', margin: 0 }}>
      <legend style={{ fontSize: 14, fontWeight: 500 }}><ServiceTitle>Import issues as tasks</ServiceTitle></legend>
      <Hint>From what the last sync brought in. Issues already linked to a task are left out; pull requests are never imported.</Hint>
      <Group gap="xs" align="flex-end">
        <NativeSelect size="xs" label="Repo" data-testid="tgh-import-repo" value={repo} onChange={(e) => (setRepo(e.currentTarget.value), changed())} data={[{ value: '', label: 'All connected repos' }, ...conn.repos.map((r) => ({ value: r.fullName, label: r.fullName }))]} />
        <NativeSelect
          size="xs"
          label="State"
          data-testid="tgh-import-state"
          value={state}
          onChange={(e) => (setState(e.currentTarget.value as typeof state), changed())}
          data={[
            { value: 'open', label: 'Open' },
            { value: 'closed', label: 'Closed' },
            { value: 'all', label: 'Open and closed' },
          ]}
        />
        <TextInput size="xs" label="Labels (all of, comma-separated)" data-testid="tgh-import-labels" value={labels} maxLength={300} onChange={(e) => (setLabels(e.currentTarget.value), changed())} />
        <TextInput size="xs" label="Milestone" data-testid="tgh-import-milestone" value={milestone} maxLength={120} onChange={(e) => (setMilestone(e.currentTarget.value), changed())} />
        <Button type="button" size="compact-md" variant="default" ref={previewButton} loading={busy && !preview} data-testid="tgh-import-preview" onClick={() => void run(true)}>
          Preview
        </Button>
      </Group>
      {preview ? (
        <Stack gap={4} mt={4} data-testid="tgh-import-preview-result">
          <Text size="sm" role="status">
            {preview.count
              ? `${preview.count} issue${preview.count === 1 ? '' : 's'} would become task${preview.count === 1 ? '' : 's'}${preview.capped ? ' (the most one import takes)' : ''}.`
              : 'No issues match.'}
            {preview.skippedLinked ? ` ${preview.skippedLinked} already linked, left out.` : ''}
          </Text>
          {preview.first.length ? (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {preview.first.map((i) => (
                <li key={`${i.repo}#${i.number}`}>
                  <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                    {i.repo}#{i.number} {i.title}
                  </Text>
                </li>
              ))}
            </ul>
          ) : null}
          {preview.count ? (
            <Group gap="xs">
              <Button type="button" size="compact-md" loading={busy} data-testid="tgh-import-run" onClick={() => void run(false)}>
                Import {preview.count} issue{preview.count === 1 ? '' : 's'}
              </Button>
              <Button type="button" size="compact-md" variant="subtle" onClick={() => (setPreview(null), previewButton.current?.focus())}>
                Cancel
              </Button>
            </Group>
          ) : null}
        </Stack>
      ) : null}
      <Message msg={msg} testId="tgh-import" />
    </fieldset>
  )
}

function Connected({
  conn,
  defaultConnection,
  defaultRepo,
  onDefaultChange,
  onChange,
  onGone,
  note,
}: {
  conn: TaskConnection
  defaultConnection: number | null
  defaultRepo: string | null
  onDefaultChange: (next: { connection: number | null; repo: string | null }) => void
  onChange: (c: TaskConnection) => void
  onGone: () => void
  note?: { msg: Msg; added: string[] }
}) {
  const [editing, setEditing] = useState(false)
  const [msg, setMsg] = useState<Msg>(note?.msg ?? null)
  const [syncing, setSyncing] = useState(false)
  const [savingDefault, setSavingDefault] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [leaving, setLeaving] = useState(false)
  /** The repos the last save added: the import offer is for them first. */
  const [added, setAdded] = useState<string[]>(note?.added ?? [])
  const [importRequest, setImportRequest] = useState<{ repo: string; seq: number } | null>(null)
  const offer = importOffer(conn.importable, added)
  /** After an import: the connection again, so the offer counts what is left. */
  const reload = async () => {
    const r = await getJson<{ connections: TaskConnection[] }>(`/runtime/task-connections?project=${conn.project}`)
    const again = r.ok ? r.body.connections.find((c) => c.id === conn.id) : undefined
    if (again) onChange(again)
  }
  const editButton = useReturnFocus(editing)
  const disconnectButton = useReturnFocus(confirming)
  const state = connectionStateText(conn)

  const [allowing, setAllowing] = useState<'grant' | 'off' | null>(null)
  const [allowingRepo, setAllowingRepo] = useState<number | null>(null)
  const [allowProblem, setAllowProblem] = useState<string | null>(null)
  const [check, setCheck] = useState<{ permission: 'ok' | 'missing' | 'unknown'; repos: { fullName: string; visibility?: 'public' | 'internal' | 'private' }[] } | null>(null)
  const [checking, setChecking] = useState(false)
  const checkPermissions = async () => {
    setChecking(true)
    setAllowProblem(null)
    const r = await getJson<{ issuesWrite: boolean | null; repos: { fullName: string; visibility: 'public' | 'internal' | 'private' | null; push: boolean | null }[]; canWrite: boolean; connection: TaskConnection }>(`/runtime/task-connections/${conn.id}/check`)
    setChecking(false)
    if (!r.ok) return setAllowProblem(r.error)
    onChange(r.body.connection)
    setCheck({ permission: r.body.issuesWrite === null ? 'unknown' : r.body.issuesWrite ? 'ok' : 'missing', repos: r.body.repos.map((x) => ({ fullName: x.fullName, visibility: x.visibility ?? undefined })) })
    const noPush = r.body.repos.filter((x) => x.push === false).map((x) => x.fullName)
    if (!r.body.canWrite) setAllowProblem('This copy of GameGrid can’t write to GitHub.')
    else if (noPush.length) setAllowProblem(`You don’t have push access to ${noPush.join(', ')}: GitHub won’t apply label or assignee changes there.`)
  }
  /** Turning on opens GameGrid's own window and waits for the person there. */
  const setEdits = async (on: boolean) => {
    setAllowing(on ? 'grant' : 'off')
    setAllowProblem(null)
    const r = await apiSend<{ connection: TaskConnection; edits?: { on: boolean; granted?: boolean } }>(`/runtime/task-connections/${conn.id}`, 'PATCH', { edits: on }, 'GameGrid could not change this. Try again.')
    setAllowing(null)
    if (!r.ok) return setAllowProblem(r.error)
    if (on && !r.doc.edits?.on) setAllowProblem('Edits are not allowed. Nothing changed.')
    onChange(r.doc.connection)
  }

  /** A repo added while edits were on: GameGrid's own window asks for it alone. */
  const allowRepo = async (repoId: number) => {
    setAllowingRepo(repoId)
    setAllowProblem(null)
    const r = await apiSend<{ connection: TaskConnection; addedGranted?: boolean }>(`/runtime/task-connections/${conn.id}`, 'PATCH', { allowRepo: repoId }, 'GameGrid could not change this. Try again.')
    setAllowingRepo(null)
    if (!r.ok) return setAllowProblem(r.error)
    if (!r.doc.addedGranted) setAllowProblem('Edits to that repo are not allowed. Nothing changed.')
    onChange(r.doc.connection)
  }

  const syncNow = async () => {
    setSyncing(true)
    setMsg(null)
    const r = await apiSend<{ connection: TaskConnection; result: SyncAnswer }>(`/runtime/task-connections/${conn.id}/sync`, 'POST', undefined, 'Could not sync.')
    setSyncing(false)
    if (!r.ok) return setMsg({ text: r.error, bad: true })
    // A sync that read: the offer counts every repo again, not only those the last save added.
    if (r.doc.result?.state === 'idle') setAdded([])
    onChange(r.doc.connection)
    // A read that worked changes what the sign-in says (a "sign in again" clears): the card and this part follow.
    void refreshGithubStatus()
    setMsg(syncedText(r.doc.result, r.doc.connection))
  }

  /** Saving repos: a repo added is read at once (the save waits for it), and nothing is imported by itself. */
  const saveRepos = async (repos: ConnectionRepo[]): Promise<string | void> => {
    const adding = repos.some((r) => !conn.repos.some((c) => c.repoId === r.repoId))
    if (adding) {
      setSyncing(true)
      setMsg({ text: 'Saving, and reading the new repos from GitHub…', bad: false })
    }
    const r = await apiSend<AddedAnswer & { unlinked: number }>(`/runtime/task-connections/${conn.id}`, 'PATCH', { repos }, 'Could not save the repos.')
    setSyncing(false)
    if (!r.ok) {
      setMsg(null)
      return r.error
    }
    onChange(r.doc.connection)
    setEditing(false)
    setAdded(r.doc.added ?? [])
    const saved = r.doc.unlinked ? `Repos saved. ${r.doc.unlinked} task${r.doc.unlinked === 1 ? ' was' : 's were'} unlinked and kept as local tasks.` : 'Repos saved.'
    if (defaultConnection === conn.id && defaultRepo && !r.doc.connection.repos.some((x) => !x.noGrant && x.fullName === defaultRepo)) {
      onDefaultChange({ connection: null, repo: null })
    }
    if (r.doc.added?.length) void refreshGithubStatus()
    setMsg(readAfterSave(saved, r.doc) ?? { text: saved, bad: false })
  }

  const saveDefaultRepo = async (repo: string) => {
    const patch = repo ? { defaultConnection: conn.id, defaultRepo: repo } : { defaultConnection: null, defaultRepo: null }
    setSavingDefault(true)
    const r = await apiSend(`/api/projects/${conn.project}`, 'PATCH', patch, 'Could not save the default repository.')
    setSavingDefault(false)
    if (!r.ok) return setMsg({ text: r.error, bad: true })
    onDefaultChange({ connection: patch.defaultConnection, repo: patch.defaultRepo })
    setMsg({ text: repo ? `Default repository for new tasks set to ${repo}.` : 'Default repository cleared.', bad: false })
  }

  const disconnect = async () => {
    setLeaving(true)
    const r = await apiSend<{ unlinked: number }>(`/runtime/task-connections/${conn.id}`, 'DELETE', undefined, 'Could not disconnect.')
    setLeaving(false)
    if (!r.ok) return setMsg({ text: r.error, bad: true })
    onGone()
  }

  return (
    <Stack gap="sm" data-testid="tgh-connected">
      {state.attention ? (
        <Alert color="orange" role="status" data-testid="tgh-state">
          {state.text}
        </Alert>
      ) : (
        <Text size="sm" data-testid="tgh-state" role="status">
          {state.text}
        </Text>
      )}
      {editing ? (
        <RepoPicker
          chosen={conn.repos}
          removing
          saveLabel="Save repos"
          onCancel={() => setEditing(false)}
          onSave={saveRepos}
        />
      ) : (
        <Stack gap={4}>
          <Text size="sm" id={`tgh-repos-${conn.id}`}>
            Repos:{conn.repos.length ? '' : ' none yet'}
          </Text>
          {conn.repos.length ? (
            <ul aria-labelledby={`tgh-repos-${conn.id}`} style={{ margin: 0, paddingLeft: 18 }}>
              {conn.repos.map((r) => {
                const read = repoSyncText(r)
                return (
                  <li key={r.repoId} data-testid="tgh-repo-row">
                    <Group gap={6} align="center" wrap="wrap" {...(r.noGrant && conn.mode === 'two-way' ? { 'data-testid': 'tgh-repo-no-grant' } : {})}>
                      <Text size="sm" ff="monospace" data-testid="tgh-connected-repo">
                        {r.fullName}
                      </Text>
                      {r.noGrant && conn.mode === 'two-way' ? (
                        <>
                          <Text size="xs">(edits not allowed yet)</Text>
                          <Button type="button" size="compact-xs" variant="default" loading={allowingRepo === r.repoId} data-testid="tgh-allow-repo" onClick={() => void allowRepo(r.repoId)}>
                            Allow edits for this repo
                          </Button>
                        </>
                      ) : null}
                      {read.unread ? (
                        <>
                          <Text size="xs" data-testid="tgh-repo-unread">
                            Not read yet —
                          </Text>
                          <Button type="button" size="compact-xs" variant="default" loading={syncing} aria-label={`Sync now to read ${r.fullName}`} data-testid="tgh-repo-sync-now" onClick={() => void syncNow()}>
                            Sync now
                          </Button>
                        </>
                      ) : read.text ? (
                        <Text size="xs" c={read.attention ? 'orange.8' : 'dimmed'} data-testid={read.attention ? 'tgh-repo-error' : 'tgh-repo-synced'} style={{ overflowWrap: 'anywhere' }}>
                          {read.text}
                        </Text>
                      ) : null}
                    </Group>
                  </li>
                )
              })}
            </ul>
          ) : null}
          <div>
            <Button ref={editButton} type="button" size="compact-sm" variant="default" data-testid="tgh-repos-edit" onClick={() => setEditing(true)}>
              Change repos
            </Button>
          </div>
          {conn.mode === 'two-way' && conn.repos.some((r) => !r.noGrant) ? (
            <Stack gap={2} maw={360}>
              <NativeSelect
                size="xs"
                label="Default repository for new tasks"
                data-testid="tgh-default-repo"
                disabled={savingDefault}
                value={defaultConnection === conn.id && defaultRepo ? defaultRepo : ''}
                onChange={(e) => void saveDefaultRepo(e.currentTarget.value)}
                data={[{ value: '', label: '(ask each time)' }, ...conn.repos.filter((r) => !r.noGrant).map((r) => ({ value: r.fullName, label: r.fullName }))]}
              />
              <Hint>Checked by default on the New task card so new tasks start online.</Hint>
            </Stack>
          ) : null}
        </Stack>
      )}
      <WriteSetup permission={check?.permission ?? null} repos={check?.repos ?? conn.repos} onCheck={() => void checkPermissions()} allowed={conn.mode === 'two-way'} stateText={editsText(conn)} busy={checking ? 'check' : allowing} problem={allowProblem} fieldProblem={fieldsErrorText(conn.fieldsError) ?? missingIssueFieldsText(conn.fieldsOnGithub)} onAllow={() => void setEdits(true)} onTurnOff={() => void setEdits(false)} />
      <Group gap="xs">
        <Button type="button" size="compact-md" loading={syncing} disabled={!conn.repos.length} data-testid="tgh-sync-now" onClick={() => void syncNow()}>
          Sync now
        </Button>
        {offer ? (
          <Button type="button" size="compact-md" variant="default" data-testid="tgh-import-offer" onClick={() => setImportRequest((was) => ({ repo: offer.repo, seq: (was?.seq ?? 0) + 1 }))}>
            {offer.text}
          </Button>
        ) : null}
      </Group>
      <Message msg={msg} testId="tgh-msg" />
      <LoginMatches conn={conn} onSaved={onChange} />
      {conn.repos.length ? <ImportIssues conn={conn} request={importRequest} onRequestDone={() => setImportRequest(null)} onImported={() => (setAdded([]), void reload())} /> : null}
      {confirming ? (
        <Group gap="xs" role="group" aria-label="Disconnect GitHub?" onKeyDown={escapeCancels(() => setConfirming(false))}>
          <Text size="sm">Disconnect this project from GitHub? Every linked task stays, as a local task. Nothing changes on GitHub.</Text>
          <Button type="button" size="compact-md" color="red" loading={leaving} data-testid="tgh-disconnect-confirm" onClick={() => void disconnect()}>
            Disconnect
          </Button>
          <Button type="button" size="compact-md" variant="subtle" autoFocus onClick={() => setConfirming(false)}>
            Keep
          </Button>
        </Group>
      ) : (
        <div>
          <Button ref={disconnectButton} type="button" size="compact-md" variant="subtle" color="red" data-testid="tgh-disconnect" onClick={() => setConfirming(true)}>
            Disconnect GitHub
          </Button>
        </div>
      )}
    </Stack>
  )
}

export function TaskGithubSettings({ projectId, projectName }: { projectId: number; projectName: string }) {
  const { status, failed, reload } = useGithubStatus()
  const [conn, setConn] = useState<TaskConnection | null | undefined>(undefined)
  const [defaultTarget, setDefaultTarget] = useState<{ connection: number | null; repo: string | null }>({ connection: null, repo: null })
  const [error, setError] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  /** What the read that connecting ran said, for the connection's message. */
  const [connectNote, setConnectNote] = useState<{ msg: Msg; added: string[] } | undefined>(undefined)
  const connectButton = useReturnFocus(connecting)
  // After a connect or a disconnect the button that was pressed is gone: the focus goes to the heading.
  const heading = useRef<HTMLHeadingElement>(null)
  const focusHeading = () => setTimeout(() => heading.current?.focus(), 0)

  const load = useCallback(async () => {
    const r = await getJson<{ connections: TaskConnection[]; defaultConnection?: number | null; defaultRepo?: string | null }>(`/runtime/task-connections?project=${projectId}`)
    if (r.ok) {
      setConn(r.body.connections[0] ?? null)
      setDefaultTarget({ connection: r.body.defaultConnection ?? null, repo: r.body.defaultRepo ?? null })
    } else setError(r.error)
  }, [projectId])
  const retry = () => {
    setError(null)
    setConn(undefined)
    void load()
  }
  const signedIn = status ? connectState(status) === 'signed-in' : false
  // Again when the sign-in changes: signing out ends main's permission to write.
  useEffect(() => {
    const t = setTimeout(() => void load(), 0)
    return () => clearTimeout(t)
  }, [load, signedIn])

  return (
    <section aria-labelledby="tgh-h" data-testid="tgh-settings">
      <Title ref={heading} tabIndex={-1} order={3} size="h4" id="tgh-h" mb="xs" data-testid="tgh-heading">
        <ServiceTitle>GitHub issues for {projectName}</ServiceTitle>
      </Title>
      <Hint>GameGrid reads issues and pull requests from the repos you choose and keeps linked tasks up to date. It changes an issue only if you allow edits, and only after you confirm each change.</Hint>
      {error ? (
        <Group gap="xs" align="center">
          <Text size="sm" c="red" role="alert" data-testid="tgh-load-error">
            {error}
          </Text>
          <Button type="button" size="compact-sm" variant="default" data-testid="tgh-load-retry" onClick={retry}>
            Try again
          </Button>
        </Group>
      ) : conn === undefined ? (
        <Text size="sm" role="status" data-testid="tgh-loading">
          Loading…
        </Text>
      ) : conn ? (
        <>
          {status && !signedIn ? (
            <Alert color="orange" role="status" data-testid="tgh-signin-note">
              {sourcesLine(status).text} The GitHub account is above.
            </Alert>
          ) : null}
          <Connected
            conn={conn}
            defaultConnection={defaultTarget.connection}
            defaultRepo={defaultTarget.repo}
            onDefaultChange={setDefaultTarget}
            note={connectNote}
            onChange={setConn}
            onGone={() => (setConn(null), setDefaultTarget({ connection: null, repo: null }), setConnectNote(undefined), focusHeading())}
          />
        </>
      ) : failed || !status ? (
        failed ? (
          <Group gap="xs" align="center">
            <Text size="sm" role="alert">
              GameGrid could not check the GitHub sign-in.
            </Text>
            <Button type="button" size="compact-sm" variant="default" onClick={() => void reload()}>
              Try again
            </Button>
          </Group>
        ) : (
          <Text size="sm" role="status">
            Loading…
          </Text>
        )
      ) : !signedIn ? (
        <Text size="sm" data-testid="tgh-signin-note">
          {sourcesLine(status).text}
          {sourcesLine(status).action ? ' Use the GitHub account above.' : ''}
        </Text>
      ) : connecting ? (
        <RepoPicker
          chosen={[]}
          saveLabel="Connect"
          onCancel={() => setConnecting(false)}
          onSave={async (repos) => {
            // Connecting reads the repos at once (the request waits for it); nothing is imported by itself.
            const r = await apiSend<AddedAnswer>('/runtime/task-connections', 'POST', { project: projectId, accountId: DEFAULT_ACCOUNT_ID, repos }, 'Could not connect.')
            // Shown inside the picker, which stays usable: Connect again is the retry.
            if (!r.ok) return r.error
            if (r.doc.added?.length) void refreshGithubStatus()
            setConnectNote({ msg: readAfterSave('Connected.', r.doc), added: r.doc.added ?? [] })
            setConn(r.doc.connection)
            setConnecting(false)
            focusHeading()
          }}
        />
      ) : (
        <Button ref={connectButton} type="button" size="compact-md" data-testid="tgh-connect" onClick={() => setConnecting(true)}>
          Connect GitHub
        </Button>
      )}
    </section>
  )
}
