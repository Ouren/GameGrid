/**
 * A header about an outside service shows that service's mark before its text, decorative and in the text colour.
 * Modules under test: TrackerMark.tsx (ServiceTitle, trackerOf), WriteSetup.tsx.
 */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MantineProvider } from '@mantine/core'
import { describe, expect, it } from 'vitest'

import { ServiceTitle, trackerOf } from '@/components/app/TrackerMark'
import { WriteSetup } from '@/components/tasks/github/WriteSetup'

describe('service headers', () => {
  it('draws the GitHub mark before the text, hidden from readers', () => {
    const html = renderToStaticMarkup(React.createElement(ServiceTitle, { tracker: 'github', children: 'GitHub issues' }))
    expect(html).toContain('data-tracker="github"')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('fill="currentColor"')
    expect(html.indexOf('<svg')).toBeLessThan(html.indexOf('GitHub issues'))
  })
  it('maps a service name to its tracker', () => {
    expect(trackerOf('GitHub')).toBe('github')
    expect(trackerOf('Elsewhere')).toBeUndefined()
  })
  it('puts the mark in the Allow edits header', () => {
    const el = React.createElement(WriteSetup, { permission: 'unknown', repos: [], allowed: false, onAllow: () => {}, onTurnOff: () => {} } as never)
    const html = renderToStaticMarkup(React.createElement(MantineProvider, { env: 'test' }, el))
    expect(html).toMatch(/<h4[^>]*>.*data-tracker="github".*Allow edits to GitHub/s)
  })
})
