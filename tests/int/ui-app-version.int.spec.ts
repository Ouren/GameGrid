// @vitest-environment node
import { MantineProvider } from '@mantine/core'
import fs from 'fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppVersion } from '@/components/app/AppVersion'

import nextConfig from '../../next.config'

const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string }

describe('the version in Settings > Credits', () => {
  afterEach(() => vi.unstubAllEnvs())

  it("is package.json's, put in by the build", () => {
    expect(nextConfig.env?.NEXT_PUBLIC_GG_VERSION).toBe(version)
  })

  it('reads "GameGrid <version>"', () => {
    vi.stubEnv('NEXT_PUBLIC_GG_VERSION', version)
    const html = renderToStaticMarkup(createElement(MantineProvider, null, createElement(AppVersion)))
    expect(html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!-- -->/g, '').replace(/<[^>]+>/g, '')).toBe(`GameGrid ${version}`)
  })

  it('is in the Credits section', () => {
    const form = fs.readFileSync('src/components/app/SettingsForm.tsx', 'utf8')
    const credits = form.slice(form.indexOf('data-testid="settings-credits"'))
    expect(credits.slice(0, credits.indexOf('</section>'))).toContain('<AppVersion />')
  })
})
