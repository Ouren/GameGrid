import React from 'react'

import { GameIcon, type GameIconName } from './GameIcon'

/** A page's title, with its icon and one line saying what the page is for. Safe in server and client components. */
export function PageHeader({ icon, title, hint, children }: { icon: GameIconName; title: React.ReactNode; hint?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="gg-page-header">
      <GameIcon name={icon} size={40} />
      <div className="gg-page-header-text">
        <h1>{title}</h1>
        {hint ? <p className="gg-page-hint">{hint}</p> : null}
      </div>
      {children ? <div className="gg-page-header-actions">{children}</div> : null}
    </header>
  )
}

/** A short piece of guidance beside the thing it explains, and in empty states. */
export function Hint({ children, id }: { children: React.ReactNode; id?: string }) {
  return (
    <p className="gg-hint" id={id}>
      <GameIcon name="hint" size={16} />
      <span>{children}</span>
    </p>
  )
}
