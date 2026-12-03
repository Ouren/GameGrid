/**
 * Whether GameGrid sends GitHub Issue Field values (one task, one issue: docs/integrations/github-hybrid-tasks.md).
 * Decided once, in Electron main, from main's own environment: never from a page or a project file. Main
 * passes its decision to the server (the server writer then sends the values), and main's writer refuses
 * values when it is off, whatever the server asks.
 *
 * On by default since 1.1.0, after the owner's real-GitHub test of Issue Fields. `GG_ISSUE_FIELD_WRITES=0` turns it off.
 */
export const ISSUE_FIELD_WRITES_ENV = 'GG_ISSUE_FIELD_WRITES'

/** The default when the variable isn't set. */
export const ISSUE_FIELD_WRITES_DEFAULT = true

/** `GG_ISSUE_FIELD_WRITES=1` turns sending on, `0` off; anything else, or unset, is the default. */
export function issueFieldWritesOn(env: Record<string, string | undefined>): boolean {
  const v = env[ISSUE_FIELD_WRITES_ENV]
  return v === '1' ? true : v === '0' ? false : ISSUE_FIELD_WRITES_DEFAULT
}
