'use client'

import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  NativeSelect,
  Progress,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Table,
  TableTbody,
  TableTd,
  TableTh,
  TableThead,
  TableTr,
  Text,
  Title,
} from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useMemo, useState, useTransition } from 'react'

import { formatCountCompact, type FileSpecs } from '@/model/fileSpecs'
import type { LevelCandidate, LevelReadinessReport, ReadinessDependency, ReadinessReviewStatus } from '@/model/readiness'
import { usePrefs } from '@/prefs/PrefsProvider'

import { formatSize } from './format'
import { REVIEW_UI, ReviewBadge } from './ReviewBadge'
import { createReviewPlaylistAction } from './reviewQueueActions'

type FilterMode = 'all' | 'attention' | 'budget' | 'stale'

function DependencyReviewBadge({ status, testId }: { status: ReadinessReviewStatus; testId: string }) {
  if (status === 'untracked') {
    return (
      <Badge variant="light" color="gray" size="sm" data-testid={testId} data-status="untracked" aria-label="Review: Untracked">
        <span aria-hidden="true">—</span> Untracked
      </Badge>
    )
  }
  return <ReviewBadge status={status} testId={testId} />
}

function compactSpecsSummary(specs: FileSpecs, sizeMode: 'iec' | 'si'): string {
  const parts: string[] = []
  if (specs.triangles !== undefined) parts.push(`${formatCountCompact(specs.triangles)} tris`)
  if (specs.lods !== undefined) parts.push(`${specs.lods} LOD`)
  if (specs.width !== undefined && specs.height !== undefined) parts.push(`${specs.width}×${specs.height}`)
  if (specs.estimatedVramBytes !== undefined) parts.push(`${formatSize(specs.estimatedVramBytes, sizeMode)} VRAM`)
  if (specs.durationS !== undefined) parts.push(`${specs.durationS.toFixed(1)}s`)
  if (specs.nodeCount !== undefined) parts.push(`${specs.nodeCount} nodes`)
  if (specs.entityCount !== undefined) parts.push(`${specs.entityCount} actors`)
  if (parts.length === 0 && specs.sizeBytes !== undefined) parts.push(formatSize(specs.sizeBytes, sizeMode))
  return parts.join(' · ') || '—'
}

export const READINESS_PAGE_SIZE = 100

export function ReadinessView({
  levels,
  report,
}: {
  levels: LevelCandidate[]
  report: LevelReadinessReport | null
}) {
  const router = useRouter()
  const { prefs } = usePrefs()
  const sizeMode = prefs.units.fileSize
  const [filter, setFilter] = useState<FilterMode>('all')
  const pageKey = `${report?.level.id ?? 'none'}:${filter}`
  const [pageState, setPageState] = useState<{ key: string; count: number }>({
    key: pageKey,
    count: READINESS_PAGE_SIZE,
  })
  const [queuePending, startQueue] = useTransition()
  const [queueError, setQueueError] = useState<string | null>(null)

  const sendToReviewQueue = () => {
    if (!report || report.unapprovedVersionIds.length === 0) return
    setQueueError(null)
    startQueue(async () => {
      const res = await createReviewPlaylistAction({
        name: `${report.level.name} — Unapproved`,
        kind: 'manual',
        versionIds: report.unapprovedVersionIds,
      })
      if (!res.ok) {
        setQueueError(res.error)
        return
      }
      router.push(`/review/${res.id}`)
    })
  }

  const filterCounts = useMemo(() => {
    if (!report) return { all: 0, attention: 0, budget: 0, stale: 0 }
    let attention = 0
    let budget = 0
    let stale = 0
    for (const d of report.dependencies) {
      const overBudget = d.budget.violations.length > 0
      if (overBudget) budget++
      if (d.stale) stale++
      if (d.reviewStatus !== 'approved' || d.stale || overBudget) attention++
    }
    return { all: report.dependencies.length, attention, budget, stale }
  }, [report])

  const filteredDeps = useMemo((): ReadinessDependency[] => {
    if (!report) return []
    if (filter === 'all') return report.dependencies
    if (filter === 'attention') {
      return report.dependencies.filter(
        (d) => d.reviewStatus !== 'approved' || d.stale || d.budget.violations.length > 0,
      )
    }
    if (filter === 'budget') return report.dependencies.filter((d) => d.budget.violations.length > 0)
    return report.dependencies.filter((d) => d.stale)
  }, [report, filter])

  const visibleCount = pageState.key === pageKey ? pageState.count : READINESS_PAGE_SIZE
  const visibleDeps = useMemo(
    () => filteredDeps.slice(0, visibleCount),
    [filteredDeps, visibleCount],
  )
  const remainingCount = filteredDeps.length - visibleDeps.length

  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-end" wrap="wrap" gap="sm">
        <NativeSelect
          label="Level / Scene"
          aria-label="Level or scene"
          data-testid="readiness-level-select"
          value={report ? String(report.level.id) : levels[0] ? String(levels[0].id) : ''}
          onChange={(e) => {
            const id = e.currentTarget.value
            if (id) router.push(`/readiness?level=${encodeURIComponent(id)}`)
          }}
          data={levels.map((l) => ({
            value: String(l.id),
            label: `${l.relPath} (${l.label})`,
          }))}
          miw={280}
        />
        {report && report.ofpaActorCount > 0 ? (
          <Badge variant="light" color="blue" size="md" data-testid="readiness-ofpa-badge">
            World Partition: {report.ofpaActorCount} OFPA actor{report.ofpaActorCount === 1 ? '' : 's'}
          </Badge>
        ) : null}
      </Group>

      {report ? (
        <>
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
            <Card withBorder radius="md" p="md" data-testid="readiness-progress">
              <Stack gap="xs">
                <Group justify="space-between" align="center">
                  <Title order={2} size="h4">
                    Approval Progress
                  </Title>
                  <Text fw={700} className="gg-num" data-testid="readiness-approval-pct">
                    {report.approvalPct}% approved ({report.approved}/{report.totalDependencies})
                  </Text>
                </Group>
                <Progress
                  value={report.approvalPct}
                  color={report.approvalPct === 100 ? 'green' : report.needsChanges > 0 ? 'orange' : 'blue'}
                  size="lg"
                  aria-label={`Level approval progress: ${report.approvalPct}%`}
                />
                <Group gap="xs" wrap="wrap">
                  <Badge variant="light" color={REVIEW_UI.approved.color} size="sm">
                    <span aria-hidden="true">{REVIEW_UI.approved.glyph}</span> Approved: {report.approved}
                  </Badge>
                  <Badge variant="light" color={REVIEW_UI.pending.color} size="sm">
                    <span aria-hidden="true">{REVIEW_UI.pending.glyph}</span> Pending: {report.pending}
                  </Badge>
                  <Badge variant="light" color={REVIEW_UI['needs-changes'].color} size="sm">
                    <span aria-hidden="true">{REVIEW_UI['needs-changes'].glyph}</span> Needs changes: {report.needsChanges}
                  </Badge>
                  <Badge variant="light" color="gray" size="sm">
                    <span aria-hidden="true">—</span> Untracked: {report.untracked}
                  </Badge>
                  {report.staleCount > 0 ? (
                    <Badge variant="light" color="orange" size="sm">
                      <span aria-hidden="true">▲</span> Stale: {report.staleCount}
                    </Badge>
                  ) : null}
                  {report.missingCount > 0 ? (
                    <Badge variant="light" color="red" size="sm">
                      <span aria-hidden="true">▲</span> Missing refs: {report.missingCount}
                    </Badge>
                  ) : null}
                </Group>
                {report.unapprovedVersionIds.length > 0 ? (
                  <Stack gap={4} mt={4}>
                    <Group gap="xs" wrap="wrap">
                      <Button
                        type="button"
                        size="xs"
                        variant="filled"
                        loading={queuePending}
                        onClick={sendToReviewQueue}
                        data-testid="readiness-send-review-queue"
                      >
                        Send unapproved to Review Queue ({report.unapprovedVersionIds.length})
                      </Button>
                      <Button
                        component={Link} prefetch={false}
                        href={`/versions/${report.unapprovedVersionIds[0]}`}
                        size="xs"
                        variant="light"
                        data-testid="readiness-review-unapproved"
                      >
                        Review first
                      </Button>
                      {report.unapprovedVersionIds.length > 1 ? (
                        <Button component={Link} prefetch={false} href="/versions?review=pending" size="xs" variant="subtle">
                          All pending versions
                        </Button>
                      ) : null}
                    </Group>
                    {queueError ? (
                      <Text size="xs" c="red" role="alert">
                        {queueError}
                      </Text>
                    ) : null}
                  </Stack>
                ) : null}
              </Stack>
            </Card>

            <Card withBorder radius="md" p="md" data-testid="readiness-perf-rollup">
              <Stack gap="xs">
                <Group justify="space-between" align="center">
                  <Title order={2} size="h4">
                    Transitive Perf Rollup
                  </Title>
                  {report.perfRollup.budgetWarningFiles > 0 ? (
                    <Badge variant="light" color="orange" size="sm" component={Link} prefetch={false} href="/audits" style={{ cursor: 'pointer' }}>
                      ▲ {report.perfRollup.budgetWarningFiles} budget warning
                      {report.perfRollup.budgetWarningFiles === 1 ? '' : 's'}
                    </Badge>
                  ) : (
                    <Badge variant="light" color="green" size="sm">
                      ✓ Within budgets
                    </Badge>
                  )}
                </Group>
                <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
                  <div>
                    <Text size="xs" c="dimmed">
                      Triangles
                    </Text>
                    <Text fw={700} className="gg-num" data-testid="readiness-total-tris">
                      {formatCountCompact(report.perfRollup.totalTriangles)}
                    </Text>
                  </div>
                  <div>
                    <Text size="xs" c="dimmed">
                      Est. VRAM
                    </Text>
                    <Text fw={700} className="gg-num" data-testid="readiness-total-vram">
                      {formatSize(report.perfRollup.totalEstimatedVramBytes, sizeMode)}
                    </Text>
                  </div>
                  <div>
                    <Text size="xs" c="dimmed">
                      Total Size
                    </Text>
                    <Text fw={700} className="gg-num" data-testid="readiness-total-size">
                      {formatSize(report.perfRollup.totalSizeBytes, sizeMode)}
                    </Text>
                  </div>
                </SimpleGrid>
                <Group gap="xs" wrap="wrap">
                  <Badge variant="outline" color="gray" size="sm">
                    Meshes: {report.perfRollup.meshCount}
                  </Badge>
                  <Badge variant="outline" color="gray" size="sm">
                    Textures: {report.perfRollup.textureCount}
                  </Badge>
                  <Badge variant="outline" color="gray" size="sm">
                    Audio: {report.perfRollup.audioCount}
                  </Badge>
                  <Badge variant="outline" color="gray" size="sm">
                    Scenes: {report.perfRollup.sceneCount}
                  </Badge>
                </Group>
              </Stack>
            </Card>
          </SimpleGrid>

          {report.warnings.length > 0 || report.missingPaths.length > 0 || report.excludedCodeCount > 0 ? (
            <Alert color={report.missingPaths.length > 0 || report.warnings.length > 0 ? 'yellow' : 'blue'} data-testid="readiness-warnings">
              <Stack gap={4}>
                {report.excludedCodeCount > 0 ? (
                  <Text size="sm">
                    Excluded {report.excludedCodeCount} referenced code file{report.excludedCodeCount === 1 ? '' : 's'} from dependency totals.
                  </Text>
                ) : null}
                {report.warnings.map((w, idx) => (
                  <Text key={`${w.code}-${w.fileId ?? idx}`} size="sm">
                    {w.message}
                  </Text>
                ))}
                {report.missingPaths.length > 0 ? (
                  <Text size="sm">
                    Missing references ({report.missingPaths.length}): {report.missingPaths.slice(0, 6).join(', ')}
                    {report.missingPaths.length > 6 ? ` (+${report.missingPaths.length - 6} more)` : ''}
                  </Text>
                ) : null}
              </Stack>
            </Alert>
          ) : null}

          <Stack gap="xs">
            <Group justify="space-between" align="center" wrap="wrap">
              <Title order={2} size="h4">
                Dependencies ({filteredDeps.length})
              </Title>
              <SegmentedControl
                size="xs"
                value={filter}
                onChange={(v) => setFilter(v as FilterMode)}
                data={[
                  { value: 'all', label: `All (${filterCounts.all})` },
                  { value: 'attention', label: `Needs attention (${filterCounts.attention})` },
                  { value: 'budget', label: `Over budget (${filterCounts.budget})` },
                  { value: 'stale', label: `Stale (${filterCounts.stale})` },
                ]}
              />
            </Group>

            <Table striped highlightOnHover data-testid="readiness-table" data-gg-striped="odd">
              <TableThead>
                <TableTr>
                  <TableTh>File</TableTh>
                  <TableTh>Category / Depth</TableTh>
                  <TableTh>Review</TableTh>
                  <TableTh>Specs</TableTh>
                  <TableTh>Budgets</TableTh>
                  <TableTh>Freshness</TableTh>
                </TableTr>
              </TableThead>
              <TableTbody>
                {filteredDeps.length === 0 ? (
                  <TableTr>
                    <TableTd colSpan={6}>
                      <Text size="sm" c="dimmed">
                        No dependencies match this filter.
                      </Text>
                    </TableTd>
                  </TableTr>
                ) : (
                  visibleDeps.map((dep) => (
                    <tr key={dep.fileId} className="mantine-Table-tr gg-fast-tr" data-testid={`readiness-row-${dep.fileId}`}>
                      <td className="mantine-Table-td gg-fast-td">
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <Link prefetch={false} className="gg-link" href={`/files/${dep.fileId}`}>
                            {dep.name}
                          </Link>
                          <span style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)', overflowWrap: 'anywhere' }}>
                            {dep.relPath}
                          </span>
                        </div>
                      </td>
                      <td className="mantine-Table-td gg-fast-td">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap' }}>
                          <Badge variant="outline" color="gray" size="xs">
                            {dep.category}
                          </Badge>
                          <span className="gg-num" style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>
                            d{dep.depth}
                          </span>
                        </div>
                      </td>
                      <td className="mantine-Table-td gg-fast-td">
                        {dep.versionId ? (
                          <Link prefetch={false} href={`/versions/${dep.versionId}`} style={{ textDecoration: 'none' }}>
                            <DependencyReviewBadge status={dep.reviewStatus} testId={`readiness-review-${dep.fileId}`} />
                          </Link>
                        ) : (
                          <DependencyReviewBadge status={dep.reviewStatus} testId={`readiness-review-${dep.fileId}`} />
                        )}
                      </td>
                      <td className="mantine-Table-td gg-fast-td">
                        <span className="gg-num" style={{ fontSize: 12 }}>
                          {compactSpecsSummary(dep.specs, sizeMode)}
                        </span>
                      </td>
                      <td className="mantine-Table-td gg-fast-td">
                        {dep.budget.status === 'warn' ? (
                          <Badge
                            variant="light"
                            color="orange"
                            size="sm"
                            title={dep.budget.violations.map((v) => v.message).join('; ')}
                          >
                            <span aria-hidden="true">▲</span> {dep.budget.violations.length} warn
                          </Badge>
                        ) : dep.budget.status === 'nanite-exempt' ? (
                          <Badge variant="light" color="blue" size="sm">
                            <span aria-hidden="true">◆</span> Nanite
                          </Badge>
                        ) : (
                          <Badge variant="light" color="green" size="sm">
                            <span aria-hidden="true">✓</span> OK
                          </Badge>
                        )}
                      </td>
                      <td className="mantine-Table-td gg-fast-td">
                        {dep.stale ? (
                          <Badge variant="light" color="orange" size="sm" title={dep.staleReason}>
                            <span aria-hidden="true">▲</span> Stale
                          </Badge>
                        ) : (
                          <span style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>Current</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </TableTbody>
            </Table>
            {remainingCount > 0 ? (
              <Group justify="space-between" align="center" wrap="wrap" gap="sm" data-testid="readiness-pagination">
                <Text size="xs" c="dimmed" className="gg-num">
                  Showing {visibleDeps.length} of {filteredDeps.length} dependencies
                </Text>
                <Group gap="xs">
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    onClick={() =>
                      setPageState({
                        key: pageKey,
                        count: Math.min(filteredDeps.length, visibleCount + READINESS_PAGE_SIZE),
                      })
                    }
                    data-testid="readiness-show-more"
                  >
                    Show {Math.min(READINESS_PAGE_SIZE, remainingCount)} more
                  </Button>
                  {remainingCount > READINESS_PAGE_SIZE ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="subtle"
                      onClick={() => setPageState({ key: pageKey, count: filteredDeps.length })}
                      data-testid="readiness-show-all"
                    >
                      Show all ({filteredDeps.length})
                    </Button>
                  ) : null}
                </Group>
              </Group>
            ) : null}
          </Stack>
        </>
      ) : null}
    </Stack>
  )
}
