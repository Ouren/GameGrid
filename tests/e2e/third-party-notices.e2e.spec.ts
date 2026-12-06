/** The PACKAGED app serves the notices that shipped with it, libvips and its license texts included. */
import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { ensureProfile, launchApp, packagedExecutable } from '../helpers/e2eApp'

test('Settings > Credits shows the notices only when asked, in a box the keyboard can reach', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-notices-ui-e2e-'))
  const { app, page, base } = await launchApp(userData)
  try {
    await ensureProfile(page, base, 'Tester')
    const asked: string[] = []
    page.on('request', (r) => {
      if (r.url().includes('/runtime/third-party-notices')) asked.push(r.url())
    })
    await page.goto(`${base}/settings`, { waitUntil: 'networkidle' })
    const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string }
    await expect(page.getByTestId('app-version')).toHaveText(`GameGrid ${version}`)
    const toggle = page.getByTestId('notices-toggle')
    await expect(toggle).toHaveText('Show third-party notices')
    await expect(page.getByTestId('notices-text')).toHaveCount(0)
    expect(asked, 'nothing is asked for before the click').toEqual([])
    await toggle.click()
    const box = page.getByRole('region', { name: 'Third-party license notices' })
    await expect(box).toContainText('GNU Lesser General Public License, version 3')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByTestId('notices-status')).toHaveText('Notices loaded.')
    expect(asked).toHaveLength(1)
    await toggle.press('Tab')
    await expect(box).toBeFocused()
    await toggle.click()
    await expect(box).toBeHidden()
  } finally {
    await app.close()
  }
})

test('the packaged app ships and serves the third-party notices', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-notices-e2e-'))
  const { app, page, base } = await launchApp(userData)
  try {
    const res = await page.request.get(`${base}/runtime/third-party-notices`)
    expect(res.status()).toBe(200)
    expect(res.headers()['content-type']).toBe('text/plain; charset=utf-8')
    const text = await res.text()
    for (const part of ['libvips', 'GNU Lesser General Public License, version 3', 'END OF TERMS AND CONDITIONS', '\n=== sharp@', '\n=== zod@', '\n=== next@', '\n=== react@']) {
      expect(text).toContain(part)
    }
    // Next's own copies of other packages are listed, and the MPL image generator GameGrid does not use is gone.
    expect(text).toContain('\n=== next/dist/compiled/semver@')
    expect(text).not.toContain('attached to the same GitHub Release')
    expect(text).toContain('  cairo 1.18.6 (Mozilla Public License 1.1): https://cairographics.org/releases/cairo-1.18.6.tar.xz (SHA-256 ')
    // Payload's image route is off: it must refuse, not fail on the generator the build deleted.
    const og = await page.request.get(`${base}/api/og?title=GameGrid`)
    expect(og.status()).toBe(400)
    expect(await og.json()).toEqual({ error: 'Open Graph images are disabled' })
    expect(await (await page.request.get(`${base}/admin`)).text()).not.toContain('/api/og')
    const server = path.join(path.dirname(packagedExecutable()), 'resources', 'server')
    expect(fs.existsSync(path.join(server, 'node_modules', 'next', 'dist', 'compiled', '@vercel', 'og'))).toBe(false)
    expect(text).toBe(fs.readFileSync(path.join(server, 'THIRD_PARTY_NOTICES.txt'), 'utf8'))
  } finally {
    await app.close()
  }
})
