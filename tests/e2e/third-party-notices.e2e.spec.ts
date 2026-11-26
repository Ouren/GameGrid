/** The PACKAGED app serves the notices that shipped with it, libvips and its license texts included. */
import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { launchApp, packagedExecutable } from '../helpers/e2eApp'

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
    const shipped = path.join(path.dirname(packagedExecutable()), 'resources', 'server', 'THIRD_PARTY_NOTICES.txt')
    expect(text).toBe(fs.readFileSync(shipped, 'utf8'))
  } finally {
    await app.close()
  }
})
