import { describe, expect, it } from 'vitest'

import { githubActionsUrl, runReleaseTag } from '../../scripts/release-tag.mjs'

function makeHarness(overrides: Record<string, unknown> = {}) {
  const calls: string[][] = []
  const logs: string[] = []
  const state = {
    branch: 'main',
    status: '',
    localTag: '',
    remoteTag: '',
    remoteUrl: 'https://github.com/example-owner/example-repo.git',
    packageVersion: '1.2.0',
    changelog: '## 1.2.0\n\nRelease notes here.\n',
    ...overrides,
  }
  const git = (args: string[]) => {
    calls.push(args)
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return state.branch
    if (args[0] === 'status' && args[1] === '--porcelain') return state.status
    if (args[0] === 'tag' && args[1] === '-l') return state.localTag
    if (args[0] === 'ls-remote') return state.remoteTag
    if (args[0] === 'remote' && args[1] === 'get-url') return state.remoteUrl
    return ''
  }
  const readFile = (rel: string) => {
    if (rel === 'package.json') return JSON.stringify({ version: state.packageVersion })
    if (rel === 'CHANGELOG.md') return state.changelog ?? ''
    throw new Error(`unexpected read: ${rel}`)
  }
  const exists = (rel: string) => (rel === 'CHANGELOG.md' ? state.changelog !== null : true)
  return { calls, logs, git, readFile, exists, log: (m: string) => logs.push(m) }
}

describe('release-tag', () => {
  it('parses https and ssh GitHub remote URLs into Actions URLs', () => {
    expect(githubActionsUrl('https://github.com/example-owner/example-repo.git')).toBe(
      'https://github.com/example-owner/example-repo/actions',
    )
    expect(githubActionsUrl('git@github.com:example-owner/example-repo.git')).toBe(
      'https://github.com/example-owner/example-repo/actions',
    )
    expect(githubActionsUrl('https://example.com/repo.git')).toBeNull()
  })

  it('pushes main alone, tags, pushes refs/tags/vX.Y.Z, and prints the Actions URL', () => {
    const h = makeHarness()
    const res = runReleaseTag({ tag: 'v1.2.0', git: h.git, readFile: h.readFile, exists: h.exists, log: h.log })
    expect(res).toEqual({ tag: 'v1.2.0', actionsUrl: 'https://github.com/example-owner/example-repo/actions' })
    expect(h.calls).toContainEqual(['push', 'origin', 'main'])
    expect(h.calls).toContainEqual(['tag', 'v1.2.0'])
    expect(h.calls).toContainEqual(['push', 'origin', 'refs/tags/v1.2.0'])
    expect(h.calls.some((c) => c[0] === 'push' && c.includes('--tags'))).toBe(false)
    expect(h.logs[0]).toContain('https://github.com/example-owner/example-repo/actions')
  })

  it('refuses when not on main', () => {
    const h = makeHarness({ branch: 'v1.2/feature' })
    expect(() => runReleaseTag({ tag: 'v1.2.0', ...h })).toThrow('must be on branch "main"')
  })

  it('refuses when the working tree is dirty', () => {
    const h = makeHarness({ status: ' M package.json' })
    expect(() => runReleaseTag({ tag: 'v1.2.0', ...h })).toThrow('working tree is not clean')
  })

  it('refuses when release-notes checks fail', () => {
    const h = makeHarness({ packageVersion: '1.1.4' })
    expect(() => runReleaseTag({ tag: 'v1.2.0', ...h })).toThrow('package.json has version 1.1.4')
  })

  it('refuses when the tag already exists locally or on origin', () => {
    const local = makeHarness({ localTag: 'v1.2.0' })
    expect(() => runReleaseTag({ tag: 'v1.2.0', ...local })).toThrow('already exists locally')
    const remote = makeHarness({ remoteTag: 'abc123\trefs/tags/v1.2.0' })
    expect(() => runReleaseTag({ tag: 'v1.2.0', ...remote })).toThrow('already exists on origin')
  })
})
