/** The GameMaker card and saved views: text from a .yy never reaches Object.prototype, and a view keeps its tree. */
import { MantineProvider } from '@mantine/core'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { GameMakerCard } from '@/components/app/GameMakerCard'
import type { GmView } from '@/model/gamemakerView'
import { savedViewSchema } from '@/prefs/filterState'

const render = (resourceType: string, notes: string[] = []) => {
  const view: GmView = { resourceType, folder: null, facts: [{ label: 'Size', value: '1 × 1 px' }], sections: [], notes }
  return renderToStaticMarkup(React.createElement(MantineProvider, null, React.createElement(GameMakerCard, { view })))
}

describe('GameMakerCard', () => {
  it('shows a note under the facts', () => {
    expect(render('room', ['A note about this room.'])).toContain('A note about this room.')
  })

  it('titles known types and falls back for anything else, "__proto__" and "constructor" included', () => {
    expect(render('sprite')).toContain('GameMaker sprite')
    for (const odd of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '']) expect(render(odd), odd).toContain('GameMaker resource')
  })
})

describe('saved views keep the tree they were saved in', () => {
  const base = { id: 'v', name: 'n', layout: 'list', sort: { key: 'name', dir: 'asc' }, filters: { mode: 'all', clauses: [] }, folder: 's:p/Sprites' }
  it('accepts a view with and without the IDE flag, and rejects other values', () => {
    expect(savedViewSchema.safeParse({ ...base, gmIde: true }).success).toBe(true)
    expect(savedViewSchema.safeParse(base).success).toBe(true) // views saved before the IDE tree: on disk
    expect(savedViewSchema.safeParse({ ...base, gmIde: 'yes' }).success).toBe(false)
  })
})
