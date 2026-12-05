'use client'

import React, { useState } from 'react'

import { apiSend } from '@/components/app/taskApi'
import { sendFailText } from '@/components/tasks/github/writeText'
import type { LocalOnlyMilestoneHint, MilestoneSendAnswer } from '@/tasks/sync/screenTypes'

import { armTrackerWrite, localOnlyMilestoneText, milestoneSendResultText } from './milestoneWriteView'

/**
 * Shown under the Milestone field on a linked task when its chosen milestone exists only in GameGrid:
 * explains why the milestone is held back and offers a 1-click "Send milestone to <tracker> first" action
 * (through Electron main's confirmation window) before attaching it to the issue.
 */
export function LocalOnlyMilestoneNotice({
  hint,
  trackerName = 'GitHub',
  onSent,
}: {
  hint: LocalOnlyMilestoneHint
  trackerName?: string
  onSent?: () => Promise<void> | void
}) {
  const [sending, setSending] = useState(false)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)

  const sendFirst = async () => {
    if (!hint.canSend || sending) return
    const armed = armTrackerWrite()
    setSending(true)
    setMsg(null)
    const permit = armed ? await armed : null
    if (permit && !permit.ok) {
      setSending(false)
      setMsg({
        text: sendFailText(permit.reason ?? 'no-input', permit.retryAt) ?? 'Could not open confirmation.',
        bad: true,
      })
      return
    }
    const res = await apiSend<MilestoneSendAnswer>(
      `/runtime/milestones/${hint.id}/send`,
      'POST',
      { repo: hint.repo },
      `Could not send milestone to ${trackerName}.`,
    )
    setSending(false)
    if (!res.ok) {
      setMsg({ text: res.error, bad: true })
      return
    }
    const summary = milestoneSendResultText(res.doc, trackerName)
    setMsg(summary)
    if (res.doc.kind === 'sent') {
      await onSent?.()
    }
  }

  return (
    <div
      role="group"
      aria-label={`Milestone ${hint.title} on ${trackerName}`}
      data-testid="local-only-milestone-prompt"
      style={{
        marginTop: 6,
        padding: '8px 10px',
        border: '1px solid var(--gg-warn-bd)',
        background: 'var(--gg-warn-bg)',
        borderRadius: 6,
      }}
    >
      <p
        style={{ margin: '0 0 6px', fontSize: 12, lineHeight: 1.4, color: 'var(--gg-warn)', fontWeight: 600 }}
        data-testid="local-only-milestone-text"
      >
        <span aria-hidden="true">▲ </span>
        {localOnlyMilestoneText(hint, trackerName)}
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <button
          type="button"
          className="gg-minibtn gg-minibtn-primary"
          disabled={!hint.canSend || sending}
          data-testid="send-milestone-first"
          onClick={() => void sendFirst()}
        >
          {sending ? 'Sending milestone…' : `Send milestone to ${trackerName} first`}
        </button>
        {!hint.canSend ? (
          <span
            style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)' }}
            data-testid="send-milestone-disabled-reason"
          >
            Turn on two-way edits for {hint.repo} in Settings, Connections to send milestones.
          </span>
        ) : null}
      </div>
      {msg ? (
        <p
          role={msg.bad ? 'alert' : 'status'}
          data-testid="send-milestone-status"
          style={{
            margin: '6px 0 0',
            fontSize: 12,
            color: msg.bad ? 'var(--gg-bad)' : 'var(--gg-ok)',
          }}
        >
          {msg.text}
        </p>
      ) : null}
    </div>
  )
}
