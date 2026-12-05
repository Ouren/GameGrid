'use client'

import React from 'react'

import { TrackerMark } from '@/components/app/TrackerMark'
import type { TaskRowSync } from '@/components/app/taskQueryView'
import { describeTracker } from '@/tasks/providers/tracker'

const STATE_STYLE: Record<string, { borderColor: string; background: string; color: string }> = {
  local: {
    borderColor: 'var(--mantine-color-default-border)',
    background: 'transparent',
    color: 'var(--mantine-color-dimmed)',
  },
  'in-step': {
    borderColor: 'var(--mantine-color-default-border)',
    background: 'var(--gg-panel)',
    color: 'var(--mantine-color-text)',
  },
  unsent: {
    borderColor: 'var(--gg-warn-bd)',
    background: 'var(--gg-warn-bg)',
    color: 'var(--gg-warn)',
  },
  conflict: {
    borderColor: 'var(--gg-bad-bd)',
    background: 'var(--gg-bad-bg)',
    color: 'var(--gg-bad)',
  },
  'remote-missing': {
    borderColor: 'var(--gg-bad-bd)',
    background: 'var(--gg-bad-bg)',
    color: 'var(--gg-bad)',
  },
  'pending-create': {
    borderColor: 'var(--mantine-color-default-border)',
    background: 'var(--gg-tint)',
    color: 'var(--mantine-color-text)',
  },
}

/**
 * Compact pill showing a task's standing against its tracker in words and glyphs (never colour alone).
 * Renders "Local" for unlinked tasks unless `showLocal={false}`.
 */
export function SyncBadge({ sync, showLocal = true }: { sync: TaskRowSync | null | undefined; showLocal?: boolean }) {
  if (!sync) {
    if (!showLocal) return null
    const st = STATE_STYLE.local!
    return (
      <span
        data-testid="sync-badge"
        data-state="local"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '1px 7px',
          border: `1px solid ${st.borderColor}`,
          borderRadius: 999,
          fontSize: 12,
          lineHeight: '18px',
          whiteSpace: 'nowrap',
          background: st.background,
          color: st.color,
        }}
      >
        Local
      </span>
    )
  }

  const name = describeTracker(sync.kind).name
  const st = STATE_STYLE[sync.state] ?? STATE_STYLE['in-step']!
  const refEl =
    sync.state === 'in-step' && sync.url.startsWith('https://') ? (
      <a className="gg-link" href={sync.url} target="_blank" rel="noreferrer noopener" data-testid="sync-badge-link">
        {sync.ref}
      </a>
    ) : sync.ref ? (
      <span>{sync.ref}</span>
    ) : null

  return (
    <span
      data-testid="sync-badge"
      data-state={sync.state}
      data-tracker={sync.kind}
      data-queued-resend={sync.state === 'unsent' && sync.queuedResend ? 'true' : undefined}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: '1px 8px',
        border: `1px solid ${st.borderColor}`,
        borderRadius: 999,
        fontSize: 12,
        fontWeight: sync.state === 'unsent' || sync.state === 'conflict' || sync.state === 'remote-missing' ? 600 : 500,
        lineHeight: '18px',
        whiteSpace: sync.state === 'unsent' && sync.queuedResend ? 'normal' : 'nowrap',
        maxWidth: '100%',
        background: st.background,
        color: st.color,
      }}
    >
      <TrackerMark tracker={sync.kind} size={13} />
      {sync.state === 'in-step' ? (
        refEl
      ) : sync.state === 'unsent' ? (
        <>
          <span aria-hidden="true">●</span>
          <span>
            {sync.ref ? `${sync.ref} · ` : ''}
            {sync.queuedResend ? 'Not sent · will ask to send when online' : 'Not sent'}
          </span>
        </>
      ) : sync.state === 'conflict' ? (
        <>
          <span aria-hidden="true">!</span>
          <span>{sync.ref ? `${sync.ref} · Needs a choice` : 'Needs a choice'}</span>
        </>
      ) : sync.state === 'remote-missing' ? (
        <>
          <span aria-hidden="true">✕</span>
          <span>{sync.ref ? `${sync.ref} · Gone on ${name}` : `Gone on ${name}`}</span>
        </>
      ) : (
        <>
          <span aria-hidden="true">◌</span>
          <span>Will create on {name}</span>
        </>
      )}
    </span>
  )
}
