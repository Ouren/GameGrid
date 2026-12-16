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
  style: 'classic' | 'tournament' | 'modern'
  theme: 'light' | 'dark'
  palette?: 'gold' | 'ice'
}

const THEMES: ThemeCombo[] = [
  { style: 'classic', theme: 'light' },
  { style: 'classic', theme: 'dark' },
  { style: 'tournament', theme: 'light', palette: 'gold' },
  { style: 'tournament', theme: 'light', palette: 'ice' },
  { style: 'tournament', theme: 'dark', palette: 'gold' },
  { style: 'tournament', theme: 'dark', palette: 'ice' },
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
  const palette = combo.style === 'tournament' ? (combo.palette ?? 'gold') : null
  const status = await page.evaluate(
    async ([pid, s, t, p]) => {
      const cur = await fetch(`/api/profiles/${encodeURIComponent(pid)}?depth=0`)
      const doc = (await cur.json().catch(() => ({}))) as { preferences?: Record<string, unknown> }
      const prev = doc.preferences ?? {}
      const prevApp = (prev.appearance as Record<string, unknown> | undefined) ?? {}
      const r = await fetch(`/api/profiles/${encodeURIComponent(pid)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preferences: {
            ...prev,
            appearance: { ...prevApp, style: s, theme: t, ...(p ? { tournamentPalette: p } : {}) },
          },
        }),
      })
      return r.status
    },
    [profileId, combo.style, combo.theme, palette] as const,
  )
  expect(status).toBe(200)
  await page.reload()
  await expect
    .poll(
      () =>
        page.evaluate(() => ({
          style: document.documentElement.getAttribute('data-gg-theme'),
          scheme: document.documentElement.getAttribute('data-mantine-color-scheme'),
          palette: document.documentElement.getAttribute('data-gg-palette'),
        })),
      { timeout: 15_000, message: `theme ${combo.style}/${palette ?? 'default'}/${combo.theme} to apply` },
    )
    .toEqual({ style: combo.style, scheme: combo.theme, palette })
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
  const themeLabel = `${combo.style}${combo.palette ? `/${combo.palette}` : ''}/${combo.theme}`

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
        const firstRow = page.getByTestId('sidebar-main').getByTestId('file-row').first()
        await expect(firstRow).toBeVisible({ timeout: 30_000 })
        await firstRow.click()
        await expect(firstRow).toHaveAttribute('data-active', /.*/)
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

interface SpacingViolation {
  route: string
  viewport: string
  kind: string
  tag: string
  testId: string | null
  className: string
  detail: string
}

async function auditClassicSpacing(routeLabel: string, viewportLabel: string): Promise<SpacingViolation[]> {
  return page.evaluate(
    ({ route, viewport }) => {
      const violations: SpacingViolation[] = []
      const push = (kind: string, el: Element | null, detail: string) => {
        violations.push({
          route,
          viewport,
          kind,
          tag: el ? el.tagName.toLowerCase() : 'document',
          testId: el ? (el.getAttribute('data-testid') ?? el.closest('[data-testid]')?.getAttribute('data-testid') ?? null) : null,
          className: el && typeof el.className === 'string' ? el.className : '',
          detail,
        })
      }

      const isVisible = (el: Element): boolean => {
        if (el.closest('.gg-sr, .sr-only, noscript, script, style, template')) return false
        let cur: Element | null = el
        while (cur) {
          const cs = getComputedStyle(cur)
          if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity || '1') <= 0.05) return false
          cur = cur.parentElement
        }
        const rect = el.getBoundingClientRect()
        return rect.width >= 1 && rect.height >= 1
      }

      // 1. Document horizontal overflow
      const docEl = document.documentElement
      if (docEl.scrollWidth > window.innerWidth + 1) {
        push('doc-overflow', docEl, `scrollWidth=${docEl.scrollWidth} > innerWidth=${window.innerWidth}`)
      }

      // 2. Classic Modal & Drawer body padding under headers
      for (const selector of ['.mantine-Modal-body', '.mantine-Drawer-body']) {
        for (const body of Array.from(document.querySelectorAll(selector))) {
          if (!isVisible(body)) continue
          if (body.closest("[data-testid='command-palette']")) continue
          const hasHeader = Boolean(body.closest('.mantine-Modal-content, .mantine-Drawer-content')?.querySelector('.mantine-Modal-header, .mantine-Drawer-header'))
          if (!hasHeader) continue
          const cs = getComputedStyle(body)
          const pt = parseFloat(cs.paddingTop)
          const pr = parseFloat(cs.paddingRight)
          const pb = parseFloat(cs.paddingBottom)
          const pl = parseFloat(cs.paddingLeft)
          if (pt < 10 || pr < 10 || pb < 10 || pl < 10) {
            push('modal-drawer-padding', body, `padding=${pt}/${pr}/${pb}/${pl}px (< 10px)`)
          }
        }
      }

      // 3. Classic Page Header padding & containment
      for (const hdr of Array.from(document.querySelectorAll('.gg-page-header'))) {
        if (!isVisible(hdr)) continue
        const cs = getComputedStyle(hdr)
        const pt = parseFloat(cs.paddingTop)
        const pr = parseFloat(cs.paddingRight)
        const pb = parseFloat(cs.paddingBottom)
        const pl = parseFloat(cs.paddingLeft)
        const mb = parseFloat(cs.marginBottom)
        if (pt < 10 || pb < 10 || pl < 12 || pr < 12 || mb < 12) {
          push('page-header-padding', hdr, `pad=${pt}/${pr}/${pb}/${pl}px mb=${mb}px`)
        }
        if (hdr.scrollWidth > hdr.clientWidth + 1) {
          push('page-header-overflow', hdr, `scrollWidth=${hdr.scrollWidth} > clientWidth=${hdr.clientWidth}`)
        }
      }

      // 4. Classic Sidebar & Command Palette trigger geometry
      const sidebar = document.querySelector("[data-side-region='sidebar']")
      if (sidebar && isVisible(sidebar)) {
        const slot = sidebar.children[1]
        if (slot && isVisible(slot) && slot.scrollWidth > slot.clientWidth + 1) {
          push('sidebar-overflow', slot, `slot scrollWidth=${slot.scrollWidth} > clientWidth=${slot.clientWidth}`)
        }
        const trigger = sidebar.querySelector("[data-testid='palette-trigger']")
        if (trigger && isVisible(trigger)) {
          const cs = getComputedStyle(trigger)
          const tRect = trigger.getBoundingClientRect()
          const bL = parseFloat(cs.borderLeftWidth) || 0
          const bR = parseFloat(cs.borderRightWidth) || 0
          const bT = parseFloat(cs.borderTopWidth) || 0
          const bB = parseFloat(cs.borderBottomWidth) || 0
          const label = trigger.querySelector('.mantine-Button-label')
          const kbd = trigger.querySelector('.mantine-Kbd-root')
          if (label && kbd) {
            const lR = label.getBoundingClientRect()
            const kR = kbd.getBoundingClientRect()
            if (lR.right > kR.left + 1) {
              push('palette-trigger-overlap', trigger, `label right=${lR.right.toFixed(1)} > kbd left=${kR.left.toFixed(1)}`)
            }
            if (kR.right > tRect.right - bR + 0.5 || kR.top < tRect.top + bT - 0.5 || kR.bottom > tRect.bottom - bB + 0.5 || lR.left < tRect.left + bL - 0.5) {
              push('palette-trigger-clip', trigger, `inner child outside beveled border box`)
            }
          }
        }
      }

      // 5. Classic Status Bar geometry
      const statusBar = document.querySelector('.gg-classic-statusbar')
      if (statusBar && isVisible(statusBar)) {
        if (statusBar.scrollHeight > statusBar.clientHeight + 1 || statusBar.scrollWidth > statusBar.clientWidth + 1) {
          push('statusbar-overflow', statusBar, `scroll=${statusBar.scrollWidth}x${statusBar.scrollHeight} client=${statusBar.clientWidth}x${statusBar.clientHeight}`)
        }
        const grow = statusBar.querySelector('.gg-classic-status-grow')
        if (grow && isVisible(grow)) {
          const cs = getComputedStyle(grow)
          if (grow.children.length === 0 && cs.display === 'flex' && cs.textOverflow === 'ellipsis') {
            push('statusbar-ellipsis', grow, `display:flex on direct text container ignores text-overflow:ellipsis`)
          }
          if (grow.scrollHeight > grow.clientHeight + 1) {
            push('statusbar-pane-clip', grow, `scrollHeight=${grow.scrollHeight} > clientHeight=${grow.clientHeight}`)
          }
        }
      }

      // 6. Beveled control clipping & border clearance
      const controlSel = [
        '.mantine-Button-root',
        '.gg-minibtn',
        '.gg-railbtn',
        '.mantine-CloseButton-root',
        '.mantine-Input-input',
        '.mantine-Textarea-input',
        '.mantine-NativeSelect-input',
        '.mantine-Select-input',
        '.mantine-SegmentedControl-label',
        '.mantine-Tabs-tab',
      ].join(',')

      for (const el of Array.from(document.querySelectorAll(controlSel))) {
        if (!isVisible(el)) continue
        if (el.matches(':disabled') || el.closest(':disabled, [data-disabled="true"]')) continue
        const cs = getComputedStyle(el)
        if (el.tagName !== 'TEXTAREA' && el.scrollHeight > el.clientHeight + 2) {
          push('control-v-clip', el, `scrollHeight=${el.scrollHeight} > clientHeight=${el.clientHeight}`)
        }
        const isInputOrEllipsis = el.tagName === 'INPUT' || el.tagName === 'SELECT' || cs.textOverflow === 'ellipsis'
        if (!isInputOrEllipsis && el.scrollWidth > el.clientWidth + 2) {
          push('control-h-clip', el, `scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`)
        }
        if (el.matches('.mantine-Button-root, .gg-minibtn, .mantine-CloseButton-root')) {
          const eRect = el.getBoundingClientRect()
          const bT = parseFloat(cs.borderTopWidth) || 0
          const bR = parseFloat(cs.borderRightWidth) || 0
          const bB = parseFloat(cs.borderBottomWidth) || 0
          const bL = parseFloat(cs.borderLeftWidth) || 0
          const inner = el.querySelector('.mantine-Button-label, svg, span')
          if (inner && isVisible(inner)) {
            const iRect = inner.getBoundingClientRect()
            if (iRect.top < eRect.top + bT - 0.5 || iRect.bottom > eRect.bottom - bB + 0.5 || iRect.left < eRect.left + bL - 0.5 || iRect.right > eRect.right - bR + 0.5) {
              push('button-bevel-clip', el, `child box clipped against beveled border`)
            }
          }
        }
      }

      // 7. Beveled card & panel padding clearance
      const cardSel = '.gg-card, .gg-set-cards > section, .gg-note-card, .gg-empty, .gg-tile, main .mantine-Paper-root'
      for (const card of Array.from(document.querySelectorAll(cardSel))) {
        if (!isVisible(card)) continue
        const cs = getComputedStyle(card)
        const pt = parseFloat(cs.paddingTop)
        const pr = parseFloat(cs.paddingRight)
        const pb = parseFloat(cs.paddingBottom)
        const pl = parseFloat(cs.paddingLeft)
        if (pt < 8 || pr < 8 || pb < 8 || pl < 8) {
          push('card-bevel-padding', card, `padding=${pt}/${pr}/${pb}/${pl}px (< 8px inside 3px bevel)`)
        }
        if (cs.overflowX !== 'auto' && cs.overflowX !== 'scroll' && card.scrollWidth > card.clientWidth + 2) {
          push('card-overflow', card, `scrollWidth=${card.scrollWidth} > clientWidth=${card.clientWidth}`)
        }
      }

      // 8. Nested SplitPane side panel slot padding & header clearance
      for (const region of ['tree', 'meta', 'aside']) {
        const panel = document.querySelector(`[data-side-region='${region}']`)
        if (!panel || !isVisible(panel)) continue
        const header = panel.children[0]
        const slot = panel.children[1]
        if (header && isVisible(header)) {
          const hcs = getComputedStyle(header)
          if (parseFloat(hcs.paddingBottom) < 4) {
            push('nested-panel-header', header, `region=${region} header paddingBottom=${hcs.paddingBottom}`)
          }
        }
        if (slot && isVisible(slot)) {
          const scs = getComputedStyle(slot)
          const pt = parseFloat(scs.paddingTop)
          const pr = parseFloat(scs.paddingRight)
          const pb = parseFloat(scs.paddingBottom)
          const pl = parseFloat(scs.paddingLeft)
          if (pt < 4 || pr < 8 || pb < 8 || pl < 8) {
            push('nested-panel-slot-padding', slot, `region=${region} pad=${pt}/${pr}/${pb}/${pl}px`)
          }
        }
      }

      return violations
    },
    { route: routeLabel, viewport: viewportLabel },
  )
}

async function runStyleSpacingAudit(combo: ThemeCombo & { style: 'classic' | 'tournament' }, fullViewports: boolean) {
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

  const allViolations: SpacingViolation[] = []
  for (const r of routes) {
    await page.goto(`${base}${r.path}`)
    await expect(page.locator(r.readySelector).first()).toBeVisible({ timeout: 30_000 })
    allViolations.push(...(await auditClassicSpacing(r.path, '1600x900')))
  }

  if (fullViewports) {
    // Expanded Publish form + Command Palette check on /versions/[id]
    await page.goto(`${base}/versions/${versionId}`)
    await expect(page.getByTestId('publish-open')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('publish-open').click()
    await expect(page.getByTestId('publish-confirm')).toBeVisible({ timeout: 15_000 })
    allViolations.push(...(await auditClassicSpacing(`/versions/${versionId}#publish-form`, '1600x900')))
  } else {
    await page.goto(`${base}/`)
    await expect(page.locator(routes[0]!.readySelector).first()).toBeVisible({ timeout: 30_000 })
  }

  await page.getByTestId('palette-trigger').click()
  await expect(page.getByLabel('Command palette search')).toBeVisible({ timeout: 30_000 })
  allViolations.push(...(await auditClassicSpacing('command-palette', '1600x900')))
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('Command palette search')).toBeHidden({ timeout: 10_000 })

  // Desktop-edge width (1280x800) on key split screens
  await setWindowWidth(app, page, 1280, 800)
  for (const r of [routes[0]!, routes[2]!, routes[3]!, routes[16]!]) {
    await page.goto(`${base}${r.path}`)
    await expect(page.locator(r.readySelector).first()).toBeVisible({ timeout: 30_000 })
    allViolations.push(...(await auditClassicSpacing(r.path, '1280x800')))
  }

  // Narrow-window drawers (960x800)
  await setWindowWidth(app, page, 960, 800)
  await page.goto(`${base}/files/${photoFileId}`)
  await expect(page.getByTestId('sidebar-main').getByTestId('file-title')).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('drawer-open-sidebar').click()
  await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeVisible({ timeout: 15_000 })
  allViolations.push(...(await auditClassicSpacing('drawer-sidebar', '960x800')))
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeHidden({ timeout: 10_000 })

  if (fullViewports) {
    await page.getByTestId('drawer-open-meta').click()
    await expect(page.getByRole('dialog', { name: 'Details' })).toBeVisible({ timeout: 15_000 })
    allViolations.push(...(await auditClassicSpacing('drawer-meta', '960x800')))
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Details' })).toBeHidden({ timeout: 10_000 })

    await setWindowWidth(app, page, 768, 800)
    await page.goto(`${base}/settings`)
    await expect(page.getByTestId('sidebar-main').getByTestId('pref-theme')).toBeVisible({ timeout: 30_000 })
    allViolations.push(...(await auditClassicSpacing('/settings', '768x800')))
  }

  await setWindowWidth(app, page, 1600, 900)

  expect(allViolations, `${combo.style}/${combo.theme} spacing/padding/bevel violations:\n${JSON.stringify(allViolations, null, 2)}`).toEqual([])
}

test('classic theme has no margin, padding, bevel clipping, overlap, or overflow issues across screens and viewports', async () => {
  test.setTimeout(300_000)
  await runStyleSpacingAudit({ style: 'classic', theme: 'light' }, true)
})

test('tournament theme has no margin, padding, bevel clipping, overlap, or overflow issues and keeps sidebar footer visible at 1440x900', async () => {
  test.setTimeout(480_000)
  await runStyleSpacingAudit({ style: 'tournament', theme: 'light', palette: 'gold' }, false)
  await runStyleSpacingAudit({ style: 'tournament', theme: 'light', palette: 'ice' }, false)
  await runStyleSpacingAudit({ style: 'tournament', theme: 'dark', palette: 'ice' }, false)

  await setProfileTheme({ style: 'tournament', theme: 'light', palette: 'gold' })
  await setWindowWidth(app, page, 1440, 900)
  await page.route('**/runtime/tasks/sync-summary*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ unsent: 1, conflict: 0, remoteMissing: 0, pendingCreate: 0, queuedResend: 0 }),
    })
  })
  try {
    await page.goto(`${base}/`)
    await expect(page.getByTestId('shell-sync-summary')).toBeVisible({ timeout: 20_000 })
    const fit = await page.evaluate(() => {
      const sb = document.querySelector(".gg-side[data-side-region='sidebar']")
      const settings = document.querySelector(".gg-side[data-side-region='sidebar'] a[href='/settings']")
      if (!sb || !settings) return null
      const sRect = sb.getBoundingClientRect()
      const lRect = settings.getBoundingClientRect()
      return { settingsBottom: lRect.bottom, sidebarBottom: sRect.bottom }
    })
    expect(fit).not.toBeNull()
    expect(fit!.settingsBottom).toBeLessThanOrEqual(fit!.sidebarBottom + 1)
  } finally {
    await page.unroute('**/runtime/tasks/sync-summary*')
    await setWindowWidth(app, page, 1600, 900)
  }
})
