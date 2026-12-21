// @vitest-environment jsdom
/**
 * Wave 2D: Settings IA category filter, live search, hash/query auto-routing, honest save/scope copy,
 * heading hierarchy, Credits notice, GithubConnect copy, and QuakePaletteSettings imperative router.refresh().
 */
import { MantineProvider } from '@mantine/core'
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: nav.refresh }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('next/link', () => ({ default: (p: ComponentProps<'a'>) => createElement('a', p) }))

// Lightweight stubs for child settings cards so SettingsForm IA tests stay fast and focused.
vi.mock('@/components/app/AppVersion', () => ({ AppVersion: () => createElement('div', { 'data-testid': 'app-version' }, 'GameGrid 1.3.1') }))
vi.mock('@/components/app/BudgetSettings', () => ({
  BudgetSettings: () => createElement('section', { 'aria-labelledby': 'h-budgets', 'data-testid': 'settings-budgets' }, createElement('h3', { id: 'h-budgets' }, 'Game budgets')),
}))
vi.mock('@/components/app/DiagnosticsSettings', () => ({
  DiagnosticsSettings: () => createElement('section', { 'aria-labelledby': 'h-diag', 'data-testid': 'settings-diagnostics' }, createElement('h3', { id: 'h-diag' }, 'Diagnostics')),
}))
vi.mock('@/components/app/FieldDefinitionsSettings', () => ({
  FieldDefinitionsSettings: () => createElement('section', { 'aria-labelledby': 'h-cf', 'data-testid': 'custom-fields-section' }, createElement('h3', { id: 'h-cf' }, 'Custom fields')),
}))
vi.mock('@/components/app/HighlightsSettings', () => ({
  HighlightsSettings: () => createElement('section', { 'aria-labelledby': 'h-hl', 'data-testid': 'highlights-section' }, createElement('h3', { id: 'h-hl' }, 'Highlights')),
}))
vi.mock('@/components/app/LocalProfiles', () => ({ LocalProfiles: () => createElement('div', { 'data-testid': 'local-profiles' }) }))
vi.mock('@/components/app/LocalProjects', () => ({ LocalProjects: () => createElement('div', { 'data-testid': 'local-projects' }) }))
vi.mock('@/components/app/NamingSettings', () => ({
  NamingSettings: () => createElement('section', { 'aria-labelledby': 'h-naming', 'data-testid': 'settings-naming' }, createElement('h3', { id: 'h-naming' }, 'Naming')),
}))
vi.mock('@/components/app/TaskSettings', () => ({
  TaskSettings: () => createElement('section', { 'aria-labelledby': 'h-tasks', 'data-testid': 'settings-tasks' }, createElement('h3', { id: 'h-tasks' }, 'Tasks')),
}))
vi.mock('@/components/app/TeamLedgerPanel', () => ({
  TeamLedgerPanel: () => createElement('section', { 'aria-labelledby': 'h-ledger', 'data-testid': 'settings-team-ledger' }, createElement('h3', { id: 'h-ledger' }, 'Team ledger')),
}))
vi.mock('@/components/tasks/github/TaskGithubSettings', () => ({
  TaskGithubSettings: () => createElement('div', { 'data-testid': 'task-github-settings' }),
}))
vi.mock('@/components/app/ThirdPartyNotices', () => ({ ThirdPartyNotices: () => createElement('div', { 'data-testid': 'third-party-notices' }) }))
vi.mock('@/components/app/ToolsSettings', () => ({
  ToolsSettings: () => createElement('section', { 'aria-labelledby': 'h-tools', 'data-testid': 'settings-tools' }, createElement('h3', { id: 'h-tools' }, 'My tools')),
}))
vi.mock('@/components/app/GithubClientId', () => ({ GithubClientId: () => createElement('div', { 'data-testid': 'github-client-id' }) }))

const ghStatus = vi.hoisted(() => ({
  status: { available: true, configured: false, signedIn: false, needsSignIn: false, poller: 'not-configured' as const },
}))
vi.mock('@/components/app/useGithubStatus', () => ({
  useGithubStatus: () => ({ status: ghStatus.status, failed: false, reload: vi.fn(async () => ghStatus.status) }),
}))

import { GithubConnect } from '@/components/app/GithubConnect'
import { QuakePaletteSettings } from '@/components/app/QuakePaletteSettings'
import { SettingsForm } from '@/components/app/SettingsForm'
import { PrefsProvider } from '@/prefs/PrefsProvider'
import { DEFAULT_PREFS } from '@/prefs/schema'

const ALL_SECTION_IDS = [
  'h-prof',
  'h-appearance',
  'h-density',
  'h-motion',
  'h-units',
  'h-tools',
  'h-fileBrowser',
  'h-textPreview',
  'h-viewport',
  'h-projects',
  'h-tasks',
  'h-naming',
  'h-budgets',
  'h-quake-palette',
  'h-cf',
  'h-hl',
  'h-gh',
  'h-ledger',
  'h-agents',
  'h-diag',
  'h-vault',
  'h-io',
  'h-setup',
  'h-credits',
] as const

const PROJECT = { id: 3, name: 'Demo', hasFolders: true }

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({
    matches: false,
    media,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  Object.defineProperty(document, 'fonts', { configurable: true, value: { addEventListener: () => undefined, removeEventListener: () => undefined } })
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

let host: HTMLDivElement
let root: Root

const paletteView = {
  project: { id: 3, name: 'Demo' },
  choice: null,
  candidates: [{ fileRecordId: 11, sourceName: 'Art', relPath: 'art/mine.lmp', size: 768, selectable: true }],
  more: false,
  hasFolders: true,
  unchecked: [],
}

beforeEach(() => {
  nav.refresh.mockReset()
  window.history.replaceState(null, '', '/settings')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.startsWith('/quake/palette')) return new Response(JSON.stringify(paletteView), { status: 200 })
      return new Response('{}', { status: 200 })
    }),
  )
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/settings')
})

const mountForm = async () => {
  await act(async () => {
    root.render(
      createElement(
        PrefsProvider,
        { initialPrefs: DEFAULT_PREFS, profileId: '1' } as ComponentProps<typeof PrefsProvider>,
        createElement(SettingsForm, { project: PROJECT }),
      ),
    )
  })
}

const byTestId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const typeInto = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const click = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull()
  await act(async () => el!.click())
}

describe('SettingsForm IA: category filter, live search, hash routing & copy', () => {
  it('defaults to All with all 19 sections (including Quake palette) mounted', async () => {
    await mountForm()
    expect(byTestId('settings-cat-all')?.getAttribute('aria-pressed')).toBe('true')
    for (const id of ALL_SECTION_IDS) {
      expect(document.getElementById(id), `section #${id} should be mounted by default`).not.toBeNull()
    }
    expect(byTestId('settings-quake-palette')).not.toBeNull()
  })

  it('filters sections cleanly by category button and restores all sections on All', async () => {
    await mountForm()

    await click(byTestId('settings-cat-g-you'))
    expect(byTestId('settings-cat-g-you')?.getAttribute('aria-pressed')).toBe('true')
    expect(document.getElementById('h-prof')).not.toBeNull()
    expect(document.getElementById('h-appearance')).not.toBeNull()
    expect(document.getElementById('h-quake-palette')).toBeNull()
    expect(document.getElementById('h-gh')).toBeNull()
    expect(document.getElementById('h-credits')).toBeNull()

    await click(byTestId('settings-cat-g-project'))
    expect(document.getElementById('h-projects')).not.toBeNull()
    expect(document.getElementById('h-quake-palette')).not.toBeNull()
    expect(document.getElementById('h-prof')).toBeNull()

    await click(byTestId('settings-cat-all'))
    expect(byTestId('settings-cat-all')?.getAttribute('aria-pressed')).toBe('true')
    expect(document.getElementById('h-prof')).not.toBeNull()
    expect(document.getElementById('h-quake-palette')).not.toBeNull()
    expect(document.getElementById('h-credits')).not.toBeNull()
  })

  it('filters all 19 sections live by title and keywords, supports empty state and Clear', async () => {
    await mountForm()
    const search = byTestId('settings-search') as HTMLInputElement
    expect(byTestId('settings-search-clear')).toBeNull()

    // Isolate a single category first, then search for a keyword from another category.
    await click(byTestId('settings-cat-g-you'))
    await typeInto(search, 'palette.lmp')
    expect(byTestId('settings-search-clear')).not.toBeNull()
    expect(document.getElementById('h-quake-palette')).not.toBeNull()
    expect(document.getElementById('h-appearance')).toBeNull()
    expect(byTestId('settings-filter-count')?.textContent).toContain('Showing 1 of 24 settings.')

    // Clear button restores all sections.
    await click(byTestId('settings-search-clear'))
    expect(search.value).toBe('')
    expect(byTestId('settings-search-clear')).toBeNull()
    expect(document.getElementById('h-appearance')).not.toBeNull()
    expect(document.getElementById('h-quake-palette')).not.toBeNull()

    await typeInto(search, 'syntax')
    expect(document.getElementById('h-textPreview')).not.toBeNull()
    expect(document.getElementById('h-viewport')).toBeNull()
    await click(byTestId('settings-search-clear'))

    // No-match query shows empty state with Clear filter button.
    await typeInto(search, 'zzzz-no-such-setting')
    expect(byTestId('settings-empty')?.textContent).toContain('No settings match')
    expect(document.getElementById('h-appearance')).toBeNull()
    await click(byTestId('settings-empty-clear'))
    expect(search.value).toBe('')
    expect(document.getElementById('h-appearance')).not.toBeNull()
  })

  it('auto-unlocks incompatible category and search filters on hashchange (#h-quake-palette and #h-tasks)', async () => {
    const scrolled: string[] = []
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.id)
    }
    try {
      await mountForm()

      // Switch to You category so #h-quake-palette is hidden, then navigate to #h-quake-palette.
      await click(byTestId('settings-cat-g-you'))
      expect(document.getElementById('h-quake-palette')).toBeNull()
      window.history.replaceState(null, '', '/settings#h-quake-palette')
      await act(async () => void window.dispatchEvent(new HashChangeEvent('hashchange')))
      expect(document.getElementById('h-quake-palette')).not.toBeNull()
      expect(byTestId('settings-cat-all')?.getAttribute('aria-pressed')).toBe('true')

      // Filter with search query so #h-tasks is hidden, then navigate to #h-tasks.
      const search = byTestId('settings-search') as HTMLInputElement
      await typeInto(search, 'density')
      expect(document.getElementById('h-tasks')).toBeNull()
      window.history.replaceState(null, '', '/settings#h-tasks')
      await act(async () => void window.dispatchEvent(new HashChangeEvent('hashchange')))
      expect(search.value).toBe('')
      expect(document.getElementById('h-tasks')).not.toBeNull()
      expect(scrolled).toContain('h-tasks')
    } finally {
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })

  it('keeps #h-quake-palette accessible on ?palette= deep links', async () => {
    window.history.replaceState(null, '', '/settings?palette=3#h-quake-palette')
    await mountForm()
    expect(document.getElementById('h-quake-palette')).not.toBeNull()
    expect(byTestId('settings-quake-palette')).not.toBeNull()
  })

  it('shows honest save-model copy, scope notes, h2->h3 heading hierarchy, and clean Credits & GithubConnect copy', async () => {
    await mountForm()

    const saveNote = byTestId('settings-save-note')?.textContent ?? ''
    expect(saveNote).not.toContain('Changes apply immediately.')
    expect(saveNote).toMatch(/save automatically/i)
    expect(saveNote).toMatch(/press Save/i)

    expect(byTestId('scope-note-projects')?.textContent).toMatch(/all projects on this machine/i)
    expect(byTestId('scope-note-cf')?.textContent).toMatch(/shared across all projects/i)
    expect(byTestId('scope-note-hl')?.textContent).toMatch(/per profile/i)

    // Group headings are <h2>; inner cards rendered by SettingsForm and QuakePaletteSettings are <h3>.
    expect(document.getElementById('g-you-h')?.tagName).toBe('H2')
    expect(document.getElementById('g-project-h')?.tagName).toBe('H2')
    for (const id of ['h-prof', 'h-appearance', 'h-density', 'h-motion', 'h-units', 'h-fileBrowser', 'h-textPreview', 'h-viewport', 'h-projects', 'h-quake-palette', 'h-gh', 'h-io', 'h-setup', 'h-credits']) {
      expect(document.getElementById(id)?.tagName, `#${id} should be H3`).toBe('H3')
    }

    const credits = byTestId('settings-credits')?.textContent ?? ''
    expect(credits).not.toContain('© the owner')
    expect(credits).toMatch(/trademarks/i)

    // GithubConnect not-configured copy must not leak internal repo paths.
    const ghNotCfg = byTestId('github-not-configured')?.textContent ?? ''
    expect(ghNotCfg).toContain('GitHub sign-in isn’t configured.')
    expect(ghNotCfg).not.toContain('docs/integrations/github-sign-in.md')
  })

  it('calls router.refresh() imperatively when QuakePaletteSettings save completes even if unmounted mid-flight', async () => {
    let resolvePut!: (res: Response) => void
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          return new Promise<Response>((resolve) => {
            resolvePut = resolve
          })
        }
        return Promise.resolve(new Response(JSON.stringify(paletteView), { status: 200 }))
      }),
    )

    await act(async () => {
      root.render(createElement(MantineProvider, { env: 'test' } as ComponentProps<typeof MantineProvider>, createElement(QuakePaletteSettings, { project: PROJECT })))
    })
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))))

    const candidate = host.querySelector<HTMLInputElement>('input[type="radio"][value="11"]')!
    expect(candidate).not.toBeNull()
    await click(candidate)
    const saveBtn = byTestId('quake-palette-save')!
    await act(async () => saveBtn.click())

    // Unmount immediately (as if the user switched Settings category tabs while PUT is in-flight).
    await act(async () => root.unmount())
    expect(nav.refresh).not.toHaveBeenCalled()

    await act(async () => {
      resolvePut(new Response(JSON.stringify({ ...paletteView, choice: { state: 'ok', fileRecordId: 11, sourceName: 'Art', relPath: 'art/mine.lmp' } }), { status: 200 }))
      await new Promise((r) => setTimeout(r, 10))
    })

    expect(nav.refresh).toHaveBeenCalledTimes(1)
  })

  it('GithubConnect renders user guidance without internal docs paths when standalone', async () => {
    await act(async () => {
      root.render(createElement(MantineProvider, { env: 'test' } as ComponentProps<typeof MantineProvider>, createElement(GithubConnect)))
    })
    const text = byTestId('github-not-configured')?.textContent ?? ''
    expect(text).toContain('Device Flow')
    expect(text).not.toContain('docs/integrations')
  })
})
