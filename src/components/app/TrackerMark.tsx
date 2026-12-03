import React from 'react'

/**
 * The mark of the service a task or a folder is connected to, drawn in the current text colour so it follows light
 * and dark. Each tracker has its own icon name here, so another service can bring its own mark later.
 *
 * 'github' is the GitHub mark from GitHub's Octicons (MIT, Copyright (c) 2026 GitHub Inc.): the path of
 * github-mark/mark-github-24.svg, unchanged (see github-mark/CREDITS.md; a test keeps the two equal). The GitHub name
 * and mark are GitHub's trademarks and GameGrid is not affiliated with GitHub. It is decorative unless it stands
 * alone: then pass label, and its name is announced.
 */
export type Tracker = 'github'

/** The Octicons mark-github-24 path, exactly. */
export const GITHUB_MARK_PATH = 'M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943'

const MARKS: Record<Tracker, { path: string; name: string }> = {
  github: { path: GITHUB_MARK_PATH, name: 'GitHub' },
}

export function TrackerMark({ tracker = 'github', size = 16, label, testId }: { tracker?: Tracker; size?: number | string; /** Set when the mark stands alone (no text beside it): it is then named. */ label?: boolean; testId?: string }) {
  const mark = MARKS[tracker]
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      focusable="false"
      data-testid={testId ?? 'tracker-mark'}
      data-tracker={tracker}
      style={{ flex: 'none', verticalAlign: '-0.15em' }}
      {...(label ? { role: 'img', 'aria-label': mark.name } : { 'aria-hidden': true })}
    >
      <path d={mark.path} />
    </svg>
  )
}

/** The tracker a service name stands for ('GitHub' gives 'github'), or undefined for a service with no mark. */
export const trackerOf = (name: string): Tracker | undefined => (name.trim().toLowerCase() === 'github' ? 'github' : undefined)

/**
 * The text of a header about an outside service, with that service's mark before it at the heading's own size. The
 * mark is decorative: the heading text already names the service.
 */
export function ServiceTitle({ tracker = 'github', children }: { tracker?: Tracker; children: React.ReactNode }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4em' }} data-testid="service-title">
      <TrackerMark tracker={tracker} size="1em" />
      <span>{children}</span>
    </span>
  )
}
