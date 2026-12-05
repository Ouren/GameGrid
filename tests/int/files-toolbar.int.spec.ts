/**
 * The Files toolbar has no Folders toggle, no redundant Sort select or Refresh button, uses a flex layout
 * in place of a hard-coded viewport subtraction, and shows the Modified column header.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('the Files toolbar', () => {
  it('has no Folders toggle, Sort select, Refresh button, or calc(100vh - 245px), and includes col-modified', () => {
    const src = read('src/components/app/FileBrowser.tsx')
    expect(src).not.toContain('files-folders-toggle')
    expect(src).not.toContain('Hide the folder tree')
    expect(src).not.toContain('sort-select')
    expect(src).not.toContain('files-refresh')
    expect(src).not.toContain('calc(100vh - 245px)')
    expect(src).toContain('col-modified')
  })

  it('leaves the panel its own collapse and expand control, keyboard-reachable, with the ] shortcut named', () => {
    const src = read('src/components/app/SplitPane.tsx')
    expect(src).toContain('data-testid={`collapse-${region}`}')
    expect(src).toContain('aria-keyshortcuts={key}')
    expect(src).toContain("`${open ? 'Collapse' : 'Expand'} ${label}`")
  })
})
