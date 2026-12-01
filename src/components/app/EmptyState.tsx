import React from 'react'

import { GameIcon } from './GameIcon'
import type { GameIconName } from './GameIcon'

/**
 * What a list shows when it has nothing to list: an icon, one sentence, and at most one action.
 * The sentence stays real text (never inside the icon), and the icon is decorative. Safe in server
 * and client code. `children` is the sentence; `action` is a single button or link.
 */
export function EmptyState({ icon = 'files', children, action, testId }: { icon?: GameIconName; children: React.ReactNode; action?: React.ReactNode; testId?: string }) {
  return (
    <div className="gg-empty" data-testid={testId}>
      <GameIcon name={icon} size={28} />
      <p className="gg-empty-text">{children}</p>
      {action ? <div className="gg-empty-action">{action}</div> : null}
    </div>
  )
}
