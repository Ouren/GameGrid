// @vitest-environment jsdom
/**
 * The picker of a project's Quake palette in Settings (docs/engines/quake.md "As built (1b-4)", from
 * the UX design, sections 1 to 3): what it says, what it saves and the races it must not lose. No
 * Next router is mounted here, as in any test that renders a part of Settings. jsdom lays nothing
 * out: scrolling and looks are for the app.
 */
import fs from 'fs'
import path from 'path'
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Next's router, when a test mounts one: without it both hooks behave as outside an app.
const nav = vi.hoisted(() => ({ refresh: null as null | (() => void) }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => (nav.refresh ? new URLSearchParams(window.location.search) : null),
  useRouter: () => {
    if (!nav.refresh) throw new Error('invariant expected app router to be mounted')
    return { refresh: nav.refresh }
  },
}))

import { QuakePaletteSettings } from '@/components/app/QuakePaletteSettings'
import { ARRIVAL_QUIET_MS, candidateLimit, chosenNote, linkedProject, loadedStatus, savedStatus, saveBlock, viewOf } from '@/components/app/quakePaletteView'
import type { PaletteCandidate, PaletteChoiceView, PaletteView } from '@/preview/quakePaletteHttp'

const file = (fileRecordId: number, relPath: string, more: Partial<PaletteCandidate> = {}): PaletteCandidate => ({ fileRecordId, sourceName: 'Art', relPath, size: 768, selectable: true, ...more })
const viewFor = (more: Partial<PaletteView> = {}): PaletteView => ({ project: { id: 3, name: 'Demo' }, choice: null, candidates: [file(11, 'art/mine.lmp')], more: false, hasFolders: true, unchecked: [], ...more })
const chosen = (id = 11, relPath = 'art/mine.lmp'): PaletteChoiceView => ({ state: 'ok', fileRecordId: id, sourceName: 'Art', relPath })
const broken = (reason: Extract<PaletteChoiceView, { state: 'unusable' }>['reason'], more: Record<string, unknown> = {}): PaletteChoiceView => ({ state: 'unusable', reason, ...more })
const named = { sourceName: 'Art', relPath: 'art/mine.lmp' }
const TAIL = ' Previews use the automatic search instead. To clear this, choose Automatic or another file and save.'

describe('what the picker works out', () => {
  it('takes a linked project from digits only', () => {
    expect(linkedProject('9')).toBe(9)
    for (const bad of [null, '', '0', '-1', '1.5', 'abc', '9&x', ' 9', '1'.repeat(16)]) expect(linkedProject(bad), String(bad)).toBeNull()
  })

  it('refuses a reply that is not a palette list', () => {
    expect(viewOf(viewFor())).toEqual(viewFor())
    for (const bad of [null, 'x', {}, { error: 'no' }, { ...viewFor(), candidates: null }, { ...viewFor(), project: null }, { ...viewFor(), unchecked: undefined }]) expect(viewOf(bad)).toBeNull()
  })

  it('says why Save does nothing', () => {
    expect(saveBlock(viewFor(), null)).toBe('Choose an option first')
    expect(saveBlock(viewFor(), 'auto')).toBe('This is already the saved choice')
    expect(saveBlock(viewFor(), 11)).toBeNull()
    expect(saveBlock(viewFor({ choice: chosen() }), 11)).toBe('This is already the saved choice')
    expect(saveBlock(viewFor({ choice: chosen() }), 'auto')).toBeNull()
    // A saved choice that does not work can be saved again.
    expect(saveBlock(viewFor({ choice: broken('changed', named) }), 11)).toBeNull()
    expect(saveBlock(viewFor({ choice: broken('missing') }), 'auto')).toBeNull()
  })

  it('counts the files that can be used', () => {
    expect(loadedStatus(viewFor())).toBe('1 palette file can be used.')
    expect(loadedStatus(viewFor({ candidates: [file(1, 'a'), file(2, 'b'), file(3, 'c', { size: 9, selectable: false })] }))).toBe('2 palette files can be used.')
    expect(loadedStatus(viewFor({ candidates: [] }))).toBe('No palette file found.')
    // One was found; it is only the wrong size.
    expect(loadedStatus(viewFor({ candidates: [file(3, 'palette.lmp', { size: 9, selectable: false })] }))).toBe('No listed palette file can be used.')
    expect(loadedStatus(viewFor({ candidates: [file(1, 'a'), file(2, 'b')], more: true }))).toBe('2 listed palette files can be used.')
    // "None found" never goes out without saying that a folder was not looked at.
    expect(loadedStatus(viewFor({ candidates: [], unchecked: [{ name: 'Far', why: 'offline' }] }))).toBe('No palette file found. Some folders could not be checked.')
    expect(loadedStatus(viewFor({ choice: broken('missing') }))).toBe('1 palette file can be used. The chosen palette still cannot be used.')
    expect(loadedStatus(viewFor({ choice: broken('unknown') }))).toBe('1 palette file can be used. The chosen palette could not be checked.')
  })

  it('says what was saved, from the answer', () => {
    expect(savedStatus(viewFor({ choice: chosen() }))).toBe('Saved. art/mine.lmp is now used for Demo. Open or reload a preview to see it.')
    expect(savedStatus(viewFor())).toBe('Saved. Demo now uses the automatic search.')
    expect(savedStatus(viewFor({ choice: broken('changed', named) }))).toBe('Saved. The chosen palette still cannot be used.')
  })

  it.each([
    ['missing', named, 'art/mine.lmp (Art): the file is no longer there.'],
    ['offline', named, 'art/mine.lmp (Art): its folder cannot be reached.'],
    ['changed', named, 'art/mine.lmp (Art): the file has changed since you chose it. Choose it again to use the new version.'],
    ['wrong-size', { ...named, size: 1024 }, 'art/mine.lmp (Art): it is 1,024 bytes, not 768.'],
    ['wrong-size', { ...named, size: 1 }, 'art/mine.lmp (Art): it is 1 byte, not 768.'],
    ['invalid', named, 'art/mine.lmp (Art): it cannot be used as a palette.'],
    ['invalid', {}, 'The saved choice could not be read.'],
    ['not-in-project', {}, 'Its folder is no longer in Demo.'],
    ['missing', {}, 'The file is no longer there.'],
  ] as const)('explains a chosen palette that cannot be used (%s)', (reason, more, words) => {
    expect(chosenNote(viewFor({ choice: broken(reason, more) }))).toBe(`The chosen palette cannot be used. ${words}${TAIL}`)
  })

  it('does not ask for a file that is not listed to be chosen again', () => {
    expect(chosenNote(viewFor({ choice: broken('changed', named), candidates: [] }))).toBe(`The chosen palette cannot be used. art/mine.lmp (Art): the file has changed since you chose it.${TAIL}`)
  })

  it('does not call a palette that could not be checked unusable, and gives no advice that needs radios without any', () => {
    expect(chosenNote(viewFor({ choice: broken('unknown', named) }))).toBe(
      'The chosen palette could not be checked. art/mine.lmp (Art). A preview that cannot check it uses the automatic search instead. Use Reload to try again, or choose Automatic or another file and save.',
    )
    expect(chosenNote(viewFor({ choice: broken('not-in-project'), hasFolders: false }))).toBe('The chosen palette cannot be used. Its folder is no longer in Demo.')
    expect(chosenNote(viewFor({ choice: chosen() }))).toBeNull()
    expect(chosenNote(viewFor())).toBeNull()
  })

  it('says when the list is cut, also with the saved choice from past the cut', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => file(i + 1, `p/${i}.lmp`))
    expect(candidateLimit(viewFor())).toBeNull()
    expect(candidateLimit(viewFor({ more: true, candidates: many(200) }))).toBe('Only the first 200 palette files are listed.')
    expect(candidateLimit(viewFor({ more: true, candidates: many(201) }))).toBe('Only the first 200 palette files and the saved choice are listed.')
  })
})

// ------------------------------------------------------------------ the section

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>
let route: Route
const calls: { url: string; method: string; body: unknown }[] = []
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({ matches: false, media, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

let root: Root
let mounted = false
const errors: unknown[][] = []
beforeEach(() => {
  calls.length = 0
  errors.length = 0
  window.history.replaceState(null, '', '/settings')
  route = () => json(viewFor())
  vi.stubGlobal('fetch', (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return route(String(url), init)
  }) as typeof fetch)
  vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(args))
  const box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
  mounted = true
})
const unmount = async () => {
  if (mounted) await act(async () => root.unmount())
  mounted = false
}
afterEach(async () => {
  await unmount()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const tick = (ms = 5) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
const DEMO = { id: 3, name: 'Demo' }
const element = (project: { id: number; name: string }) =>
  React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, React.createElement(QuakePaletteSettings, { project }))
const show = async (project: { id: number; name: string } = DEMO) => {
  await act(async () => root.render(element(project)))
  await tick()
}
const q = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const section = () => q('[data-testid="settings-quake-palette"]')
const text = () => section().textContent ?? ''
const button = (name: string) => [...section().querySelectorAll('button')].find((b) => b.textContent === name)!
const save = () => q<HTMLButtonElement>('[data-testid="quake-palette-save"]')
const reload = () => q<HTMLButtonElement>('[data-testid="quake-palette-reload"]')
const radios = () => [...section().querySelectorAll<HTMLInputElement>('input[type="radio"]')]
const radio = (value: string) => radios().find((r) => r.value === value)!
const checked = () => radios().filter((r) => r.checked).map((r) => r.value)
const status = () => section().querySelectorAll('[role="status"]')
const said = () => status()[0]!.textContent
const alerts = () => [...section().querySelectorAll('[role="alert"]')].map((a) => a.textContent)
const click = async (el: Element) => {
  await act(async () => void (el as HTMLElement).click())
  await tick()
}
const describedBy = (el: Element) =>
  (el.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')
const puts = () => calls.filter((c) => c.method === 'PUT')
/** A reply that arrives when the test says so. */
function later() {
  let give!: (response: Response) => void
  const promise = new Promise<Response>((r) => (give = r))
  return { promise, give: async (response: Response) => (await act(async () => give(response)), tick()) }
}

describe('Settings > Quake palette', () => {
  it('shows the current project’s choice, its candidates and why Save does nothing yet', async () => {
    route = () =>
      json(viewFor({ candidates: [file(11, 'art/mine.lmp'), file(12, 'addons/x/palette.lmp', { addon: true, sourceName: 'Game' }), file(13, 'old/palette.lmp', { size: 10, selectable: false })] }))
    await show()
    expect(calls).toEqual([{ url: '/quake/palette?project=3', method: 'GET', body: undefined }])
    expect(section().getAttribute('aria-labelledby')).toBe('h-quake-palette')
    const heading = document.getElementById('h-quake-palette')!
    expect([heading.textContent, heading.getAttribute('tabindex')]).toEqual(['Quake palette', '-1'])
    expect(text()).toContain('For the project Demo. Applies to .map and .wad files in Demo’s folders.')
    expect(text()).toContain(
      'A palette is the game’s table of 256 colours. Quake’s WAD2 textures need it. In Quake it is gfx/palette.lmp, usually packed inside id1/pak0.pak. GameGrid can’t read .pak files yet: extract that file with a PAK tool.',
    )
    expect(q('legend').textContent).toBe('Palette')
    expect(radios().map((r) => r.value)).toEqual(['auto', '11', '12'])
    expect(checked()).toEqual(['auto'])
    expect(describedBy(radio('auto'))).toBe('Looks for a 768-byte gfx/palette.lmp or palette.lmp in each file’s folder and up to 4 folders above, in the same folder source. Folders named addons are skipped.')
    expect(radio('11').labels![0]!.textContent).toBe('art/mine.lmp')
    expect(describedBy(radio('11'))).toBe('Art')
    expect(describedBy(radio('12'))).toContain('in an addons folder (may come with a Godot add-on)')
    expect(text()).toContain('A palette in another folder source is used only if you choose it here.')
    expect(text()).toContain('Cannot be used')
    expect(text()).toContain('old/palette.lmp (Art): 10 bytes; a palette must be exactly 768.')
    expect(save().textContent).toBe('Save palette choice')
    expect(save().getAttribute('aria-disabled')).toBe('true')
    expect(save().disabled).toBe(false)
    expect(describedBy(save())).toBe('This is already the saved choice')
    expect(reload().textContent).toBe('Reload')
    expect(status()).toHaveLength(1)
    expect(said()).toBe('2 palette files can be used.')
    expect(alerts()).toEqual([])
    expect(section().querySelector('[role="note"]')).toBeNull()
    await click(save())
    expect(puts()).toEqual([])
  })

  it('mounts the one status region empty, then fills it', async () => {
    const reply = later()
    route = () => reply.promise
    const seen: string[] = []
    const watch = new MutationObserver(() => {
      const node = document.querySelector('[data-testid="quake-palette-status"]')
      if (node && seen.at(-1) !== node.textContent) seen.push(node.textContent ?? '')
    })
    watch.observe(document.body, { subtree: true, childList: true, characterData: true })
    await act(async () => root.render(element(DEMO)))
    await tick()
    expect(seen[0]).toBe('')
    expect(said()).toBe('Looking for palette files…')
    expect(radios()).toEqual([])
    expect(reload().getAttribute('aria-disabled')).toBe('true')
    await reply.give(json(viewFor()))
    expect(said()).toBe('1 palette file can be used.')
    expect(reload().getAttribute('aria-disabled')).toBeNull()
    watch.disconnect()
  })

  it('saves only with the button, once for a double click, and says what is now used', async () => {
    await show()
    await click(radio('11'))
    expect(puts()).toEqual([])
    expect(said()).toBe('')
    expect(save().getAttribute('aria-disabled')).toBeNull()
    expect(save().getAttribute('aria-describedby')).toBeNull()
    const reply = later()
    route = () => reply.promise
    await act(async () => {
      save().click()
      save().click()
    })
    await tick()
    expect(save().textContent).toBe('Saving…')
    expect(save().getAttribute('aria-disabled')).toBe('true')
    await click(save())
    await click(reload())
    expect(calls.slice(1)).toEqual([{ url: '/quake/palette?project=3', method: 'PUT', body: { fileRecordId: 11 } }])
    await reply.give(json(viewFor({ choice: chosen() })))
    expect(said()).toBe('Saved. art/mine.lmp is now used for Demo. Open or reload a preview to see it.')
    expect(checked()).toEqual(['11'])
    expect(describedBy(save())).toBe('This is already the saved choice')

    // A changed selection clears the old word of success.
    route = () => json(viewFor())
    await click(radio('auto'))
    expect(said()).toBe('')
    await click(save())
    expect(puts().at(-1)!.body).toEqual({ fileRecordId: null })
    expect(said()).toBe('Saved. Demo now uses the automatic search.')
  })

  it('shows the server’s sentence for a failed save, keeps the selection, and clears it on a change', async () => {
    await show()
    await click(radio('11'))
    route = () => json({ error: 'that file is no longer there; rescan its folder' }, 404)
    await click(save())
    expect(alerts()).toEqual(['that file is no longer there; rescan its folder'])
    expect(save().compareDocumentPosition(section().querySelector('[role="alert"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(checked()).toEqual(['11'])
    expect(said()).toBe('')
    expect(save().getAttribute('aria-disabled')).toBeNull()
    await click(radio('auto'))
    expect(alerts()).toEqual([])

    await click(radio('11'))
    for (const failure of [() => new Response('<html>', { status: 500 }), () => json({ fine: true }), () => Promise.reject(new Error('offline'))]) {
      route = failure
      await click(save())
      expect(alerts()).toEqual(['Could not save.'])
      expect(checked()).toEqual(['11'])
    }
  })

  it('says that it could not look, and Reload tries again', async () => {
    route = () => json({ error: 'something went wrong' }, 500)
    await show()
    expect(alerts()).toEqual(['Could not look for palette files. Use Reload to try again.'])
    expect(radios()).toEqual([])
    expect(said()).toBe('')
    route = () => json(viewFor())
    await click(reload())
    expect(alerts()).toEqual([])
    expect(said()).toBe('1 palette file can be used.')
  })

  it('keeps an unsaved selection over a Reload while it is listed, and drops it when it is not', async () => {
    const two = viewFor({ candidates: [file(11, 'art/mine.lmp'), file(12, 'art/other.lmp')] })
    route = () => json(two)
    await show()
    await click(radio('12'))
    const reply = later()
    route = () => reply.promise
    await click(reload())
    // While busy the radios stay, and another Reload is ignored.
    expect(checked()).toEqual(['12'])
    expect(reload().getAttribute('aria-disabled')).toBe('true')
    expect(said()).toBe('Looking for palette files…')
    await click(reload())
    expect(calls).toHaveLength(2)
    await reply.give(json(two))
    expect(checked()).toEqual(['12'])
    // A failed Reload keeps the list and the selection too.
    route = () => json({}, 500)
    await click(reload())
    expect(checked()).toEqual(['12'])
    expect(alerts()).toEqual(['Could not look for palette files. Use Reload to try again.'])
    route = () => json(viewFor())
    await click(reload())
    expect(checked()).toEqual(['auto'])
    // Back in the list, it is not selected again by itself.
    route = () => json(two)
    await click(reload())
    expect(checked()).toEqual(['auto'])
  })

  it('keeps a note on a chosen palette that cannot be used, with no radio checked', async () => {
    route = () => json(viewFor({ choice: broken('changed', named) }))
    await show()
    const note = section().querySelector('[role="note"]')!
    expect(note.textContent).toBe(`The chosen palette cannot be used. art/mine.lmp (Art): the file has changed since you chose it. Choose it again to use the new version.${TAIL}`)
    expect(q('fieldset').getAttribute('aria-describedby')).toBe(note.id)
    expect(checked()).toEqual([])
    expect(describedBy(save())).toBe('Choose an option first')
    expect(said()).toBe('1 palette file can be used. The chosen palette still cannot be used.')
    await click(radio('11'))
    // Persistent: it goes only when a save has replaced the choice.
    expect(section().querySelector('[role="note"]')).not.toBeNull()
    expect(save().getAttribute('aria-disabled')).toBeNull()
    route = () => json(viewFor({ choice: chosen() }))
    await click(save())
    expect(section().querySelector('[role="note"]')).toBeNull()
    expect(q('fieldset').getAttribute('aria-describedby')).toBeNull()
  })

  it('says that a project without folders has none, with no radios', async () => {
    route = () => json(viewFor({ hasFolders: false, candidates: [] }))
    await show()
    expect(text()).toContain('Demo has no folders yet. Add one, or choose Demo for one, on the Sources page. A folder belongs to one project, so choosing Demo for a folder takes it out of its old project.')
    expect(text()).not.toContain('New folders join')
    expect([...section().querySelectorAll('a')].map((a) => a.getAttribute('href'))).toContain('/sources')
    expect(radios()).toEqual([])
    expect(save()).toBeNull()
    expect(text()).not.toContain('No palette file was found')
  })

  it('says how to add a palette when none is listed, and names folders that were not checked', async () => {
    route = () => json(viewFor({ candidates: [], unchecked: [{ name: 'Far', why: 'offline' }, { name: 'Big', why: 'scanning' }, { name: 'Odd', why: 'error' }] }))
    await show()
    expect(radios().map((r) => r.value)).toEqual(['auto'])
    expect(text()).toContain(
      'No palette file was found in Demo’s indexed folders. Put the extracted palette.lmp in a folder of its own and add that folder to Demo on the Sources page. When the folder has finished scanning, press Reload, select the file, and press Save palette choice. Files your ignore rules or .gitignore leave out are not listed.',
    )
    expect(text()).toContain('Some folders could not be checked: Far (cannot be reached), Big (still being indexed), Odd (failed). See the Sources page, then press Reload.')
    expect(said()).toBe('No palette file found. Some folders could not be checked.')
  })

  it('names unchecked folders beside a partial list too, and gives no how-to when only unusable files are listed', async () => {
    route = () => json(viewFor({ candidates: [file(13, 'palette.lmp', { size: 10, selectable: false })], unchecked: [{ name: 'Far', why: 'offline' }] }))
    await show()
    expect(text()).toContain('Some folders could not be checked: Far (cannot be reached).')
    expect(text()).not.toContain('No palette file was found')
  })

  it('shows names and paths as text, with control characters replaced', async () => {
    route = () => json(viewFor({ project: { id: 3, name: '<img src=x>\u0007' }, candidates: [file(11, '<b>a\u0007b</b>.lmp', { sourceName: '<i>s\u0007</i>' })] }))
    await show({ id: 3, name: '<img src=x>\u0007' })
    expect(section().querySelector('img, b, i')).toBeNull()
    expect(text()).toContain('<b>a b</b>.lmp')
    expect(text()).toContain('<i>s </i>')
    expect(text()).not.toContain('\u0007')
  })
})

describe('the project of a preview’s link', () => {
  const OTHER = { id: 9, name: 'Other' }
  const byProject: Route = (url) => {
    const id = Number(new URL(url, 'http://x').searchParams.get('project'))
    if (id === 9) return json(viewFor({ project: OTHER, candidates: [file(91, 'theirs.lmp')] }))
    if (id === 3) return json(viewFor())
    if (id === 4) return json(viewFor({ project: { id: 4, name: 'Fourth' }, candidates: [] }))
    return json({ error: 'no such project' }, 404)
  }
  const SHOWING = 'Showing Other, from your link. Your current project is Demo; the other sections use it.'
  const at = (query: string) => window.history.replaceState(null, '', `/settings${query}#h-quake-palette`)

  it('shows that project, says so, and can go back to the current one', async () => {
    at('?palette=9')
    route = byProject
    await show()
    expect(calls.map((c) => c.url)).toEqual(['/quake/palette?project=9'])
    expect(text()).toContain('For the project Other. Applies to .map and .wad files in Other’s folders.')
    expect(text()).toContain(SHOWING)
    await click(button('Show the palette for Demo'))
    expect(window.location.search).toBe('')
    expect(window.location.hash).toBe('#h-quake-palette')
    expect(calls.at(-1)!.url).toBe('/quake/palette?project=3')
    expect(text()).not.toContain('from your link')
    expect(text()).toContain('For the project Demo.')
    expect(said()).toBe('Now showing the palette for Demo. 1 palette file can be used.')
    expect(document.activeElement).toBe(document.getElementById('h-quake-palette'))
    await click(reload())
    expect(said()).toBe('1 palette file can be used.')
  })

  it('ends every sentence about adding a folder with the project that new folders join', async () => {
    const JOIN = 'New folders join Demo; after adding it, set its Project to Other.'
    at('?palette=9')
    route = () => json(viewFor({ project: OTHER, candidates: [] }))
    await show()
    expect(text()).toContain(`add that folder to Other on the Sources page. ${JOIN} When the folder has finished scanning`)
    route = () => json(viewFor({ project: OTHER, candidates: [], hasFolders: false }))
    await click(reload())
    expect(text()).toContain(`Add one, or choose Other for one, on the Sources page. ${JOIN}`)
  })

  it('saves for the linked project, which the section shows', async () => {
    at('?palette=9')
    route = byProject
    await show()
    await click(radio('91'))
    await click(save())
    expect(puts()).toEqual([{ url: '/quake/palette?project=9', method: 'PUT', body: { fileRecordId: 91 } }])
  })

  it.each(['?palette=abc', '?palette=0', '?palette=3%20OR%201'])('means the current project for a bad id (%s)', async (query) => {
    at(query)
    route = byProject
    await show()
    expect(calls.map((c) => c.url)).toEqual(['/quake/palette?project=3'])
    expect(text()).not.toContain('from your link')
  })

  it('means the current project for an unknown id', async () => {
    at('?palette=777')
    route = byProject
    await show()
    await tick()
    expect(calls.map((c) => c.url)).toEqual(['/quake/palette?project=777', '/quake/palette?project=3'])
    expect(text()).toContain('For the project Demo.')
    expect(text()).not.toContain('from your link')
    expect(alerts()).toEqual([])
    expect(window.location.search).toBe('')
  })

  it('drops the parameter when the current project is changed, and ignores the old reply', async () => {
    at('?palette=9')
    const old = later()
    route = (url) => (url.endsWith('=9') ? old.promise : byProject(url))
    await show()
    await show({ id: 4, name: 'Fourth' })
    expect(window.location.search).toBe('')
    expect(text()).toContain('For the project Fourth.')
    await old.give(json(viewFor({ project: OTHER, candidates: [file(91, 'theirs.lmp')] })))
    expect(text()).not.toContain('Other')
    expect(text()).not.toContain('theirs.lmp')
    expect(calls.map((c) => c.url)).toEqual(['/quake/palette?project=9', '/quake/palette?project=4'])
  })

  it('never lets a save that answers late speak for another project', async () => {
    route = byProject
    await show()
    await click(radio('11'))
    const reply = later()
    route = (url, init) => (init?.method === 'PUT' ? reply.promise : byProject(url))
    await click(save())
    await show({ id: 4, name: 'Fourth' })
    expect(save().textContent).toBe('Save palette choice')
    await reply.give(json(viewFor({ choice: chosen() })))
    expect(puts().map((c) => c.url)).toEqual(['/quake/palette?project=3'])
    expect(text()).toContain('For the project Fourth.')
    expect(said()).toBe('No palette file found.')
    expect(radios().map((r) => r.value)).toEqual(['auto'])
    // And the new project can still save: the save that was left behind holds nothing up.
    const four = { id: 4, name: 'Fourth' }
    route = () => json(viewFor({ project: four, candidates: [file(41, 'four.lmp')] }))
    await click(reload())
    await click(radio('41'))
    route = () => json(viewFor({ project: four, choice: chosen(41, 'four.lmp'), candidates: [file(41, 'four.lmp')] }))
    await click(save())
    expect(puts().map((c) => c.url)).toEqual(['/quake/palette?project=3', '/quake/palette?project=4'])
    expect(said()).toContain('four.lmp is now used for Fourth.')
  })

  it('lets go of a load when it goes away, and touches nothing when the reply comes', async () => {
    at('?palette=9')
    const reply = later()
    const signals: AbortSignal[] = []
    route = (_url, init) => {
      if (init?.signal) signals.push(init.signal)
      return reply.promise
    }
    await show()
    await unmount()
    expect(signals.map((s) => s.aborted)).toEqual([true])
    const replaced = vi.spyOn(window.history, 'replaceState')
    await reply.give(json({ error: 'no such project' }, 404))
    expect(replaced).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
    expect(errors).toEqual([])
  })

  it('keeps a radio picked while saving, the one saved before included', async () => {
    await show()
    await click(radio('11'))
    const reply = later()
    route = (_url, init) => (init?.method === 'PUT' ? reply.promise : json(viewFor()))
    await click(save())
    await click(radio('auto'))
    await reply.give(json(viewFor({ choice: chosen() })))
    expect(checked()).toEqual(['auto'])
    expect(save().getAttribute('aria-disabled')).toBeNull()
  })

  it('does not save while the list is being looked up again', async () => {
    await show()
    await click(radio('11'))
    const reply = later()
    route = () => reply.promise
    await click(reload())
    expect(save().getAttribute('aria-disabled')).toBe('true')
    await click(save())
    expect(puts()).toEqual([])
    await reply.give(json(viewFor()))
    expect(said()).toBe('1 palette file can be used.')
    expect(checked()).toEqual(['11'])
    expect(save().getAttribute('aria-disabled')).toBeNull()
  })

  it('looks again when a save that was left behind turns out to be for the project shown again', async () => {
    route = byProject
    await show()
    await click(radio('11'))
    const reply = later()
    route = (url, init) => (init?.method === 'PUT' ? reply.promise : byProject(url))
    await click(save())
    await show({ id: 4, name: 'Fourth' })
    await show()
    expect(checked()).toEqual(['auto'])
    // The save ends only now; the list loaded on the way back is older than it.
    route = () => json(viewFor({ choice: chosen() }))
    await reply.give(json(viewFor({ choice: chosen() })))
    await tick()
    expect(checked()).toEqual(['11'])
    expect(calls.at(-1)).toMatchObject({ url: '/quake/palette?project=3', method: 'GET' })
  })

  describe('the list that scrolls', () => {
    const ROW = 60
    const HIGH = 320
    const tops = new WeakMap<Element, number>()
    const restore: (() => void)[] = []
    const patch = (name: string, descriptor: PropertyDescriptor) => {
      const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...descriptor })
      restore.push(() => (before ? void Object.defineProperty(HTMLElement.prototype, name, before) : void delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]))
    }
    const list = () => q('[data-testid="quake-palette-list"]')
    /** Where a radio's row is, in the list's own box, after the list's scrolling. */
    const rowTop = (value: string) => radios().findIndex((r) => r.value === value) * ROW - list().scrollTop
    const visible = (value: string) => rowTop(value) >= 0 && rowTop(value) + ROW <= HIGH
    const intoView = vi.fn()

    beforeEach(() => {
      // jsdom lays nothing out: rows of 60 in a box of 320.
      patch('scrollTop', {
        get(this: Element) {
          return tops.get(this) ?? 0
        },
        set(this: Element, v: number) {
          tops.set(this, v)
        },
      })
      patch('clientHeight', { get: () => HIGH })
      patch('scrollIntoView', { value: intoView, writable: true })
      patch('getBoundingClientRect', {
        writable: true,
        value(this: HTMLElement) {
          const box = this.closest('[data-testid="quake-palette-list"]')
          const row = this.closest('[data-palette-row]')
          if (!box || !row) return new DOMRect(0, 0, 500, HIGH)
          const index = [...box.querySelectorAll('[data-palette-row]')].indexOf(row)
          return new DOMRect(0, index * ROW - (tops.get(box) ?? 0), 500, ROW)
        },
      })
      intoView.mockClear()
    })
    afterEach(() => {
      while (restore.length) restore.pop()!()
    })

    const many = Array.from({ length: 11 }, (_, i) => file(20 + i, `mod_${i}/gfx/palette.lmp`))
    const fourth = { id: 4, name: 'Fourth' }

    it('shows the saved choice after a load, by scrolling the list and nothing else', async () => {
      route = () => json(viewFor({ candidates: many, choice: chosen(28, 'mod_8/gfx/palette.lmp') }))
      const focused = document.activeElement
      await show()
      expect(checked()).toEqual(['28'])
      expect(visible('28'), `row at ${rowTop('28')}`).toBe(true)
      expect(intoView).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(focused)
    })

    it('does so again after a Reload and for another project, and leaves a row that is in sight', async () => {
      route = () => json(viewFor({ candidates: many, choice: chosen(28, 'mod_8/gfx/palette.lmp') }))
      await show()
      list().scrollTop = 0
      await click(reload())
      expect(visible('28')).toBe(true)
      route = () => json(viewFor({ project: fourth, candidates: many, choice: chosen(30, 'mod_10/gfx/palette.lmp') }))
      await show(fourth)
      expect(visible('30')).toBe(true)
      route = () => json(viewFor({ project: fourth, candidates: many, choice: chosen(20, 'mod_0/gfx/palette.lmp') }))
      await click(reload())
      expect(visible('20')).toBe(true)
      const at = list().scrollTop
      await click(reload())
      expect(list().scrollTop).toBe(at)
    })
  })

  it('has Next forget the pages it keeps after a save, so that Back shows no old colours', async () => {
    const refresh = vi.fn()
    nav.refresh = refresh
    try {
      await show()
      await click(radio('11'))
      route = (_url, init) => (init?.method === 'PUT' ? json({ error: 'no' }, 409) : json(viewFor()))
      await click(save())
      expect(refresh, 'nothing changed').not.toHaveBeenCalled()
      route = (_url, init) => (init?.method === 'PUT' ? json(viewFor({ choice: chosen() })) : json(viewFor()))
      await click(save())
      expect(refresh).toHaveBeenCalledTimes(1)
      await click(radio('auto'))
      route = () => json(viewFor())
      await click(save())
      expect(refresh).toHaveBeenCalledTimes(2)
    } finally {
      nav.refresh = null
    }
  })
})

describe('arriving from a link', () => {
  const arrive = async (act_: () => void = () => undefined) => {
    window.history.replaceState(null, '', '/settings#h-quake-palette')
    await show()
    act_()
    await tick(ARRIVAL_QUIET_MS + 400)
  }
  const heading = () => document.getElementById('h-quake-palette')!

  it('scrolls to the heading and focuses it once the page above has settled, once', async () => {
    const scrolled: unknown[] = []
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.id)
    }
    await arrive()
    expect(document.activeElement).toBe(heading())
    expect(scrolled).toEqual(['h-quake-palette'])
    heading().blur()
    await show({ id: 4, name: 'Fourth' })
    await tick(ARRIVAL_QUIET_MS + 400)
    expect(scrolled).toEqual(['h-quake-palette'])
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })

  it.each(['keydown', 'pointerdown', 'wheel', 'touchstart'])('does not move a user who got there first (%s)', async (type) => {
    await arrive(() => void window.dispatchEvent(new Event(type)))
    expect(document.activeElement).not.toBe(heading())
  })

  it('leaves the page alone without the anchor', async () => {
    await show()
    await tick(ARRIVAL_QUIET_MS + 400)
    expect(document.activeElement).not.toBe(heading())
  })
})

describe('where it is mounted', () => {
  it('stands after Naming, with its jump link there too', () => {
    const form = fs.readFileSync(path.resolve('src/components/app/SettingsForm.tsx'), 'utf8')
    expect(form).toMatch(/\['h-naming', 'Naming'\],(?:\s*\['h-budgets', 'Game budgets'\],)?\s*\['h-quake-palette', 'Quake palette'\],/)
    expect(form).toMatch(/<NamingSettings [^\n]*[\s\S]*?<BudgetSettings [^\n]*[\s\S]*?<QuakePaletteSettings project=\{project\} \/>/)
  })
})
