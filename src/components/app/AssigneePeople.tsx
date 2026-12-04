'use client'

/**
 * The Assignees cell of the Tasks list: each person as a small round avatar with their name. The avatar is the
 * app's own cached copy (GET /runtime/avatars/…, never the tracker's address); with none, or when it fails to
 * load, it shows the person's initial. Names are always in words; the avatars only support them.
 */
import React, { useState } from 'react'

import { initialOf } from './AssignTo'
import type { PersonView } from './taskQueryView'

function Avatar({ person }: { person: PersonView }) {
  const [failed, setFailed] = useState(false)
  if (!person.avatar || failed) return <span className="gg-av gg-av-cell">{initialOf(person.name)}</span>
  // eslint-disable-next-line @next/next/no-img-element -- a same-origin 44 px WebP from the app's cache
  return <img className="gg-av gg-av-cell" src={person.avatar} alt="" width={22} height={22} loading="lazy" decoding="async" onError={() => setFailed(true)} />
}

/** One person's words: their name, plus the login when it says something more. */
export const personWords = (p: PersonView) => (p.login && p.login.toLowerCase() !== p.name.toLowerCase() ? `${p.name} (${p.login})` : p.name)

export function AssigneePeople({ people }: { people: PersonView[] }) {
  if (!people.length) return null
  return (
    <span className="gg-people" data-testid="task-people">
      {people.map((p) => (
        <span key={p.key} className="gg-person" title={personWords(p)} data-testid="task-person" data-me={p.me ? 'true' : undefined}>
          <span aria-hidden="true">
            <Avatar person={p} />
          </span>
          <span className="gg-person-name">{p.name}</span>
        </span>
      ))}
    </span>
  )
}
