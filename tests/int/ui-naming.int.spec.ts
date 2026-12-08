// @vitest-environment jsdom
/** The UI of naming schemas and audits: the rule editor, the locked repo state, preset import, and audit results. */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { AuditResults } from '@/components/app/AuditResults'
import { browserHref, findingsFilter, groupFindings } from '@/components/app/auditView'
import { AddSourceForm } from '@/components/app/AddSourceForm'
import { SourceProject } from '@/components/app/SourceProject'
import { HealthSummary } from '@/components/app/HealthSummary'
import { NamingSettings } from '@/components/app/NamingSettings'
import { blankDraft, patternError, ruleOf } from '@/components/app/namingDraft'
import { namingResultOf } from '@/components/app/namingView'
import type { RunFinding } from '@/audits/types'
import { WaiversPanel } from '@/components/app/WaiversPanel'
import { PrefsProvider } from '@/prefs/PrefsProvider'
import { parsePrefs } from '@/prefs/schema'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }), usePathname: () => '/sources', useSearchParams: () => new URLSearchParams() }))
vi.mock('next/link', () => ({ default: (props: React.ComponentProps<'a'>) => React.createElement('a', props) }))

const finding = (path: string, extra: Partial<RunFinding> = {}): RunFinding => ({ fileId: 1, path, severity: 'warning', code: 'reserved', message: 'm', state: 'new', ...extra })

describe('the pure parts', () => {
  it('builds a rule from the form, and places each problem under its field', () => {
    const ok = ruleOf({ ...blankDraft([]), pattern: 'T_{asset:pascal}.{ext:png}', folders: 'Art/**\n\n', extensions: '.PNG, tga', maxLength: '40' })
    expect(ok.ok && ok.rule).toMatchObject({ id: 'rule-1', scope: { folders: ['Art/**'], extensions: ['png', 'tga'] }, maxLength: 40, severity: 'warning' })
    const bad = ruleOf({ ...blankDraft([]), pattern: '{a:any}{b:any}', maxLength: 'long', extensions: '??' })
    expect(bad.ok ? {} : Object.keys(bad.errors).sort()).toEqual(['extensions', 'maxLength', 'pattern'])
    expect(patternError('{name:nope}')?.column).toBeGreaterThan(1)
  })

  it('keeps only valid presets and reads a stored naming result defensively', () => {
    const schema = { schema: 1, rules: [] }
    const prefs = parsePrefs({ naming: { presets: [{ name: 'House', schema }, { name: 'house', schema }, { name: 'Broken', schema: { schema: 2 } }] } })
    expect(prefs.naming.presets.map((p) => p.name)).toEqual(['House'])
    expect(namingResultOf({ status: 'fail' })).toBeNull()
    expect(namingResultOf({ rule: 'a', status: 'fail', problems: [null, { code: 'case', message: 'x' }] })?.problems).toHaveLength(1)
  })

  it('turns findings into a Files filter, or says why it cannot', () => {
    const fails = [finding('a.png', { code: 'naming-fail' })]
    // Notes, "new only" and an empty list cannot be shown as "every failing file".
    expect([findingsFilter('naming', fails, 'info'), findingsFilter('naming', fails, '', 'new'), findingsFilter('naming', [], '')].map((r) => r.ok)).toEqual([false, false, false])
    const naming = findingsFilter('naming', fails, 'error')
    expect(naming.ok && browserHref(naming.filter)).toBe('/files?c=naming%3Ais%3Aerror')
    const two = findingsFilter('portability', [finding('a/CON.png'), finding('a/CON.png', { code: 'other' }), finding('b.png'), finding('gone.png', { state: 'fixed' }), finding('folder', { fileId: undefined })], '')
    expect(two.ok && two.filter.clauses.map((c) => c.value)).toEqual(['a/CON.png', 'b.png'])
    const many = findingsFilter('duplicates', Array.from({ length: 21 }, (_, i) => finding(`f${i}`)), '')
    expect(many.ok && [many.filter.clauses.length, many.total]).toEqual([20, 21])
    expect(groupFindings([finding('a/x'), finding('y'), finding('a/z')], 'folder').map((g) => [g.label, g.findings.length])).toEqual([['a', 2], ['(top folder)', 1]])
  })
})

// ------------------------------------------------------------------ components

let route: (url: string, init?: RequestInit) => Response
const calls: { url: string; method: string; body: unknown }[] = []
beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({ matches: false, media, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  // jsdom has no FontFaceSet; the auto-sizing text area listens to it.
  Object.defineProperty(document, 'fonts', { configurable: true, value: { addEventListener: () => undefined, removeEventListener: () => undefined } })
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url).startsWith('/api/profiles')) return new Response('{}')
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return route(String(url), init)
  }) as typeof fetch
})

let root: Root
beforeEach(() => {
  calls.length = 0
  const box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const wait = (ms = 0) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
const mount = async (el: React.ReactElement) => {
  const prefs = { initialPrefs: {}, profileId: '1' } as React.ComponentProps<typeof PrefsProvider>
  await act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, React.createElement(PrefsProvider, prefs, el))))
  await wait()
}
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
const one = (id: string) => all(id)[0]!
const click = async (el: HTMLElement) => {
  await act(async () => el.click())
  await wait()
}
const type = async (el: HTMLElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const empty = { schema: 1, rules: [] }

describe('Settings > Naming', () => {
  const settings = () => React.createElement(NamingSettings, { projectId: 3, projectName: 'Demo' })

  it('previews a rule as it is typed and saves the whole schema', async () => {
    route = (url, init) => {
      if (url.startsWith('/naming/preview')) return json({ matched: 4, passed: 1, failed: 3, samples: [{ path: 'a/Bad name.png', problems: [{ code: 'separator', message: 'a separator is wrong' }], suggestion: 'bad_name.png' }] })
      const saved = init?.method === 'PUT' ? JSON.parse(String(init.body)) : empty
      return json({ active: saved, source: 'app', appSchema: saved })
    }
    await mount(settings())
    await click(one('naming-add'))
    await type(one('naming-pattern'), '{a:any}{b:any}')
    expect(one('naming-pattern-error').textContent).toContain('Column')
    await type(one('naming-pattern'), '{name:snake}.{ext:png}')
    await wait(450)
    expect(one('naming-preview-counts').textContent).toContain('4 files in scope: 1 pass, 3 fail')
    expect(one('naming-sample').textContent).toContain('bad_name.png')
    expect(calls.filter((c) => c.url === '/naming/preview')).toHaveLength(1)
    await click(one('naming-save'))
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.url).toBe('/naming/schema?project=3')
    expect((put.body as { rules: { pattern: string }[] }).rules.map((r) => r.pattern)).toEqual(['{name:snake}.{ext:png}'])
    expect(all('naming-rule')).toHaveLength(1)
  })

  it('is read-only when the repo file wins, and an imported preset is stored but not applied', async () => {
    const repo = { schema: 1, rules: [{ id: 'r1', scope: { folders: [], classes: [], extensions: [] }, pattern: '{n:snake}.{ext:png}', chars: 'ascii-safe', severity: 'error' }] }
    route = () => json({ active: repo, source: 'repo', appSchema: empty })
    await mount(settings())
    expect(one('naming-from-repo').textContent).toContain('From the repo')
    for (const id of ['naming-add', 'naming-rule-edit', 'naming-rule-delete']) expect(all(id)).toHaveLength(0)
    await type(one('naming-import-text'), '{"schema":1,"rules":[{"id":"x","pattern":"{a:any}{b:any}"}]}')
    await click(one('naming-import'))
    expect(one('naming-preset-message').textContent).toContain('not a naming schema')
    await type(one('naming-import-text'), JSON.stringify(repo))
    await click(one('naming-import'))
    expect(one('naming-preset').dataset.name).toBe('Imported preset')
    expect((one('naming-preset-apply') as HTMLButtonElement).disabled).toBe(true)
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([])
  })
})

describe('the project of a folder', () => {
  it('is sent when a folder is added', async () => {
    route = () => json({ doc: { id: 1 } }, 201)
    await mount(React.createElement(AddSourceForm, { os: 'win32', project: { id: 3, name: 'Demo' } }))
    await type(one('add-source-name'), 'Art')
    await type(one('add-source-path'), 'D:/Art')
    await click(one('add-source-submit'))
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'Art', mappings: { win32: 'D:/Art' }, project: 3 })
  })

  it('shows Unassigned, saves a choice, and puts it back when saving fails', async () => {
    let status = 200
    route = () => json({}, status)
    const el = (projectId: number | null) => React.createElement(SourceProject, { sourceId: '7', sourceName: 'Art', projectId, projects: [{ id: 3, name: 'Demo' }, { id: 4, name: 'Other' }] })
    await mount(el(null))
    const select = () => one('source-project') as HTMLSelectElement
    const choose = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select(), value)
        select().dispatchEvent(new Event('change', { bubbles: true }))
      })
      await wait()
    }
    expect(one('source-unassigned').textContent).toContain('Unassigned')
    await choose('3')
    expect(calls.at(-1)).toEqual({ url: '/api/folder-sources/7', method: 'PATCH', body: { project: 3 } })
    expect(all('source-unassigned')).toHaveLength(0)
    await mount(el(3))
    status = 500
    await choose('4')
    expect(select().value).toBe('3')
    expect(one('source-project-message').textContent).toContain('Could not change')
  })

  it('never reads as all clear on the home page without folders', async () => {
    const clear = { id: 'naming', title: 'Naming', question: 'q', cheap: true, afterScan: false, lastRun: { id: 1, auditId: 'naming', status: 'done' as const, startedAt: '2026-11-24T10:00:00Z', finishedAt: null, counts: { error: 0, warning: 0, info: 0 }, truncated: false, stale: false, error: null } }
    const home = (hasFolders: boolean) => React.createElement(HealthSummary, { projectName: 'Demo', audits: [clear], hasFolders })
    await mount(home(false))
    expect(one('no-project-folders')).toBeDefined()
    expect(one('health-summary').textContent).not.toContain('Clear')
    await mount(home(true))
    expect(one('health-badge').textContent).toContain('Clear')
    // A clear result from before the folders changed is not shown as clear either.
    await mount(React.createElement(HealthSummary, { projectName: 'Demo', audits: [{ ...clear, lastRun: { ...clear.lastRun, stale: true } }], hasFolders: true }))
    expect(one('health-badge').textContent).toContain('Out of date')
    expect(one('health-summary').textContent).not.toContain('Clear')
  })

  it('says so instead of previewing when the project has no folders', async () => {
    route = () => json({ active: empty, source: 'app', appSchema: empty })
    await mount(React.createElement(NamingSettings, { projectId: 3, projectName: 'Demo', hasFolders: false }))
    expect(one('no-project-folders').textContent).toContain('No folders belong to this project yet')
    await click(one('naming-add'))
    await type(one('naming-pattern'), '{name:snake}.{ext:png}')
    await wait(450)
    expect(calls.filter((c) => c.url === '/naming/preview')).toEqual([])
    expect(one('naming-preview-counts').textContent).not.toContain('0 files')
  })
})

describe('audit results', () => {
  it('warns over an out-of-date run and offers to run it again', async () => {
    let stale = true
    let ran = 0
    route = () => json({ run: { id: 9, auditId: 'portability', status: 'done', startedAt: '2026-11-24T10:00:00Z', finishedAt: null, counts: { error: 0, warning: 0, info: 0 }, truncated: false, stale, error: null }, findings: [], nextCursor: null, waived: 0 })
    const results = () => React.createElement(AuditResults, { auditId: 'portability', title: 'Portability', runId: 9, onRun: () => void ran++, onChanged: () => undefined })
    await mount(results())
    expect(one('audit-stale').textContent).toContain('These results are out of date: run it again')
    await click(one('audit-stale-run'))
    expect(ran).toBe(1)
    stale = false
    await act(async () => root.unmount())
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await mount(results())
    expect(all('audit-stale')).toHaveLength(0)
  })

  it('lists waivers, says which no longer apply, and removes one', async () => {
    let gone = false
    let changed = 0
    route = (url, init) => {
      if (init?.method === 'DELETE') {
        gone = true
        return json({ removed: 1 })
      }
      return json({ waivers: gone ? [] : [{ id: 5, auditId: 'portability', code: 'reserved', fileId: 1, sourceId: '1', path: 'CON.png', reason: 'console build skips it', at: '2026-11-24T10:00:00Z', active: false }], nextCursor: null })
    }
    await mount(React.createElement(WaiversPanel, { projectId: 3, titles: { portability: 'Portability' }, version: 0, onChanged: () => void changed++ }))
    expect(one('waiver-row').textContent).toContain('console build skips it')
    expect(one('waiver-inactive')).toBeDefined()
    await click(one('waiver-remove'))
    await click(one('waiver-remove-confirm'))
    expect(calls.find((c) => c.method === 'DELETE')!.url).toBe('/runtime/audits/waivers/5')
    expect(changed).toBe(1)
  })

  it('waives a finding with a reason and offers to undo it', async () => {
    let waived = false
    route = (url, init) => {
      if (url.endsWith('/waivers')) {
        waived = init?.method === 'POST'
        return json({ id: 1 })
      }
      return json({ run: { id: 9, auditId: 'portability', status: 'done', startedAt: '2026-11-24T10:00:00Z', finishedAt: '2026-11-24T10:00:01Z', counts: { error: 0, warning: waived ? 0 : 1, info: 0 }, truncated: false, stale: false, error: null }, findings: waived ? [] : [finding('CON.png')], nextCursor: null, waived: waived ? 1 : 0 })
    }
    await mount(React.createElement(AuditResults, { auditId: 'portability', title: 'Portability', runId: 9, onChanged: () => undefined }))
    expect(one('audit-export-csv').getAttribute('href')).toBe('/runtime/audits/runs/9/export?format=csv')
    await click(one('waive-open'))
    await type(one('waive-reason'), 'console build skips it')
    await click(one('waive-confirm'))
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ auditId: 'portability', code: 'reserved', fileId: 1, reason: 'console build skips it' })
    expect(all('audit-finding')).toHaveLength(0)
    expect(one('audit-summary').textContent).toContain('1 waived and hidden')
    await click(one('waive-undo'))
    expect(all('audit-finding')).toHaveLength(1)
  })
})
