'use client'

/**
 * "Allow edits to GitHub", per connection, in Settings (design rev 7, §2): the permission check, the
 * grant in main's window (all of the connection's repos, or none), and the full re-read of
 * descriptions. Props only: the shapes come with the setup routes.
 */
import { Button, Group, Stack, Text, Title } from '@mantine/core'
import React, { useId } from 'react'

import { ConfirmButton } from './writeParts'
import { ServiceTitle } from '@/components/app/TrackerMark'
import { VISIBILITY_TEXT, type Visibility } from './writeText'

interface Props {
  /** Whether the GitHub App may write issues, as the last check read it. null: not checked yet. */
  /** 'unknown': GitHub didn't say; main's window and the first save then do. */
  permission: 'ok' | 'missing' | 'unknown' | null
  /** The App's settings page on GitHub, for adding the permission. */
  appSettingsUrl?: string
  /** Who can read each repo is said where it is known; GameGrid's window always says it. */
  repos: readonly { fullName: string; visibility?: Visibility }[]
  allowed: boolean
  /** Whether edits are allowed now, in words (editsText); left out, `allowed` says it. */
  stateText?: string
  /** "Stop all writing" is on: nothing can be sent, whatever was allowed. */
  stopped?: boolean
  /** Descriptions being read again in full, after allowing. */
  reread?: { done: number; total: number } | null
  /** 'grant': main's window is open. */
  busy?: 'check' | 'grant' | 'off' | null
  /** Why the last step didn't work, in our words. */
  problem?: string | null
  /** Why the Issue Fields can't be read (fieldsErrorText), or nothing. */
  fieldProblem?: string | null
  /** Left out where there is no check of its own: GameGrid's window and the first save say what is missing. */
  onCheck?: () => void
  onAllow: () => void
  onTurnOff: () => void
}

export function WriteSetup({ permission, appSettingsUrl, repos, allowed, stateText, stopped, reread, busy, problem, fieldProblem, onCheck, onAllow, onTurnOff }: Props) {
  const id = useId()
  const quiet = (what?: () => void) => () => {
    if (!busy) what?.()
  }
  const off = { 'aria-disabled': !!busy || undefined, 'data-disabled': !!busy || undefined }
  const state = stateText ?? (stopped ? 'All writing to GitHub is stopped.' : allowed ? 'Edits to GitHub are allowed for this connection.' : 'GameGrid only reads from GitHub.')

  return (
    <Stack gap="xs" role="group" aria-labelledby={`${id}-title`} data-testid="tw-setup">
      <Title order={4} size="h5" id={`${id}-title`}>
        <ServiceTitle>Allow edits to GitHub</ServiceTitle>
      </Title>
      <Text size="sm">Your changes stay in GameGrid until you press Send. Sending needs you online, and you confirm it in GameGrid’s own window.</Text>
      {onCheck ? null : <Text size="sm">Your GitHub App needs “Issues: read and write”.</Text>}
      <Text size="sm" fw={600}>
        {state}
      </Text>
      {repos.length ? (
        <ul style={{ margin: 0, paddingInlineStart: 20 }}>
          {repos.map((r) => (
            <li key={r.fullName}>
              <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                {r.fullName}
                {r.visibility ? `. ${VISIBILITY_TEXT[r.visibility]}` : ''}
              </Text>
            </li>
          ))}
        </ul>
      ) : (
        <Text size="sm">This connection has no repositories yet.</Text>
      )}

      <div role="status">
        {busy === 'check' ? <Text size="sm">Checking with GitHub…</Text> : null}
        {permission === 'ok' && busy !== 'check' ? <Text size="sm">The GitHub App may read and write issues.</Text> : null}
        {permission === 'unknown' && busy !== 'check' ? <Text size="sm">GameGrid couldn’t read whether the GitHub App may write issues. It needs “Issues: read and write”.</Text> : null}
        {permission === 'missing' && busy !== 'check' ? <Text size="sm">The GitHub App can’t write issues. Give it “Issues: read and write” on GitHub, then check again.</Text> : null}
        {reread && reread.done < reread.total ? (
          <Text size="sm">
            Reading descriptions again in full: {reread.done.toLocaleString('en-US')} of {reread.total.toLocaleString('en-US')}.
          </Text>
        ) : null}
        {problem ? <Text size="sm">{problem}</Text> : null}
        {fieldProblem ? <Text size="sm">{fieldProblem}</Text> : null}
      </div>
      {permission === 'missing' && appSettingsUrl?.startsWith('https://github.com/') ? (
        <Text size="sm">
          <a className="gg-link" href={appSettingsUrl} target="_blank" rel="noreferrer noopener">
            Open the App’s settings on GitHub
          </a>
        </Text>
      ) : null}

      <Group gap="xs" align="flex-start">
        {onCheck ? (
          <Button variant="default" {...off} onClick={quiet(onCheck)}>
            {permission ? 'Check again' : 'Check permissions'}
          </Button>
        ) : null}
        {allowed ? (
          <Button variant="default" {...off} onClick={quiet(onTurnOff)}>
            Stop allowing edits
          </Button>
        ) : (permission === 'ok' || permission === 'unknown' || !onCheck) && repos.length ? (
          <ConfirmButton waiting={busy === 'grant'} why={busy && busy !== 'grant' ? 'Wait for the other step to finish.' : null} onConfirm={onAllow} />
        ) : null}
      </Group>
    </Stack>
  )
}
