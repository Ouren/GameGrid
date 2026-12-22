/** Server component: the home page's project health, from the latest audit runs (naming plan §3.3). */
import { Group, Paper, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React from 'react'

import type { AuditListEntry } from '@/audits/types'

import { GameIcon } from './GameIcon'
import { NamingBadge } from './NamingBadge'
import { NoProjectFolders } from './NoProjectFolders'

function countsText(c: { error: number; warning: number; info: number }): string {
  const part = (n: number, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : null)
  return [part(c.error, 'error', 'errors'), part(c.warning, 'warning', 'warnings'), part(c.info, 'note', 'notes')].filter(Boolean).join(', ') || 'nothing found'
}

export function HealthSummary({ projectName, audits, hasFolders }: { projectName: string; audits: AuditListEntry[]; hasFolders: boolean }) {
  return (
    <Paper component="section" aria-labelledby="health-h" data-testid="health-summary" withBorder bg="var(--gg-card)" radius="md" p="sm" mt="md">
      <Group gap="xs" mb="xs">
        <GameIcon name="health" size={20} />
        <Title order={2} size="h4" id="health-h">
          Health of {projectName}
        </Title>
      </Group>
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
                  <Link prefetch={false} className="gg-link" href={`/audits?audit=${a.id}`}>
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
    </Paper>
  )
}
