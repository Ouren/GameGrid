/**
 * The Files toolbar no longer has a Folders button: the folder tree panel is collapsed and opened by its own
 * control (« / » on the panel's edge, and the ] key). Source-text checks of FileBrowser.tsx and SplitPane.tsx.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('the Files toolbar', () => {
  it('has no Folders toggle button', () => {
    const src = read('src/components/app/FileBrowser.tsx')
    expect(src).not.toContain('files-folders-toggle')
    expect(src).not.toContain('Hide the folder tree')
  })

  it('leaves the panel its own collapse and expand control, keyboard-reachable, with the ] shortcut named', () => {
    const src = read('src/components/app/SplitPane.tsx')
    expect(src).toContain('data-testid={`collapse-${region}`}')
    expect(src).toContain('aria-keyshortcuts={key}')
    expect(src).toContain("`${open ? 'Collapse' : 'Expand'} ${label}`")
  })
})
