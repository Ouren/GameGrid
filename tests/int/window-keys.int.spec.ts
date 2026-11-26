import { describe, expect, it } from 'vitest'

import { windowKeyAction, type KeyInput } from '../../electron/windowKeys'

const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({ type: 'keyDown', key: k, control: false, shift: false, alt: false, meta: false, ...mods })
const ctrl = (k: string, mods: Partial<KeyInput> = {}) => key(k, { control: true, ...mods })

describe('the keys the packaged window handles itself', () => {
  it('zooms and toggles full screen, as the default menu did', () => {
    expect([ctrl('='), ctrl('+', { shift: true }), ctrl('-'), ctrl('_', { shift: true }), ctrl('0'), key('F11')].map((k) => windowKeyAction(k))).toEqual([
      'zoom-in', 'zoom-in', 'zoom-out', 'zoom-out', 'zoom-reset', 'full-screen',
    ])
  })

  it('leaves every other key to the page: no close, reload, DevTools or editing action', () => {
    const others = [...'wrWRiIcvxazy'].map((k) => ctrl(k)).concat(ctrl('I', { shift: true }), ctrl('F4'), key('F4', { alt: true }), key('F5'), key('F12'), key('-'), key('='), key('0'))
    expect(others.filter((k) => windowKeyAction(k))).toEqual([])
  })

  it('ignores key releases and Alt or Meta chords, so Alt Gr still types', () => {
    expect([ctrl('0', { type: 'keyUp' }), ctrl('0', { alt: true }), ctrl('-', { meta: true })].map((k) => windowKeyAction(k))).toEqual([null, null, null])
  })
})
