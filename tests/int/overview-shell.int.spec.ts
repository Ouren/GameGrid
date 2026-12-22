// @vitest-environment jsdom
/**
 * Wave 1D unit checks:
 * - Action-first Overview hierarchy, unified card surfaces, source:is: links, .gg-num columns, tightened hints
 * - Global shell: ProjectSelector in .gg-proj-slot above nav groups, distinct Review/Readiness icons,
 *   1-click theme cycle (shell-theme-toggle), calm prefs saveError indicator (prefs-save-error), removed tagline
 * - CSS upgrades: .gg-taskpage container query, .gg-proj-slot min-height, clickable a.gg-tile hover/focus
 * - Milestones quiet copy on /milestones and /milestones/[id]
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const prefsState = {
  theme: 'light' as 'light' | 'dark' | 'system',
  saveError: false,
}
const setPref = vi.fn((section: string, value: Record<string, unknown>) => {
  if (section === 'appearance' && typeof value?.theme === 'string') {
    prefsState.theme = value.theme as 'light' | 'dark' | 'system'
  }
})
const syncCurrentProject = vi.fn()
const listProjects = vi.fn()
const selectProject = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/prefs/PrefsProvider', () => ({
  usePrefs: () => ({
    prefs: {
      appearance: { theme: prefsState.theme },
      diagnostics: { debugLogging: false },
      currentProject: 1,
      motion: 'system',
      layout: {
        sidebar: { size: 18, collapsed: false },
        tree: { size: 22, collapsed: false },
        meta: { size: 26, collapsed: false },
        aside: { size: 28, collapsed: false },
      },
    },
    ready: true,
    profileId: '1',
    saveError: prefsState.saveError,
    set: setPref,
    syncCurrentProject,
    reset: () => {},
    replaceAll: () => {},
    setColumns: () => {},
  }),
}))
vi.mock('@/components/app/projectSelectActions', () => ({
  listProjects: () => listProjects(),
  selectProject: (...args: unknown[]) => selectProject(...args),
}))
vi.mock('@/components/app/profileApi', () => ({
  alreadyPicked: () => true,
  createProfile: vi.fn(),
  loadProfiles: vi.fn(async () => ({ current: { id: 1, name: 'Default' }, profiles: [{ id: 1, name: 'Default' }] })),
  markPicked: () => {},
  onProfileChange: () => () => {},
  switchProfile: vi.fn(),
}))
vi.mock('@/components/app/SplitPane', () => ({
  SplitPane: ({ sideChildren, children }: { sideChildren: React.ReactNode; children: React.ReactNode }) =>
    React.createElement('div', { 'data-testid': 'split-pane' }, sideChildren, children),
  useLayoutShortcuts: () => {},
}))
vi.mock('@/components/app/runtimeActivity', () => ({
  useShellPauseGuard: () => {},
  useUserActivity: () => {},
  useModalPause: () => {},
}))

import { AppFrame } from '@/components/app/AppFrame'
import { HealthSummary } from '@/components/app/HealthSummary'
import { OverviewActionPanels } from '@/components/app/OverviewActionPanels'
import { ProjectSelector } from '@/components/app/ProjectSelector'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as never
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  prefsState.theme = 'light'
  prefsState.saveError = false
  setPref.mockClear()
  syncCurrentProject.mockClear()
  listProjects.mockReset()
  listProjects.mockResolvedValue({ projects: [{ id: 1, name: 'My project' }], current: 1 })
  selectProject.mockReset()
  selectProject.mockResolvedValue({ ok: true, id: 1 })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const mount = (node: React.ReactElement) =>
  act(async () => {
    root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, node))
  })
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe('Action-First Overview', () => {
  it('places actionable panels above overview-table, links sources via source:is:, uses gg-num, and preserves lazy imports', () => {
    const src = read('src/app/(frontend)/page.tsx')
    const myTasksIdx = src.indexOf('<MyTasksCard')
    const actionPanelsIdx = src.indexOf('<OverviewActionPanels')
    const healthIdx = src.indexOf('<HealthSummary')
    const tableIdx = src.indexOf('data-testid="overview-table"')

    expect(myTasksIdx).toBeGreaterThan(-1)
    expect(actionPanelsIdx).toBeGreaterThan(myTasksIdx)
    expect(healthIdx).toBeGreaterThan(actionPanelsIdx)
    expect(tableIdx).toBeGreaterThan(healthIdx)

    expect(src).toContain('encodeURIComponent(`source:is:${r.id}`)')
    expect(src).not.toContain('?source=')
    expect(src).toContain('className="gg-num"')
    expect(src).toContain('No folders yet.')
    expect(src).toContain('overview-engine-hidden')
    expect(src).not.toContain('The numbers count files present on disk.')

    // Lazy server imports preserved in the Overview read-model.
    const modelSrc = read('src/model/overviewPage.ts')
    expect(modelSrc).toContain("import('@/model/engineFiles')")
    expect(modelSrc).toContain("import('@/tasks/query')")
    expect(modelSrc).toContain("import('@/audits/list')")
    expect(modelSrc).toContain("import('@/model/overviewSummary')")
  })

  it('renders OverviewActionPanels and HealthSummary on unified Paper surfaces without maxWidth 820 mismatch or redundant hint', async () => {
    await mount(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(OverviewActionPanels, {
          hasFolders: true,
          data: {
            needsReview: [{ id: 10, assetName: 'Hero', assetType: 'character', number: 2, step: 'model', reviewStatus: 'pending' }],
            playlists: [{ id: 5, name: 'Dailies', kind: 'manual', count: 1 }],
          },
        }),
        React.createElement(HealthSummary, {
          projectName: 'Demo',
          hasFolders: true,
          audits: [
            {
              id: 'naming',
              title: 'Naming',
              question: 'q',
              cheap: true,
              afterScan: false,
              lastRun: {
                id: 1,
                auditId: 'naming',
                status: 'done',
                startedAt: '2026-12-01T00:00:00Z',
                finishedAt: '2026-12-01T00:00:01Z',
                counts: { error: 0, warning: 0, info: 0 },
                truncated: false,
                stale: false,
                error: null,
              },
            },
          ],
        }),
      ),
    )

    const grid = byId('overview-action-panels')!
    expect(grid.style.maxWidth).toBe('')
    expect(byId('overview-needs-review')!.classList.contains('mantine-Paper-root')).toBe(true)
    expect(byId('overview-review-queues')!.classList.contains('mantine-Paper-root')).toBe(true)

    const health = byId('health-summary')!
    expect(health.tagName).toBe('SECTION')
    expect(health.classList.contains('mantine-Paper-root')).toBe(true)
    expect(health.textContent).not.toContain('Open an audit to see its findings')
    expect(health.textContent).toContain('Clear')
  })
})

describe('Global Shell & ProjectSelector', () => {
  it('places ProjectSelector in .gg-proj-slot above nav groups, uses distinct Review/Readiness icons, removes tagline, cycles theme, and shows saveError calmly', async () => {
    await mount(React.createElement(AppFrame, null, React.createElement('div', null, 'Body')))
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))))

    const nav = host.querySelector('nav')!
    expect(nav.textContent).not.toContain('Single user, runs on this machine.')

    const slot = nav.querySelector('.gg-proj-slot')!
    const firstGroup = nav.querySelector('.gg-navgroup')!
    expect(slot).not.toBeNull()
    expect(Boolean(slot.compareDocumentPosition(firstGroup) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)

    const reviewLink = nav.querySelector('a[href="/review"]')!
    const readinessLink = nav.querySelector('a[href="/readiness"]')!
    expect(reviewLink.querySelector('img')?.getAttribute('data-icon')).toBe('play')
    expect(readinessLink.querySelector('img')?.getAttribute('data-icon')).toBe('health')

    // Single project links to Settings > Local projects while keeping exact text.
    const current = byId('project-current') as HTMLAnchorElement
    expect(current.tagName).toBe('A')
    expect(current.getAttribute('href')).toBe('/settings#h-projects')
    expect(current.textContent).toBe('Project: My project')

    // Theme toggle cycles Light -> Dark -> System -> Light.
    expect(byId('prefs-save-error')).toBeNull()
    const toggle = byId('shell-theme-toggle')!
    expect(toggle.textContent).toContain('Light')

    await act(async () => toggle.click())
    expect(setPref).toHaveBeenLastCalledWith('appearance', { theme: 'dark' })
    await mount(React.createElement(AppFrame, null, React.createElement('div', null, 'Body')))
    expect(byId('shell-theme-toggle')!.textContent).toContain('Dark')

    await act(async () => byId('shell-theme-toggle')!.click())
    expect(setPref).toHaveBeenLastCalledWith('appearance', { theme: 'system' })
    await mount(React.createElement(AppFrame, null, React.createElement('div', null, 'Body')))
    expect(byId('shell-theme-toggle')!.textContent).toContain('System')

    await act(async () => byId('shell-theme-toggle')!.click())
    expect(setPref).toHaveBeenLastCalledWith('appearance', { theme: 'light' })

    // Calm non-blocking saveError indicator appears only when saveError is true.
    prefsState.saveError = true
    await mount(React.createElement(AppFrame, null, React.createElement('div', null, 'Body')))
    const err = byId('prefs-save-error')!
    expect(err).not.toBeNull()
    expect(err.getAttribute('role')).toBe('status')
  })

  it('keeps ProjectSelector free of project creation affordances', async () => {
    const src = read('src/components/app/ProjectSelector.tsx')
    expect(src).not.toContain('project-new')
    expect(src).not.toContain('createProject')
    await mount(React.createElement(ProjectSelector))
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))))
    expect(byId('project-current')!.textContent).toBe('Project: My project')
  })
})

describe('CSS upgrades & Milestones quiet copy', () => {
  it('uses container-type: inline-size and @container (max-width: 760px) for .gg-taskpage, reserves .gg-proj-slot, and styles a.gg-tile', () => {
    const css = read('src/app/(frontend)/styles.css')
    expect(css).toContain('.mantine-Stack-root:has(> .gg-taskpage)')
    expect(css).toContain('container-type: inline-size;')
    expect(css).toContain('@container (max-width: 760px)')
    expect(css).toMatch(/\.gg-proj-slot\s*\{[^}]*min-height:\s*\d+px/)
    expect(css).toContain('a.gg-tile:hover')
    expect(css).toContain('a.gg-tile:focus-visible')
  })

  it('renders quiet dimmed no-connection notes on Milestones list and detail without Alert or Connect GitHub upsell', () => {
    const list = read('src/app/(frontend)/milestones/page.tsx')
    expect(list).toContain('data-testid="milestones-no-connection"')
    expect(list).toContain('c="dimmed"')
    expect(list).not.toContain('<Alert')
    expect(list).toContain('No GitHub connection in this project')

    const detail = read('src/app/(frontend)/milestones/[id]/page.tsx')
    expect(detail).toContain('data-testid="milestone-no-connection"')
    expect(detail).toContain('c="dimmed"')
    expect(detail).toContain('Only in GameGrid: there is no GitHub connection in this project.')
    expect(detail).not.toContain('Connect GitHub')
  })

  it('keeps overview SSR free of zod/filterState, isolates setup.css, coalesces EXISTS probes, and configures compile cache + deferred throttling', async () => {
    const { mineHref } = await import('@/prefs/mineHref')
    expect(mineHref()).toBe('/tasks/mine?v=1&c=assignee%3Ais%3Ame&c=status%3Ais-not%3Adone&c=status%3Ais-not%3Acancelled&group=when')
    expect(mineHref([{ field: 'status', op: 'is', value: 'blocked' }])).toBe(
      '/tasks/mine?v=1&c=assignee%3Ais%3Ame&c=status%3Ais%3Ablocked&group=when',
    )

    const mineSrc = read('src/prefs/mineHref.ts')
    expect(mineSrc).not.toMatch(/from\s+['"](zod|@\/prefs\/filterState|@\/model\/filterSchema|@\/tasks\/taskFilter)['"]/)
    const myTasksCardSrc = read('src/components/app/MyTasksCard.tsx')
    expect(myTasksCardSrc).toContain("from '@/prefs/mineHref'")
    expect(myTasksCardSrc).not.toContain('@/prefs/filterState')
    const healthSrc = read('src/components/app/HealthSummary.tsx')
    expect(healthSrc).not.toContain('./auditView')
    expect(healthSrc).not.toContain('filterState')

    const globalCss = read('src/app/(frontend)/styles.css')
    expect(globalCss).not.toContain('.gg-wiz-desktop')
    expect(globalCss).not.toContain('.gg-wiz-window')
    expect(globalCss).not.toContain('.gg-textdoc')
    const setupCss = read('src/app/(frontend)/setup/setup.css')
    expect(setupCss).toContain('.gg-wiz-desktop')
    expect(setupCss).toContain('.gg-wiz-window')
    expect(read('src/app/(frontend)/setup/page.tsx')).toContain("import './setup.css'")
    const textDocCss = read('src/components/preview/textDocument.css')
    expect(textDocCss).toContain('.gg-textdoc')
    expect(read('src/components/preview/TextDocumentViewer.tsx')).toContain("import './textDocument.css'")

    const overviewPageSrc = read('src/app/(frontend)/page.tsx')
    expect(overviewPageSrc).toContain('hasFolders ? <VcsLocksCard')

    const profilesSrc = read('src/collections/Profiles.ts')
    expect(profilesSrc).not.toMatch(/^import\s+.*from\s+['"]\.\.\/prefs\/schema['"]/m)
    const modelSrc = read('src/collections/Model.ts')
    expect(modelSrc).not.toMatch(/^import\s+.*from\s+['"]\.\.\/storage['"]/m)

    const overviewSrc = read('src/model/overviewPage.ts')
    expect(overviewSrc).toContain('EXISTS(SELECT 1 FROM tasks)')
    expect(overviewSrc).toContain('EXISTS(SELECT 1 FROM versions)')
    expect(overviewSrc).toContain('EXISTS(SELECT 1 FROM playlists)')

    const mainSrc = read('electron/main.ts')
    expect(mainSrc).toContain('NODE_COMPILE_CACHE')
    const revealIdx = mainSrc.indexOf('const reveal = () =>')
    expect(revealIdx).toBeGreaterThan(-1)
    const afterReveal = mainSrc.slice(revealIdx, revealIdx + 900)
    const showIdx = afterReveal.indexOf('win.show()')
    const throttleIdx = afterReveal.indexOf('setBackgroundThrottling(true)')
    expect(showIdx).toBeGreaterThan(-1)
    expect(throttleIdx).toBeGreaterThan(showIdx)
  })
})
