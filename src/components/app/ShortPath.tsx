import React from 'react'

/**
 * A long folder path that is cut in the middle when the column is narrow: the start can shrink with an
 * ellipsis, the last two parts always stay. The whole path is still in the page's text and in the title
 * (shown on hover), and the element can take focus so the title also shows from the keyboard.
 */
export function ShortPath({ path }: { path: string }) {
  const cut = Math.max(path.lastIndexOf('\\', path.lastIndexOf('\\') - 1), path.lastIndexOf('/', path.lastIndexOf('/') - 1))
  const head = cut > 0 ? path.slice(0, cut) : ''
  const tail = cut > 0 ? path.slice(cut) : path
  return (
    <span className="gg-path" title={path} tabIndex={0}>
      {head ? <span className="gg-path-head">{head}</span> : null}
      <span className="gg-path-tail">{tail}</span>
    </span>
  )
}
