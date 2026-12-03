/**
 * All the GitHub settings live in one place, Settings > Connections > GitHub. The project's issues sit under the
 * account, in the same section; Settings > Tasks keeps only the review default, labels and milestones.
 * Source-text checks, like the other settings layout tests.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('where the GitHub settings live', () => {
  const form = read('src/components/app/SettingsForm.tsx')
  const tasks = read('src/components/app/TaskSettings.tsx')

  it('puts the project’s GitHub issues inside the GitHub section, after the account', () => {
    const section = form.slice(form.indexOf('aria-labelledby="h-gh"'), form.indexOf('id="g-app"'))
    expect(section.indexOf('<GithubConnect />')).toBeGreaterThan(-1)
    expect(section.indexOf('<TaskGithubSettings')).toBeGreaterThan(section.indexOf('<GithubConnect />'))
    expect(section).toContain('tgh-no-project')
  })

  it('no longer shows them under Tasks, which keeps its labels and milestones', () => {
    expect(tasks).not.toContain('TaskGithubSettings')
    expect(tasks).toContain('Milestones')
  })

  it('points the old places at the new one', () => {
    expect(read('src/components/tasks/github/TaskGithubPanel.tsx')).toContain('Settings, Connections, GitHub')
    expect(read('src/components/tasks/sync/syncView.ts')).not.toContain('Settings > Tasks')
  })
})
