import React from 'react'

import { GameIcon } from './GameIcon'
import type { GameIconName } from './GameIcon'

export interface EmptyStateProps {
  icon?: GameIconName
  title?: React.ReactNode
  children?: React.ReactNode
  action?: React.ReactNode
  testId?: string
  compact?: boolean
}

/**
 * What a list shows when it has nothing to list: an icon, one sentence, and at most one action.
 * The sentence stays real text (never inside the icon), and the icon is decorative. Safe in server
 * and client code. `children` is the sentence; `action` is a single button or link.
 */
export function EmptyState({ icon = 'files', title, children, action, testId, compact = false }: EmptyStateProps) {
  return (
    <div
      className="gg-empty"
      data-testid={testId}
      style={compact ? { margin: '8px 0', padding: '14px 16px', gap: 6, maxWidth: 'none' } : undefined}
    >
      <GameIcon name={icon} size={compact ? 20 : 28} />
      {title ? (
        <p className="gg-empty-text" style={{ fontWeight: 600 }}>
          {title}
        </p>
      ) : null}
      {children ? (
        <p className="gg-empty-text" style={title ? { fontSize: 13, color: 'var(--mantine-color-dimmed)' } : undefined}>
          {children}
        </p>
      ) : null}
      {action ? <div className="gg-empty-action">{action}</div> : null}
    </div>
  )
}
