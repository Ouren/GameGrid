// @vitest-environment jsdom
/**
 * Settings, "Export and import": an import that cannot be used must refuse and change nothing, and
 * "Reset everything" asks first. The real form and preferences provider; the other sections are left out.
 */
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const routerRefresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: routerRefresh }) }))
vi.mock('@/components/app/AppVersion', () => ({ AppVersion: () => null }))
vi.mock('@/components/app/DiagnosticsSettings', () => ({ DiagnosticsSettings: () => null }))
vi.mock('@/components/app/FieldDefinitionsSettings', () => ({ FieldDefinitionsSettings: () => null }))
vi.mock('@/components/app/GithubConnect', () => ({ GithubConnect: () => null }))
vi.mock('@/components/app/HighlightsSettings', () => ({ HighlightsSettings: () => null }))
vi.mock('@/components/app/LocalProfiles', () => ({ LocalProfiles: () => null }))
vi.mock('@/components/app/LocalProjects', () => ({ LocalProjects: () => null }))
vi.mock('@/components/app/NamingSettings', () => ({ NamingSettings: () => null }))
vi.mock('@/components/app/QuakePaletteSettings', () => ({ QuakePaletteSettings: () => null }))
vi.mock('@/components/app/TaskSettings', () => ({ TaskSettings: () => null }))
vi.mock('@/components/app/ThirdPartyNotices', () => ({ ThirdPartyNotices: () => null }))
vi.mock('@/components/app/ToolsSettings', () => ({ ToolsSettings: () => null }))

import { onProjectsChange } from '@/components/app/projectView'
import { SettingsForm } from '@/components/app/SettingsForm'
import { PrefsProvider } from '@/prefs/PrefsProvider'
import { DEFAULT_PREFS, type Prefs } from '@/prefs/schema'

const saved: Prefs[] = []
const mine = { ...DEFAULT_PREFS, density: 'compact', appearance: { ...DEFAULT_PREFS.appearance, theme: 'dark' } }

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({ matches: false, media, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  // The autosizing text boxes listen for fonts to load; jsdom has no font set.
  Object.defineProperty(document, 'fonts', { configurable: true, value: { addEventListener: () => undefined, removeEventListener: () => undefined } })
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

let root: Root
let host: HTMLElement

beforeEach(async () => {
  saved.length = 0
  routerRefresh.mockReset()
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') saved.push((JSON.parse(String(init.body)) as { preferences: Prefs }).preferences)
    return new Response('{}', { status: 200 })
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(PrefsProvider, { initialPrefs: mine, profileId: '1' } as ComponentProps<typeof PrefsProvider>, createElement(SettingsForm))))
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const textareas = () => [...host.querySelectorAll('textarea')].filter((t) => !t.hasAttribute('aria-hidden'))
const exported = () => JSON.parse(textareas().find((t) => t.readOnly)!.value) as Prefs
const pasteBox = () => textareas().find((t) => !t.readOnly)!
const refusal = () => host.querySelector('[data-testid="import-refused"]')
const confirmBox = () => host.querySelector('[data-testid="reset-confirm"]')
const click = async (name: string) => {
  const b = [...host.querySelectorAll('button')].find((x) => x.textContent?.trim() === name)
  expect(b, `button "${name}"`).toBeTruthy()
  await act(async () => b!.click())
}
const paste = async (text: string) => {
  const box = pasteBox()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const untouched = () => {
  expect(exported().density).toBe('compact')
  expect(exported().appearance.theme).toBe('dark')
  expect(saved, 'nothing is saved').toEqual([])
}

describe('import', () => {
  const refused: [string, string, RegExp][] = [
    ['over 200,000 characters', JSON.stringify({ density: 'spacious', padding: 'x'.repeat(200_001) }), /too long/i],
    ['not JSON', '{"density": "spacious"', /not valid JSON/i],
    ['a list', '[1, 2]', /not GameGrid settings/i],
    ['a bare value', '"compact"', /not GameGrid settings/i],
    ['null', 'null', /not GameGrid settings/i],
    ['an empty object', '{}', /not GameGrid settings/i],
    ['some other JSON', '{"name": "something-else", "version": 2}', /not GameGrid settings/i],
  ]

  it.each(refused)('refuses text that is %s, and changes nothing', async (_what, text, message) => {
    await paste(text)
    await click('Import')
    untouched()
    expect(refusal()?.textContent).toMatch(message)
    expect(refusal()?.textContent).toMatch(/nothing was changed/i)
    expect(pasteBox().value, 'the pasted text stays, to be corrected').toBe(text)
  })

  it('takes valid settings, and clears an earlier refusal', async () => {
    await paste('nonsense')
    await click('Import')
    await paste(`﻿  ${JSON.stringify({ ...mine, density: 'spacious' })}\n`)
    expect(refusal(), 'editing the text clears the refusal').toBeNull()
    const announced = vi.fn()
    const off = onProjectsChange(announced)
    await click('Import')
    off()
    expect(exported().density).toBe('spacious')
    expect(saved.at(-1)?.density).toBe('spacious')
    expect(announced).toHaveBeenCalledTimes(1)
    expect(routerRefresh).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('Imported.')
    expect(pasteBox().value).toBe('')
  })
})

describe('Reset everything', () => {
  it('asks first and changes nothing until confirmed', async () => {
    await click('Reset everything')
    expect(confirmBox()?.getAttribute('role')).toBe('alertdialog')
    untouched()
    await click('Cancel')
    expect(confirmBox()).toBeNull()
    untouched()
  })

  it('resets once confirmed and notifies project listeners plus router refresh', async () => {
    const announced = vi.fn()
    const off = onProjectsChange(announced)
    await click('Reset everything')
    await click('Yes, reset everything')
    off()
    expect(confirmBox()).toBeNull()
    expect(exported().density).toBe(DEFAULT_PREFS.density)
    expect(exported().appearance.theme).toBe(DEFAULT_PREFS.appearance.theme)
    expect(saved).toHaveLength(1)
    expect(announced).toHaveBeenCalledTimes(1)
    expect(routerRefresh).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('All settings reset to defaults.')
  })
})
