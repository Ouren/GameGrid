/** Server component: the home page's project health, from the latest audit runs (naming plan §3.3). */
import { Group, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import type { AuditListEntry } from '@/audits/types'

import { countsText } from './auditView'
import { GameIcon } from './GameIcon'
import { Hint } from './PageHeader'
import { NamingBadge } from './NamingBadge'
import { NoProjectFolders } from './NoProjectFolders'

export function HealthSummary({ projectName, audits, hasFolders }: { projectName: string; audits: AuditListEntry[]; hasFolders: boolean }) {
  return (
    <section aria-labelledby="health-h" data-testid="health-summary" style={{ marginTop: 24 }}>
      <Group gap="xs" mb="xs">
        <GameIcon name="health" size={24} />
        <Title order={2} size="h3" id="health-h">
          Health of {projectName}
        </Title>
      </Group>
      {hasFolders ? <Hint>From each audit&rsquo;s latest run. Open an audit to see its findings.</Hint> : null}
      {!hasFolders ? (
        // Old runs over no files would read as "Clear": a false all clear is worse than no summary.
        <NoProjectFolders />
      ) : (
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {audits.map((a) => {
          const run = a.lastRun?.status === 'done' ? a.lastRun : null
          const worst = !run ? null : run.counts.error ? 'error' : run.counts.warning ? 'warning' : run.counts.info ? 'info' : 'pass'
          return (
            <li key={a.id} data-testid="health-item" data-audit={a.id} style={{ padding: '3px 0' }}>
              <Group gap="xs">
                {/* A run from before the folders changed vouches for nothing, least of all "Clear". */}
                {run?.stale ? <NamingBadge severity="warning" word="Out of date" testId="health-badge" /> : worst ? <NamingBadge severity={worst} word={worst === 'pass' ? 'Clear' : worst === 'info' ? 'Notes' : worst === 'error' ? 'Errors' : 'Warnings'} testId="health-badge" /> : null}
                <Link className="gg-link" href={`/audits?audit=${a.id}`}>
                  {a.title}
                </Link>
                <Text span size="sm">
                  {run?.stale ? 'the folders changed since the last run: run it again' : run ? countsText(run.counts) : a.lastRun ? 'not finished' : 'not run yet'}
                </Text>
              </Group>
            </li>
          )
        })}
      </ul>
      )}
    </section>
  )
}
