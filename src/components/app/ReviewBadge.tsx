import { Badge } from '@mantine/core'
import React from 'react'

import type { ReviewStatusUi } from '@/model/fileInspectionTypes'

export type { ReviewStatusUi }

/**
 * Review and publish state are always shown as glyph + word + colour, so colour is never the only
 * signal. (The glyphs are plain text characters, not images.) Safe to use in server and client code.
 */
export const REVIEW_UI: Record<ReviewStatusUi, { glyph: string; label: string; color: string }> = {
  pending: { glyph: '○', label: 'Pending', color: 'gray' },
  'needs-changes': { glyph: '▲', label: 'Needs changes', color: 'orange' },
  approved: { glyph: '✓', label: 'Approved', color: 'green' },
}

export const REVIEW_ORDER: ReviewStatusUi[] = ['pending', 'needs-changes', 'approved']

export function ReviewBadge({ status, testId = 'review-status' }: { status: string; testId?: string }) {
  const key = (status in REVIEW_UI ? status : 'pending') as ReviewStatusUi
  const ui = REVIEW_UI[key]
  return (
    <Badge variant="light" color={ui.color} data-testid={testId} data-status={key} aria-label={`Review: ${ui.label}`}>
      <span aria-hidden="true">{ui.glyph}</span> {ui.label}
    </Badge>
  )
}

export function PublishBadge({ state }: { state: 'published' | 'changed' }) {
  const changed = state === 'changed'
  return (
    <Badge variant={changed ? 'filled' : 'light'} color={changed ? 'orange' : 'grape'} data-testid="file-publish-badge" data-state={state} title={changed ? 'The file no longer matches what was published: its contents differ, or it is missing' : undefined} aria-label={changed ? 'Warning: changed since publish' : 'Published'}>
      <span aria-hidden="true">{changed ? '▲' : '◆'}</span> {changed ? 'changed since publish' : 'published'}
    </Badge>
  )
}
