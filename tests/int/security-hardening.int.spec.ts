import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { classifyExternalUrl } from '../../electron/externalUrl'
import { buildServerEnv } from '../../electron/serverEnv'
import payloadConfig from '../../next.config'
import { CodeFileRefusedError, localAdapter, NotAFileError } from '@/storage/local'
import { currentOs, OutsideRootError } from '@/storage/paths'
import type { MountedRoot, RelPath } from '@/storage/types'

const rel = (s: string) => s as RelPath

describe('Wave 1A security hardening', () => {
  describe('classifyExternalUrl', () => {
    it('auto-allows https github.com and subdomains without prompting', () => {
      expect(classifyExternalUrl('https://github.com/owner/repo')).toEqual({
        action: 'allow',
        url: 'https://github.com/owner/repo',
        host: 'github.com',
      })
      expect(classifyExternalUrl('https://docs.github.com/docs')).toEqual({
        action: 'allow',
        url: 'https://docs.github.com/docs',
        host: 'docs.github.com',
      })
    })

    it('requires confirmation with the target host for other https URLs', () => {
      expect(classifyExternalUrl('https://Example.COM/docs?a=1')).toEqual({
        action: 'confirm',
        url: 'https://example.com/docs?a=1',
        host: 'example.com',
      })
    })

    it('denies non-https schemes, embedded credentials, and malformed URLs', () => {
      expect(classifyExternalUrl('http://github.com/owner/repo')).toEqual({ action: 'deny', reason: 'protocol' })
      expect(classifyExternalUrl('file:///C:/Windows/win.ini')).toEqual({ action: 'deny', reason: 'protocol' })
      expect(classifyExternalUrl('javascript:alert(1)')).toEqual({ action: 'deny', reason: 'protocol' })
      expect(classifyExternalUrl('https://user:pass@github.com/repo')).toEqual({ action: 'deny', reason: 'protocol' })
      expect(classifyExternalUrl('not a url')).toEqual({ action: 'deny', reason: 'invalid-url' })
    })
  })

  describe('buildServerEnv', () => {
    it('keeps allowlisted runtime keys and strips unrelated parent secrets', () => {
      const built = buildServerEnv(
        {
          Path: 'C:\\Windows\\System32',
          TEMP: 'C:\\Temp',
          GG_USER_DATA_DIR: 'C:\\Data',
          LC_ALL: 'en_US.UTF-8',
          AWS_SECRET_ACCESS_KEY: 'top-secret-aws',
          GITHUB_TOKEN: 'ghp_secret',
          OPENAI_API_KEY: 'sk-secret',
        },
        { NODE_ENV: 'production', PORT: '45123' },
      )
      expect(built.Path).toBe('C:\\Windows\\System32')
      expect(built.TEMP).toBe('C:\\Temp')
      expect(built.GG_USER_DATA_DIR).toBe('C:\\Data')
      expect(built.LC_ALL).toBe('en_US.UTF-8')
      expect(built.NODE_ENV).toBe('production')
      expect(built.PORT).toBe('45123')
      expect(built.AWS_SECRET_ACCESS_KEY).toBeUndefined()
      expect(built.GITHUB_TOKEN).toBeUndefined()
      expect(built.OPENAI_API_KEY).toBeUndefined()
    })
  })

  describe('next.config.ts security headers', () => {
    it('defines an app-wide CSP while exempting static assets and sandboxed file responses', async () => {
      const rules = (await payloadConfig.headers?.()) ?? []
      const cspRule = rules.find((r) => r.headers.some((h) => h.key === 'Content-Security-Policy'))
      expect(cspRule).toBeDefined()
      const csp = cspRule!.headers.find((h) => h.key === 'Content-Security-Policy')!.value
      expect(csp).toContain("default-src 'self'")
      expect(csp).toContain("connect-src 'self' blob: data:")
      expect(csp).toContain("object-src 'none'")
      expect(csp).toContain("frame-ancestors 'none'")
      expect(cspRule!.headers).toContainEqual({ key: 'X-Frame-Options', value: 'DENY' })
      expect(cspRule!.headers).toContainEqual({ key: 'X-Content-Type-Options', value: 'nosniff' })
      expect(cspRule!.headers).toContainEqual({ key: 'Referrer-Policy', value: 'no-referrer' })

      // Next.js compiles source regexes strictly; confirm the exclusion groups remain intact.
      expect(cspRule!.source).toContain('?!_next/static|files/[^/]+/(?:raw|thumbnail|image)')
    })
  })

  describe('localAdapter fd-verified reads', () => {
    let base: string
    let root: string
    let outside: string
    let mounted: MountedRoot

    beforeAll(async () => {
      base = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-sec-local-'))
      root = path.join(base, 'root')
      outside = path.join(base, 'outside')
      fs.mkdirSync(root, { recursive: true })
      fs.mkdirSync(outside, { recursive: true })
      fs.writeFileSync(path.join(root, 'texture.png'), 'PNG_BYTES_OK')
      fs.writeFileSync(path.join(root, 'script.ts'), 'export const x = 1\n')
      fs.writeFileSync(path.join(outside, 'secret.png'), 'OUTSIDE_SECRET')
      mounted = await localAdapter.mount({
        id: 'sec-test',
        name: 'SecTest',
        caseSensitive: 'auto',
        mappings: { [currentOs()]: root },
      })
    })

    afterAll(async () => {
      await mounted?.unmount()
      fs.rmSync(base, { recursive: true, force: true })
    })

    it('reads and hashes regular files inside root', async () => {
      const bytes = await mounted.readBytes(rel('texture.png'))
      expect(Buffer.from(bytes).toString('utf8')).toBe('PNG_BYTES_OK')

      const stream = await mounted.openRead(rel('texture.png'))
      const reader = stream.getReader()
      const chunks: Uint8Array[] = []
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) chunks.push(value)
      }
      expect(Buffer.concat(chunks).toString('utf8')).toBe('PNG_BYTES_OK')

      const digest = await mounted.hash(rel('texture.png'))
      expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/)
    })

    it('refuses reading code files while still allowing content hashing', async () => {
      await expect(mounted.readBytes(rel('script.ts'))).rejects.toThrow(CodeFileRefusedError)
      await expect(mounted.openRead(rel('script.ts'))).rejects.toThrow(CodeFileRefusedError)
      await expect(mounted.hash(rel('script.ts'))).resolves.toMatch(/^sha256:[0-9a-f]{64}$/)
    })

    it('refuses path traversal and symlinks pointing outside root', async () => {
      await expect(mounted.readBytes(rel('../outside/secret.png'))).rejects.toThrow()
      const linkPath = path.join(root, 'escape-link')
      let created = false
      try {
        fs.symlinkSync(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
        created = true
      } catch {
        created = false
      }
      if (created) {
        await expect(mounted.readBytes(rel('escape-link/secret.png'))).rejects.toThrow(OutsideRootError)
        try {
          fs.symlinkSync(path.join(root, 'texture.png'), path.join(root, 'file-link.png'), 'file')
          await expect(mounted.readBytes(rel('file-link.png'))).rejects.toThrow(NotAFileError)
        } catch {
          // Windows without Developer Mode may disallow file symlinks.
        }
      }
    })
  })
})
