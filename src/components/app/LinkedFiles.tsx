import { Text, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

/** How File IO's linker found a pair, in plain words. */
const RULE_TEXT: Record<string, string> = {
  'same-folder': 'same name, same folder',
  'parent-source': 'same name, in the parent source folder',
  'sibling-source': 'same name, in a source folder beside it',
}

export interface LinkedFile {
  id: number
  name: string
  relPath: string
  rule: string
  /** An export that is older than a file it was made from. */
  stale?: boolean
}

/** "This export is out of date": shape + words + colour, never colour alone. */
export function StaleBadge({ testId = 'stale-badge' }: { testId?: string }) {
  return (
    <span data-testid={testId} title="A file this was made from has changed since the export was written" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: '2px solid var(--mantine-color-orange-7)', borderRadius: 4, padding: '0 6px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
      <span aria-hidden="true">{'▲'}</span> Stale export
    </span>
  )
}

function List({ id, title, files, testId, total = files.length }: { id: string; title: string; files: LinkedFile[]; testId: string; total?: number }) {
  return (
    <section aria-labelledby={id}>
      <Title order={2} size="h3" id={id} mb="xs">
        {title}
      </Title>
      <ul data-testid={testId} style={{ margin: 0, paddingLeft: 18 }}>
        {files.map((f) => (
          <li key={f.id} data-testid={`${testId}-item`} data-rule={f.rule} style={{ overflowWrap: 'anywhere' }}>
            <Link prefetch={false} className="gg-link" href={`/files/${f.id}`}>
              {f.name}
            </Link>{' '}
            {f.stale ? <StaleBadge testId="linked-stale-badge" /> : null}
            <Text size="xs" c="dimmed">
              {f.relPath} &middot; matched by {RULE_TEXT[f.rule] ?? f.rule}
            </Text>
          </li>
        ))}
      </ul>
      {total > files.length ? (
        <Text size="sm" mt={4}>
          Showing {files.length} of {total}, stale exports first.
        </Text>
      ) : null}
    </section>
  )
}

/** "Made from" (the authoring files behind this export) and "Exports" (what was made from this file). Nothing when there are no links. */
export function LinkedFiles({ madeFrom, exports, exportsTotal }: { madeFrom: LinkedFile[]; exports: LinkedFile[]; exportsTotal?: number }) {
  return (
    <>
      {madeFrom.length ? <List id="from-h" title="Made from" files={madeFrom} testId="made-from" /> : null}
      {exports.length ? <List id="exp-h" title="Exports" files={exports} testId="exports-list" total={exportsTotal} /> : null}
    </>
  )
}
