/**
 * WCAG 2.2 AA readability validation across all 4 theme combinations
 * (classic+light, classic+dark, modern+light, modern+dark) in the packaged app.
 *
 * Regression guard for nested SplitPane side panels inheriting Classic sidebar navy blueprint styling,
 * plus live computed-style foreground/background contrast verification across all main routes,
 * nested sidebars, drawers, Command Palette, and the Setup Wizard.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { addFolder, ensureProfile, launchApp, setWindowWidth, waitSettled } from '../helpers/e2eApp'
import { REL, writePreviewProject } from '../helpers/fixturesPreview'
import { fileByPath, postJson } from '../helpers/reviewApi'

test.describe.configure({ mode: 'serial' })

interface ContrastViolation {
  route: string
  theme: string
  text: string
  tag: string
  testId: string | null
  className: string
  fg: string
  bg: string
  ratio: number
  required: number
  fontSize: number
  fontWeight: number
}

interface ThemeCombo {
  style: 'classic' | 'modern'
  theme: 'light' | 'dark'
}

const THEMES: ThemeCombo[] = [
  { style: 'classic', theme: 'light' },
  { style: 'classic', theme: 'dark' },
  { style: 'modern', theme: 'light' },
  { style: 'modern', theme: 'dark' },
]

let tmp: string
let userData: string
let projectRoot: string
let app: ElectronApplication
let page: Page
let base: string
let profileId: string
let projectId: number
let photoFileId: number
let assetId: number
let versionId: number
let taskId: number

test.beforeAll(async () => {
  test.setTimeout(600_000)
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-readability-'))
  userData = path.join(tmp, 'userData')
  projectRoot = path.join(tmp, 'project')
  fs.mkdirSync(projectRoot, { recursive: true })
  await writePreviewProject(projectRoot)

  ;({ app, page, base } = await launchApp(userData))
  await ensureProfile(page, base, 'Default')
  await addFolder(page, base, 'readability-fixture', projectRoot)
  await waitSettled(page, base)

  const curRes = await page.request.get(`${base}/profiles/current`)
  const curJson = (await curRes.json()) as { profile?: { id: number | string } | null }
  profileId = String(curJson.profile!.id)

  const projRes = await page.request.get(`${base}/api/projects?limit=10&depth=0`)
  projectId = ((await projRes.json()) as { docs: { id: number }[] }).docs[0]!.id

  const photo = await fileByPath(page, base, REL.png)
  photoFileId = Number(photo.id)

  const assetRes = await postJson(page, '/api/assets', {
    project: projectId,
    name: 'Hero Shield',
    assetType: 'prop',
    files: [photoFileId],
  })
  expect(assetRes.status).toBe(201)
  assetId = Number((assetRes.body.doc as { id: number }).id)

  const verRes = await postJson(page, '/api/versions', {
    asset: assetId,
    files: [photoFileId],
  })
  expect(verRes.status).toBe(201)
  versionId = Number((verRes.body.doc as { id: number }).id)

  const msRes = await postJson(page, '/api/milestones', {
    project: projectId,
    title: 'Alpha Milestone',
  })
  expect(msRes.status).toBe(201)
  const milestoneId = Number((msRes.body.doc as { id: number }).id)

  const taskRes = await postJson(page, '/api/tasks', {
    project: projectId,
    title: 'Inspect shader readability',
    priority: 'high',
    asset: assetId,
    version: versionId,
    milestone: milestoneId,
    files: [photoFileId],
  })
  expect(taskRes.status).toBe(201)
  taskId = Number((taskRes.body.doc as { id: number }).id)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

async function setProfileTheme(combo: ThemeCombo) {
  const status = await page.evaluate(
    async ([pid, s, t]) => {
      const cur = await fetch(`/api/profiles/${encodeURIComponent(pid)}?depth=0`)
      const doc = (await cur.json().catch(() => ({}))) as { preferences?: Record<string, unknown> }
      const prev = doc.preferences ?? {}
      const prevApp = (prev.appearance as Record<string, unknown> | undefined) ?? {}
      const r = await fetch(`/api/profiles/${encodeURIComponent(pid)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: { ...prev, appearance: { ...prevApp, style: s, theme: t } } }),
      })
      return r.status
    },
    [profileId, combo.style, combo.theme] as const,
  )
  expect(status).toBe(200)
  await page.reload()
  await expect
    .poll(
      () =>
        page.evaluate(() => ({
          style: document.documentElement.getAttribute('data-gg-theme'),
          scheme: document.documentElement.getAttribute('data-mantine-color-scheme'),
        })),
      { timeout: 15_000, message: `theme ${combo.style}/${combo.theme} to apply` },
    )
    .toEqual({ style: combo.style, scheme: combo.theme })
}

async function auditPageContrast(routeLabel: string, themeLabel: string): Promise<ContrastViolation[]> {
  return page.evaluate(
    ({ route, theme }) => {
      type Rgb = [number, number, number]
      type Rgba = [number, number, number, number]

      function parseCssColor(raw: string): Rgba | null {
        const s = raw.trim().toLowerCase()
        if (!s || s === 'transparent' || s === 'none') return null
        const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+%?))?\s*\)$/.exec(s)
        if (m) {
          let a = 1
          if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])
          return [Number(m[1]), Number(m[2]), Number(m[3]), Math.max(0, Math.min(1, a))]
        }
        return null
      }

      function over(fg: Rgba, bg: Rgb): Rgb {
        const a = fg[3]
        return [
          Math.round(fg[0] * a + bg[0] * (1 - a)),
          Math.round(fg[1] * a + bg[1] * (1 - a)),
          Math.round(fg[2] * a + bg[2] * (1 - a)),
        ]
      }

      function luminance([r, g, b]: Rgb): number {
        const f = (v: number) => {
          const x = v / 255
          return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
        }
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
      }

      function contrastRatio(a: Rgb, b: Rgb): number {
        const l1 = luminance(a)
        const l2 = luminance(b)
        const hi = Math.max(l1, l2)
        const lo = Math.min(l1, l2)
        return (hi + 0.05) / (lo + 0.05)
      }

      function extractGradientStops(bgImage: string): Rgba[] {
        if (!bgImage || bgImage === 'none') return []
        const matches = bgImage.match(/rgba?\([^)]+\)/gi) ?? []
        const stops: Rgba[] = []
        for (const token of matches) {
          const parsed = parseCssColor(token)
          if (parsed && parsed[3] > 0.01) stops.push(parsed)
        }
        return stops
      }

      function backgroundCandidates(el: Element, schemeDark: boolean): Rgb[] {
        const chain: Element[] = []
        let cur: Element | null = el
        while (cur) {
          chain.push(cur)
          cur = cur.parentElement
        }
        chain.reverse()

        let palette: Rgb[] = [schemeDark ? [23, 27, 37] : [255, 255, 255]]
        for (const node of chain) {
          const cs = getComputedStyle(node)
          const bgColor = parseCssColor(cs.backgroundColor)
          const stops = extractGradientStops(cs.backgroundImage)

          if (bgColor && bgColor[3] > 0.01) {
            if (bgColor[3] >= 0.995) {
              palette = [[Math.round(bgColor[0]), Math.round(bgColor[1]), Math.round(bgColor[2])]]
            } else {
              palette = palette.map((bg) => over(bgColor, bg))
            }
          }

          if (stops.length > 0) {
            const opaqueStops = stops.filter((s) => s[3] >= 0.9)
            const next: Rgb[] = []
            if (opaqueStops.length > 0) {
              for (const s of opaqueStops) {
                for (const bg of palette) next.push(over(s, bg))
              }
            } else {
              for (const s of stops) {
                for (const bg of palette) next.push(over(s, bg))
              }
              // Keep base backdrop too where transparent grid lines do not cover text
              for (const bg of palette) next.push(bg)
            }
            const seen = new Set<string>()
            palette = next.filter((rgb) => {
              const k = rgb.join(',')
              if (seen.has(k)) return false
              seen.add(k)
              return true
            }).slice(0, 8)
          }
        }
        return palette
      }

      function isHiddenByCssOrSr(el: Element): boolean {
        if (el.closest('.gg-sr, .sr-only, noscript, script, style, template, svg, canvas, select')) return true
        if (el.matches(':disabled') || el.closest(':disabled, [data-disabled="true"]')) return true
        let cur: Element | null = el
        let totalOpacity = 1
        while (cur) {
          const cs = getComputedStyle(cur)
          if (cs.display === 'none' || cs.visibility === 'hidden') return true
          totalOpacity *= Number(cs.opacity || '1')
          if (totalOpacity <= 0.05) return true
          if (cs.width === '1px' && cs.height === '1px' && cs.overflow === 'hidden') return true
          cur = cur.parentElement
        }
        const rect = el.getBoundingClientRect()
        if (rect.width < 1 || rect.height < 1) return true
        if (rect.right <= 0 || rect.bottom <= 0) return true
        return false
      }

      function cumulativeOpacity(el: Element): number {
        let cur: Element | null = el
        let op = 1
        while (cur) {
          op *= Number(getComputedStyle(cur).opacity || '1')
          cur = cur.parentElement
        }
        return op
      }

      const schemeDark = document.documentElement.getAttribute('data-mantine-color-scheme') === 'dark'
      const violations: ContrastViolation[] = []
      const seenKeys = new Set<string>()
      const all = Array.from(document.body.querySelectorAll('*'))

      for (const el of all) {
        const directText = Array.from(el.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => (n.textContent ?? '').trim())
          .filter(Boolean)
          .join(' ')
        if (!directText) continue
        if (isHiddenByCssOrSr(el)) continue

        const cs = getComputedStyle(el)
        const fgRaw = parseCssColor(cs.color)
        if (!fgRaw) continue
        const effAlpha = fgRaw[3] * cumulativeOpacity(el)
        const fgRgba: Rgba = [fgRaw[0], fgRaw[1], fgRaw[2], effAlpha]

        const fontSize = parseFloat(cs.fontSize) || 14
        const fontWeight = parseInt(cs.fontWeight, 10) || 400
        const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700)
        const required = isLarge ? 3.0 : 4.5

        const bgs = backgroundCandidates(el, schemeDark)
        let worstRatio = Infinity
        let worstFg: Rgb = [0, 0, 0]
        let worstBg: Rgb = [0, 0, 0]
        for (const bg of bgs) {
          const effFg = over(fgRgba, bg)
          const r = contrastRatio(effFg, bg)
          if (r < worstRatio) {
            worstRatio = r
            worstFg = effFg
            worstBg = bg
          }
        }

        if (worstRatio < required) {
          const testId = el.getAttribute('data-testid') ?? el.closest('[data-testid]')?.getAttribute('data-testid') ?? null
          const key = `${el.tagName}|${testId}|${directText.slice(0, 40)}|${worstFg.join(',')}|${worstBg.join(',')}`
          if (seenKeys.has(key)) continue
          seenKeys.add(key)
          violations.push({
            route,
            theme,
            text: directText.slice(0, 80),
            tag: el.tagName.toLowerCase(),
            testId,
            className: typeof el.className === 'string' ? el.className : '',
            fg: `rgb(${worstFg.join(', ')})`,
            bg: `rgb(${worstBg.join(', ')})`,
            ratio: Number(worstRatio.toFixed(2)),
            required,
            fontSize,
            fontWeight,
          })
        }
      }
      return violations
    },
    { route: routeLabel, theme: themeLabel },
  )
}

test('nested SplitPane panels do not inherit Classic sidebar navy styling', async () => {
  await setProfileTheme({ style: 'classic', theme: 'light' })

  await page.goto(`${base}/files`)
  await expect(page.getByTestId('sidebar-main').getByTestId('files-count')).toBeVisible({ timeout: 30_000 })
  const filesSide = await page.evaluate(() => {
    const sidebarBg = getComputedStyle(document.querySelector("[data-side-region='sidebar']")!).backgroundImage
    const treeEl = document.querySelector("[data-side-region='tree']")
    const treeBgImg = treeEl ? getComputedStyle(treeEl).backgroundImage : 'missing'
    return { sidebarBg, treeBgImg }
  })
  expect(filesSide.sidebarBg).toContain('gradient')
  expect(filesSide.treeBgImg).toBe('none')

  await page.goto(`${base}/files/${photoFileId}`)
  await expect(page.getByTestId('sidebar-main').getByTestId('file-title')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('budget-strip')).toBeVisible({ timeout: 30_000 })
  const detailMeta = await page.evaluate(() => {
    const metaEl = document.querySelector("[data-side-region='meta']")!
    return {
      bgImg: getComputedStyle(metaEl).backgroundImage,
      bgCol: getComputedStyle(metaEl).backgroundColor,
    }
  })
  expect(detailMeta.bgImg).toBe('none')
  expect(detailMeta.bgCol).not.toBe('rgba(0, 0, 0, 0)')

  const fileDetailViolations = await auditPageContrast(`/files/${photoFileId}`, 'classic/light')
  expect(fileDetailViolations, JSON.stringify(fileDetailViolations, null, 2)).toEqual([])
})

for (const combo of THEMES) {
  const themeLabel = `${combo.style}/${combo.theme}`

  test(`all core screens pass WCAG 2.2 AA contrast in ${themeLabel}`, async () => {
    test.setTimeout(300_000)
    await setProfileTheme(combo)

    const routes: { path: string; readySelector: string }[] = [
      { path: '/', readySelector: '[data-testid="sidebar-main"] h1' },
      { path: '/sources', readySelector: '[data-testid="sidebar-main"] h1' },
      { path: '/files', readySelector: '[data-testid="sidebar-main"] [data-testid="files-count"]' },
      { path: `/files/${photoFileId}`, readySelector: '[data-testid="sidebar-main"] [data-testid="budget-strip"]' },
      { path: '/assets', readySelector: '[data-testid="sidebar-main"] h1' },
      { path: `/assets/${assetId}`, readySelector: '[data-testid="sidebar-main"] [data-testid="asset-title"]' },
      { path: '/versions', readySelector: '[data-testid="sidebar-main"] h1' },
      { path: `/versions/${versionId}`, readySelector: '[data-testid="sidebar-main"] h1' },
      { path: '/review', readySelector: '[data-testid="sidebar-main"] h1' },
      { path: '/tasks', readySelector: '[data-testid="sidebar-main"] [data-testid="task-form"]' },
      { path: '/tasks/mine', readySelector: '[data-testid="sidebar-main"] h1' },
      { path: `/tasks/${taskId}`, readySelector: '[data-testid="sidebar-main"] [data-testid="task-priority"]' },
      { path: '/milestones', readySelector: '[data-testid="sidebar-main"] h1' },
      { path: '/audits', readySelector: '[data-testid="sidebar-main"] h1' },
      { path: '/readiness', readySelector: '[data-testid="sidebar-main"] h1' },
      { path: '/history', readySelector: '[data-testid="sidebar-main"] :is([data-testid="history-row"], [data-testid="history-empty"])' },
      { path: '/settings', readySelector: '[data-testid="sidebar-main"] [data-testid="pref-theme"]' },
      { path: '/setup', readySelector: '.gg-wiz-window' },
    ]

    const allViolations: ContrastViolation[] = []
    for (const r of routes) {
      await page.goto(`${base}${r.path}`)
      await expect(page.locator(r.readySelector).first()).toBeVisible({ timeout: 30_000 })
      if (r.path === '/files') {
        const firstRow = page.getByTestId('file-row').first()
        if (await firstRow.count()) await firstRow.click()
      }
      const v = await auditPageContrast(r.path, themeLabel)
      allViolations.push(...v)
    }

    // Audit Command Palette across all 4 themes
    await page.goto(`${base}/`)
    await expect(page.getByTestId('palette-trigger')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('palette-trigger').click()
    await expect(page.getByLabel('Command palette search')).toBeVisible({ timeout: 30_000 })
    allViolations.push(...(await auditPageContrast('command-palette', themeLabel)))
    await page.keyboard.press('Escape')
    await expect(page.getByLabel('Command palette search')).toBeHidden({ timeout: 10_000 })

    // Also verify narrow-screen Sidebar Drawer in Classic modes
    if (combo.style === 'classic') {
      await setWindowWidth(app, page, 960, 800)
      await page.getByTestId('drawer-open-sidebar').click()
      await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeVisible({ timeout: 15_000 })
      allViolations.push(...(await auditPageContrast('drawer-sidebar', themeLabel)))
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeHidden({ timeout: 10_000 })
      await setWindowWidth(app, page, 1600, 900)
    }

    expect(allViolations, `WCAG AA contrast violations in ${themeLabel}:\n${JSON.stringify(allViolations, null, 2)}`).toEqual([])
  })
}
