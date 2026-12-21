/** The unified FactsBlock / GameMaker card and saved views: text from a .yy never reaches Object.prototype, and all engines strip bidi/control chars. */
import { MantineProvider } from '@mantine/core'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { FactsCard } from '@/components/app/FactsCard'
import { formatFactsBlock, gamemakerFacts } from '@/model/facts'
import { savedViewSchema } from '@/prefs/filterState'

const render = (resourceType: string, data: Record<string, unknown> = {}) => {
  const block = gamemakerFacts('gamemaker', { resourceType, width: 1, height: 1, ...data }, 'sprites/s/s.yy')
  expect(block).not.toBeNull()
  return renderToStaticMarkup(React.createElement(MantineProvider, null, React.createElement(FactsCard, { facts: block! })))
}

describe('FactsCard for GameMaker', () => {
  it('shows a note under the facts', () => {
    expect(render('shader')).toContain('Shader source files are tracked as code and never read or previewed.')
  })

  it('titles known types and falls back for anything else, "__proto__" and "constructor" included', () => {
    expect(render('sprite')).toContain('GameMaker sprite')
    for (const odd of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '']) expect(render(odd), odd).toContain('GameMaker resource')
  })

  it('strips Unicode bidi overrides, control bytes, and caps length across Blender, USD, audio middleware, and GameMaker', () => {
    const longBidi = `safe\u202Eevil\u0007${'x'.repeat(260)}`

    const bl = formatFactsBlock('blender', { version: longBidi, pointerSize: 8, endian: 'little', scenes: [longBidi] })
    const usd = formatFactsBlock('usd', { format: 'usda', defaultPrim: longBidi, subLayers: [longBidi] })
    const mw = formatFactsBlock('audio-middleware', { middleware: 'wwise', kind: longBidi, eventNames: [longBidi] })
    const gm = formatFactsBlock('gamemaker', { resourceType: 'particles', folder: `ui/${longBidi}`, emitters: [longBidi] }, { relPath: 'particles/p.yy' })
    const gd = formatFactsBlock('godot', { kind: 'resource', resourceType: longBidi })
    const ue = formatFactsBlock('unreal', { supported: true, assetClass: longBidi })
    const un = formatFactsBlock('unity', { assetKind: 'material', name: longBidi })

    for (const [name, block] of [
      ['blender', bl],
      ['usd', usd],
      ['audio-middleware', mw],
      ['gamemaker', gm],
      ['godot', gd],
      ['unreal', ue],
      ['unity', un],
    ] as const) {
      expect(block, name).not.toBeNull()
      const serialized = JSON.stringify(block)
      expect(serialized, `${name} bidi`).not.toContain('\\u202e')
      expect(serialized, `${name} bell`).not.toContain('\\u0007')
      expect(serialized, `${name} capped`).toContain('...')
    }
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
