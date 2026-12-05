'use client'

import React from 'react'

import { TrackerMark } from '@/components/app/TrackerMark'

import { sendButtonState } from './syncView'
import type { SendView } from './syncView'

/**
 * The one floating "Send to <tracker>" button of the task page, pinned at the bottom right of the pane
 * while the page scrolls (it is sticky inside the scrolling pane, so it stays one tab stop after the
 * fields). What it says comes from sendButtonState; pressing it only asks the page to open the
 * confirmation window. An inactive state keeps the button reachable by keyboard and reads its words, but
 * does nothing, so a screen reader still hears why.
 */
export function SendButton({ view, onSend, onReview, extra }: { view: SendView; onSend: () => void; onReview?: () => void; /** More to show above the button: a repository choice for a create, a note about the last send. */ extra?: React.ReactNode }) {
  const s = sendButtonState(view)
  return (
    <div className="gg-send-dock" role="region" aria-label={`Send to ${view.tracker}`} data-testid="send-dock" data-state={s.kind}>
      {s.summaryTitle ? (
        <div className={`gg-send-summary${s.summaryIsConflict ? ' gg-send-summary-bad' : ''}`} data-testid="send-summary">
          <b>{s.summaryTitle}</b>
          {s.summary}
          {(view.conflicts.length + (view.commentConflicts ?? 0)) > 0 && onReview ? (
            <>
              {' '}
              <button type="button" className="gg-linkbtn" data-testid="send-review" onClick={onReview}>
                Review the conflict
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      {extra}
      <button
        type="button"
        id="gg-send"
        className={`gg-send gg-send-${s.kind}`}
        aria-disabled={s.inactive || undefined}
        aria-busy={s.kind === 'sending' || undefined}
        data-testid="send-button"
        onClick={() => {
          if (s.kind === 'conflict') onReview?.()
          else if (!s.inactive) onSend()
        }}
      >
        {s.kind === 'sending' ? <span className="gg-send-spin" aria-hidden="true" /> : null}
        {s.kind === 'ready' || s.kind === 'create' || s.kind === 'conflict' ? (
          <>
            <TrackerMark tracker={view.trackerKind ?? 'github'} size={16} />{' '}
          </>
        ) : null}
        {s.text}
        {s.badge ? <span className="gg-send-n">{s.badge}</span> : null}
      </button>
      <div role="status" className="gg-sr" data-testid="send-announce">
        {s.announce}
      </div>
    </div>
  )
}
