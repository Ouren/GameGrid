'use client'

import { Badge, Button, Text } from '@mantine/core'
import React, { useState } from 'react'

import { TrackerMark } from '@/components/app/TrackerMark'
import { apiSend } from '@/components/app/taskApi'

import { issueRef, syncStateText } from '../github/githubTasksView'
import { useTaskSync } from './TaskSync'

/**
 * The line under the task's title that says where the task stands: the issue it is linked to (open or
 * closed, with its link), when GitHub was last read, and Refresh. A link at the very top, "Skip to Send",
 * jumps a keyboard user to the floating Send button when something is waiting to be sent.
 */
export function TaskSyncHeader() {
  const t = useTaskSync()
  const [busy, setBusy] = useState(false)
  const link = t.data?.link
  const item = t.data?.item
  const tracker = t.sync?.tracker
  const trackerKind = tracker?.kind ?? 'github'
  const trackerName = tracker?.name ?? 'GitHub'
  const n = t.view?.pending.length ?? 0
  const state = link ? syncStateText(link, item ?? null) : null

  const refresh = async () => {
    if (!link) return
    setBusy(true)
    await apiSend(`/runtime/task-connections/${link.connection}/sync`, 'POST', undefined, `Could not read ${trackerName} now.`)
    setBusy(false)
    await t.reload()
  }

  return (
    <>
      {n > 0 ? (
        <a
          className="gg-skip"
          href="#gg-send"
          data-testid="skip-to-send"
          onClick={(e) => {
            e.preventDefault()
            document.getElementById('gg-send')?.focus()
          }}
        >
          Skip to Send ({n} {n === 1 ? 'change' : 'changes'})
        </a>
      ) : null}
      {link ? (
        <div className="gg-task-syncline" data-testid="task-sync-line">
          {item ? (
            <>
              <Badge variant="light" color={item.missing ? 'gray' : item.state === 'closed' ? 'grape' : 'green'} data-testid="tgh-issue-state">
                {item.kind === 'pull' ? 'Pull request' : 'Issue'} {item.missing ? 'missing' : item.state === 'closed' ? 'closed' : 'open'}
              </Badge>
              <TrackerMark tracker={trackerKind} size={16} />
              {item.url.startsWith('https://') ? (
                <a className="gg-link" href={item.url} target="_blank" rel="noreferrer noopener" data-testid="tgh-issue-link">
                  {issueRef(item.repo, item.number)}
                </a>
              ) : (
                <span data-testid="tgh-issue-link">{issueRef(item.repo, item.number)}</span>
              )}
              <Text size="sm" span style={{ overflowWrap: 'anywhere' }} data-testid="tgh-issue-title">
                {item.title}
              </Text>
            </>
          ) : null}
          <Text size="sm" c={state?.attention ? undefined : 'dimmed'} span role="status" data-testid="tgh-link-state">
            {tracker?.unavailable ? `${trackerName} is not available right now. ` : ''}
            {t.view && !t.view.online ? 'Offline. ' : ''}
            {state?.text}
          </Text>
          <Button type="button" size="compact-sm" variant="subtle" loading={busy} data-testid="task-sync-refresh" onClick={() => void refresh()}>
            Refresh
          </Button>
        </div>
      ) : null}
    </>
  )
}
