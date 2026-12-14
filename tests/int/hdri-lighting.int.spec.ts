import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { DEFAULT_VIEWPORT } from '@/prefs/constants'
import { LIGHTING_PRESET_DATA } from '@/preview/lightingPresets'
import { defaultViewport, LIGHTING_PRESETS, LIGHTING_SOURCES, parseViewport, viewportSchema } from '@/preview/viewport'

describe('offline CC0 HDRI environment presets', () => {
  it('bundles valid Radiance .hdr files and CC0 credits for all 5 lighting presets', () => {
    const credits = fs.readFileSync(path.join(process.cwd(), 'public', 'env', 'CREDITS.md'), 'utf8')
    const license = fs.readFileSync(path.join(process.cwd(), 'public', 'env', 'LICENSE-CC0.txt'), 'utf8')
    expect(license).toContain('CC0 1.0 Universal')

    for (const id of LIGHTING_PRESETS) {
      const preset = LIGHTING_PRESET_DATA[id]
      expect(preset.hdriPath).toBe(`/env/${id}.hdr`)
      expect(preset.hdriIntensity).toBeGreaterThan(0)
      expect(preset.hdriLabel).toBeTruthy()
      const diskPath = path.join(process.cwd(), 'public', preset.hdriPath.replace(/^\/+/, ''))
      expect(fs.existsSync(diskPath), `${diskPath} should exist`).toBe(true)
      const buf = fs.readFileSync(diskPath)
      expect(buf.length).toBeGreaterThan(100_000)
      expect(buf.subarray(0, 10).toString('ascii')).toBe('#?RADIANCE')
      expect(credits).toContain(`${id}.hdr`)
    }
  })

  it('keeps DEFAULT_VIEWPORT in sync with defaultViewport() and clamps HDRI viewport fields', () => {
    expect(DEFAULT_VIEWPORT).toEqual(defaultViewport())
    expect(viewportSchema.safeParse(defaultViewport()).success).toBe(true)
    expect(defaultViewport().lighting).toMatchObject({
      preset: 'neutral',
      source: 'hdri',
      rotationDeg: 0,
      envIntensity: 1,
      backgroundBlur: 0.15,
    })

    for (const src of LIGHTING_SOURCES) {
      expect(parseViewport({ lighting: { source: src } }).lighting.source).toBe(src)
    }
    expect(parseViewport({ lighting: { source: 'invalid-src', envIntensity: 99, backgroundBlur: -2 } }).lighting).toMatchObject({
      source: 'hdri',
      envIntensity: 1,
      backgroundBlur: 0.15,
    })
    expect(parseViewport({ lighting: { source: 'studio', envIntensity: 1.8, backgroundBlur: 0.4 } }).lighting).toMatchObject({
      source: 'studio',
      envIntensity: 1.8,
      backgroundBlur: 0.4,
    })
  })
})
