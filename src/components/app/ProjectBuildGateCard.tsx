'use client'

import { Alert, Badge, Button, Card, Group, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useState, useTransition } from 'react'

import { formatBuildGateMarkdown, type ProjectBuildGate, type ShipVerdict } from '@/model/buildGateView'
import { formatCountCompact } from '@/model/fileSpecs'
import { usePrefs } from '@/prefs/PrefsProvider'

import { formatSize } from './format'
import { createReviewPlaylistAction } from './reviewQueueActions'

const VERDICT_UI: Record<ShipVerdict, { label: string; color: string; glyph: string }> = {
  ready: { label: 'Ready to ship', color: 'green', glyph: '✓' },
  warn: { label: 'Warnings', color: 'orange', glyph: '▲' },
  blocked: { label: 'Blocked', color: 'red', glyph: '!' },
}

export function ProjectBuildGateCard({ gate, projectName }: { gate: ProjectBuildGate | null; projectName: string }) {
  const router = useRouter()
  const { prefs } = usePrefs()
  const sizeMode = prefs.units.fileSize
  const [copied, setCopied] = useState(false)
  const [queuePending, startQueue] = useTransition()
  const [queueError, setQueueError] = useState<string | null>(null)

  if (!gate) return null
  const v = VERDICT_UI[gate.verdict]

  const copyReport = async () => {
    const md = formatBuildGateMarkdown(gate, projectName)
    await navigator.clipboard?.writeText(md).catch(() => undefined)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const createBlockerQueue = () => {
    if (gate.allUnapprovedVersionIds.length === 0) return
    setQueueError(null)
    startQueue(async () => {
      const res = await createReviewPlaylistAction({
        name: `${projectName} — Ship Blockers`,
        kind: 'manual',
        versionIds: gate.allUnapprovedVersionIds,
      })
      if (!res.ok) {
        setQueueError(res.error)
        return
      }
      router.push(`/review/${res.id}`)
    })
  }

  return (
    <Card withBorder radius="md" p="md" mb="md" data-testid="build-gate-card">
      <Stack gap="sm">
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <Group gap="xs" align="center">
            <Title order={2} size="h4">
              Build Ship Gate
            </Title>
            <Badge variant="light" color={v.color} size="md" data-testid="build-gate-verdict" data-verdict={gate.verdict}>
              <span aria-hidden="true">{v.glyph}</span> {v.label}
            </Badge>
            <Text size="xs" c="dimmed">
              {gate.evaluatedLevels} of {gate.totalLevels} level{gate.totalLevels === 1 ? '' : 's'}
            </Text>
          </Group>

          <Group gap="xs" wrap="wrap">
            <Button size="compact-sm" variant="default" onClick={() => void copyReport()} data-testid="build-gate-copy">
              {copied ? 'Copied report' : 'Copy Ship Report (Markdown)'}
            </Button>
            <Button
              component="a"
              href={`/runtime/readiness/report?project=${gate.projectId}&format=md&download=1`}
              size="compact-sm"
              variant="default"
              data-testid="build-gate-download"
            >
              Download .md
            </Button>
            {gate.allUnapprovedVersionIds.length > 0 ? (
              <Button size="compact-sm" variant="filled" loading={queuePending} onClick={createBlockerQueue} data-testid="build-gate-queue">
                Create Blocker Review Queue ({gate.allUnapprovedVersionIds.length})
              </Button>
            ) : null}
          </Group>
        </Group>

        <Group gap="xs" wrap="wrap">
          <Badge variant="default" size="sm">
            Missing refs: <span className="gg-num">{gate.totalMissing}</span>
          </Badge>
          <Badge variant="default" size="sm">
            Needs changes: <span className="gg-num">{gate.totalNeedsChanges}</span>
          </Badge>
          <Badge variant="default" size="sm">
            Stale exports: <span className="gg-num">{gate.totalStale}</span>
          </Badge>
          <Badge variant="default" size="sm">
            Budget overruns: <span className="gg-num">{gate.totalBudgetViolations}</span>
          </Badge>
          <Badge variant="default" size="sm">
            Pending review: <span className="gg-num">{gate.totalPending}</span>
          </Badge>
          <Badge variant="default" size="sm">
            Tasks (blocked / overdue / open):{' '}
            <span className="gg-num">
              {gate.blockedTasks} / {gate.overdueTasks} / {gate.openTasks}
            </span>
          </Badge>
        </Group>

        {queueError ? (
          <Alert color="red" role="alert">
            {queueError}
          </Alert>
        ) : null}

        {gate.levels.length > 0 ? (
          <Table aria-label="Build ship gate level matrix" data-testid="build-gate-table">
            <TableThead>
              <TableTr>
                <TableTh scope="col">Level</TableTh>
                <TableTh scope="col">Status</TableTh>
                <TableTh scope="col" className="gg-num">Approval</TableTh>
                <TableTh scope="col" className="gg-num">Missing</TableTh>
                <TableTh scope="col" className="gg-num">Stale</TableTh>
                <TableTh scope="col" className="gg-num">Budgets</TableTh>
                <TableTh scope="col" className="gg-num">Triangles / VRAM</TableTh>
              </TableTr>
            </TableThead>
            <TableTbody>
              {gate.levels.map((lvl) => {
                const lv = VERDICT_UI[lvl.verdict]
                return (
                  <TableTr key={lvl.id} data-testid={`build-gate-level-${lvl.id}`}>
                    <TableTd>
                      <Link prefetch={false} className="gg-link" href={`/readiness?level=${lvl.id}`}>
                        {lvl.relPath}
                      </Link>
                    </TableTd>
                    <TableTd>
                      <Badge variant="light" color={lv.color} size="sm">
                        <span aria-hidden="true">{lv.glyph}</span> {lv.label}
                      </Badge>
                    </TableTd>
                    <TableTd className="gg-num">
                      {lvl.approvalPct}% ({lvl.approved}/{lvl.totalDependencies})
                    </TableTd>
                    <TableTd className="gg-num">{lvl.missingCount}</TableTd>
                    <TableTd className="gg-num">{lvl.staleCount}</TableTd>
                    <TableTd className="gg-num">{lvl.budgetViolationCount}</TableTd>
                    <TableTd className="gg-num">
                      {formatCountCompact(lvl.totalTriangles)} tris · {formatSize(lvl.totalEstimatedVramBytes, sizeMode)}
                    </TableTd>
                  </TableTr>
                )
              })}
            </TableTbody>
          </Table>
        ) : null}

        {gate.latestAuditAlerts.length > 0 ? (
          <Stack gap={4} data-testid="build-gate-audits">
            <Text size="xs" fw={600} c="dimmed">
              Latest audit findings
            </Text>
            <Group gap="xs" wrap="wrap">
              {gate.latestAuditAlerts.map((a) => (
                <Badge
                  key={a.auditId}
                  component={Link} prefetch={false}
                  href={`/audits?audit=${encodeURIComponent(a.auditId)}`}
                  variant="light"
                  color={a.errors > 0 ? 'red' : 'yellow'}
                  size="sm"
                  style={{ cursor: 'pointer', textDecoration: 'none' }}
                  data-testid={`build-gate-audit-${a.auditId}`}
                >
                  {a.title}: {a.errors} err / {a.warnings} warn{a.stale ? ' (stale)' : ''}
                </Badge>
              ))}
            </Group>
          </Stack>
        ) : null}
      </Stack>
    </Card>
  )
}
