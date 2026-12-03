/**
 * The "linked" badge on the Sources table: what it says, names and points at, for a source whose git
 * repositories are linked to a remote. An origin suggestion is not a link.
 */
import { MantineProvider } from '@mantine/core'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { LinkedBadge } from '@/components/app/SourceLinked'
import { GIT_SECTION_ID, linksUrl, repoCardId, summariseLinks } from '@/components/app/sourceLinks'

const row = (id: number, rootRelPath: string, githubRepo: string | null | undefined, extra: Record<string, unknown> = {}) => ({ id, rootRelPath, githubRepo, ...extra })

describe('what a source’s repositories add up to', () => {
  it('is nothing when no repository is linked', () => {
    expect(summariseLinks([])).toBeNull()
    expect(summariseLinks([row(1, 'a', null), row(2, 'b', undefined), row(3, 'c', ''), row(4, 'd', '  ')])).toBeNull()
  })

  it('does not count an origin suggestion as a link', () => {
    expect(summariseLinks([row(1, 'a', null, { originSuggestion: 'owner/name' })])).toBeNull()
  })

  it('names the one linked repository, and points at its row', () => {
    expect(summariseLinks([row(7, 'game', 'owner/name'), row(8, 'tools', null)])).toEqual({
      count: 1,
      text: 'linked',
      label: 'Linked to GitHub: owner/name',
      href: `#${repoCardId(7)}`,
      repos: [{ service: 'GitHub', name: 'owner/name', repoId: '7' }],
    })
  })

  it('counts several, names each, and points at the list', () => {
    const s = summariseLinks([row(2, 'b', 'owner/two'), row(1, 'a', 'owner/one'), row(3, 'c', null)])!
    expect(s.text).toBe('linked (2)')
    expect(s.label).toBe('Linked (2): GitHub: owner/one, GitHub: owner/two')
    // What is drawn is the start of the name, so saying it clicks the badge.
    expect(s.label.toLowerCase().startsWith(s.text)).toBe(true)
    expect(s.href).toBe(`#${GIT_SECTION_ID}`)
  })

  it('lists at most five names in the label, and says how many more', () => {
    const rows = Array.from({ length: 8 }, (_, i) => row(i + 1, `r${i}`, `owner/n${i}`))
    const s = summariseLinks(rows)!
    expect(s.text).toBe('linked (8)')
    expect(s.label).toContain('owner/n4')
    expect(s.label).not.toContain('owner/n5')
    expect(s.label.endsWith('and 3 more')).toBe(true)
  })

  it('ignores a value that is not owner/name, so nothing odd reaches a label', () => {
    expect(summariseLinks([row(1, 'a', '<b>x</b>'), row(2, 'b', 'owner/name extra')])).toBeNull()
  })
})

describe('more linked repositories than the request returns', () => {
  it('counts the server’s total, not just the rows it sent', () => {
    const s = summariseLinks([row(1, 'a', 'o/a'), row(2, 'b', 'o/b')], 140)!
    expect(s.text).toBe('linked (140)')
    expect(s.label.endsWith('and 138 more')).toBe(true)
  })
})

describe('the request that lists a source’s links', () => {
  it('asks only for this source’s linked repositories, and for nothing else', () => {
    const url = linksUrl('12')
    expect(url).toContain('where[sourceId][equals]=12')
    expect(url).toContain('where[githubRepo][exists]=true')
    expect(url).toContain('select[githubRepo]=true')
    expect(url.startsWith('/api/git-repos?')).toBe(true)
    expect(linksUrl('a&b')).toContain('where[sourceId][equals]=a%26b')
  })
})

describe.each(['light', 'dark'] as const)('the badge drawn in the %s scheme', (scheme) => {
  const draw = (rows: ReturnType<typeof row>[]) =>
    renderToStaticMarkup(React.createElement(MantineProvider, { forceColorScheme: scheme }, React.createElement(LinkedBadge, { summary: summariseLinks(rows) })))

  it('says "linked", names the repository for a screen reader and on hover, and links to its row', () => {
    const html = draw([row(7, 'game', 'owner/name')])
    expect(html).toContain('>linked<')
    expect(html).toContain('aria-label="Linked to GitHub: owner/name"')
    expect(html).toContain('title="Linked to GitHub: owner/name"')
    expect(html).toContain(`href="#${repoCardId(7)}"`)
    expect(html).toContain('data-testid="source-linked"')
    // The mark sits beside the word, hidden from a screen reader (the name already says GitHub).
    expect(html).toMatch(/<svg[^>]*data-tracker="github"[^>]*aria-hidden="true"/)
    // The gap before it belongs to the badge, so a row with nothing linked has none.
    expect(html).toMatch(/margin-inline-start|--badge-/)
  })

  it('shows the count for several', () => {
    expect(draw([row(1, 'a', 'o/a'), row(2, 'b', 'o/b')])).toContain('>linked (2)<')
  })

  it('draws nothing when nothing is linked', () => {
    expect(draw([row(1, 'a', null)])).not.toContain('source-linked')
  })
})
