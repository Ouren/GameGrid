/**
 * The New label box on the task page: what a typed name means (checkLabelName), and the link back from
 * Settings > Connections > GitHub, which says where labels are added. The page itself is in the e2e specs.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { LABEL_MAX, checkLabelName } from '@/components/app/NewTaskLabel'

const labels = [
  { id: 1, name: 'Rigging' },
  { id: 2, name: 'ui' },
]

describe('checkLabelName', () => {
  it('refuses an empty name and one that is too long', () => {
    expect(checkLabelName('   ', labels)).toEqual({ kind: 'empty' })
    expect(checkLabelName('x'.repeat(LABEL_MAX + 1), labels)).toEqual({ kind: 'too-long' })
    expect(checkLabelName('x'.repeat(LABEL_MAX), labels)).toEqual({ kind: 'new', name: 'x'.repeat(LABEL_MAX) })
  })

  it('points at the existing label for a name that differs only in case or spaces', () => {
    expect(checkLabelName(' rigging ', labels)).toEqual({ kind: 'exists', id: 1 })
    expect(checkLabelName('UI', labels)).toEqual({ kind: 'exists', id: 2 })
  })

  it('treats anything else as new, trimmed', () => {
    expect(checkLabelName('  props ', labels)).toEqual({ kind: 'new', name: 'props' })
  })
})

describe('where the box and its link are', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
  it('puts the box inside the Labels group, whether or not the project has labels', () => {
    const src = read('src/components/app/TaskDetail.tsx')
    expect(src).toMatch(/footer=\{\s*<>\s*<NewTaskLabel/)
    expect(src).not.toContain('Add labels for this project in')
  })
  it('links the GitHub settings back to where labels are added, and says what Send does', () => {
    const src = read('src/components/app/SettingsForm.tsx')
    const at = src.indexOf('tgh-labels-link')
    expect(at).toBeGreaterThan(src.indexOf('aria-labelledby="h-gh"'))
    expect(src.slice(at, at + 600)).toMatch(/href="\/tasks"[\s\S]*created on GitHub when you press Send/)
  })
})

describe('the label box and a task that cannot be sent', () => {
  it('promises the next Send only when the task has a tracker to send to', () => {
    const box = readFileSync(join(process.cwd(), 'src/components/app/NewTaskLabel.tsx'), 'utf8')
    expect(box).toContain("sendable ? ' It goes to GitHub with the next Send.' : ''")
    expect(readFileSync(join(process.cwd(), 'src/components/app/TaskDetail.tsx'), 'utf8')).toContain('sendable={sync.view !== null}')
  })
})
