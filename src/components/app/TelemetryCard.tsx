'use client'

import { Button, Group, Paper, SimpleGrid, Stack, Text, Title } from '@mantine/core'
import React, { useEffect, useState } from 'react'

import type { ProjectTelemetrySummary } from '@/model/telemetry'

function fmtBytes(n: number): string {
  if (Math.abs(n) >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GiB`
  if (Math.abs(n) >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`
  if (Math.abs(n) >= 1024) return `${(n / 1024).toFixed(0)} KiB`
  return `${n} B`
}

function fmtCount(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

function Sparkline({ values, label }: { values: readonly number[]; label: string }) {
  if (values.length < 2) {
    return (
      <Text size="xs" c="dimmed">
        Record 2+ snapshots for trend
      </Text>
    )
  }
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const w = 140
  const h = 28
  const points = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w
      const y = h - 3 - ((v - min) / span) * (h - 6)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
      <polyline
        fill="none"
        stroke="var(--mantine-primary-color-filled)"
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={points}
      />
    </svg>
  )
}

export function TelemetryCard({ projectId }: { projectId: number }) {
  const [data, setData] = useState<ProjectTelemetrySummary | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    void fetch(`/runtime/telemetry?projectId=${encodeURIComponent(String(projectId))}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return
        const next = (await res.json()) as ProjectTelemetrySummary
        if (!controller.signal.aborted && next?.live && next?.deltas && Array.isArray(next?.history)) {
          setData(next)
        }
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [projectId])

  const recordSnapshot = async () => {
    setSaving(true)
    try {
      const res = await fetch('/runtime/telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId }),
      })
      if (res.ok) {
        const payload = (await res.json()) as { summary?: ProjectTelemetrySummary }
        if (payload?.summary?.live && payload.summary.deltas && Array.isArray(payload.summary.history)) {
          setData(payload.summary)
        }
      }
    } finally {
      setSaving(false)
    }
  }

  if (!data) return null

  const { live, history, deltas } = data
  const metrics = [
    {
      label: 'Disk size',
      value: fmtBytes(live.diskBytes),
      delta: deltas.hasBaseline && deltas.diskDeltaBytes !== 0 ? `${deltas.diskDeltaBytes > 0 ? '+' : ''}${fmtBytes(deltas.diskDeltaBytes)}` : null,
      series: [...history.map((p) => p.diskBytes), live.diskBytes],
    },
    {
      label: 'Est. VRAM',
      value: fmtBytes(live.estimatedVramBytes),
      delta: deltas.hasBaseline && deltas.vramDeltaBytes !== 0 ? `${deltas.vramDeltaBytes > 0 ? '+' : ''}${fmtBytes(deltas.vramDeltaBytes)}` : null,
      series: [...history.map((p) => p.estimatedVramBytes), live.estimatedVramBytes],
    },
    {
      label: 'Triangles',
      value: fmtCount(live.totalTriangles),
      delta: deltas.hasBaseline && deltas.trianglesDelta !== 0 ? `${deltas.trianglesDelta > 0 ? '+' : ''}${fmtCount(deltas.trianglesDelta)}` : null,
      series: [...history.map((p) => p.totalTriangles), live.totalTriangles],
    },
    {
      label: 'Approval rate',
      value: `${live.approvalPct}%`,
      delta: deltas.hasBaseline && deltas.approvalDeltaPct !== 0 ? `${deltas.approvalDeltaPct > 0 ? '+' : ''}${deltas.approvalDeltaPct}%` : null,
      series: [...history.map((p) => p.approvalPct), live.approvalPct],
    },
    {
      label: 'Stale exports',
      value: String(live.staleExportCount),
      delta: deltas.hasBaseline && deltas.staleDelta !== 0 ? `${deltas.staleDelta > 0 ? '+' : ''}${deltas.staleDelta}` : null,
      series: [...history.map((p) => p.staleExportCount), live.staleExportCount],
    },
  ]

  return (
    <Paper withBorder bg="var(--gg-card)" radius="md" p="sm" mt="md" data-testid="telemetry-card">
      <Group justify="space-between" mb="xs" wrap="wrap">
        <Stack gap={0}>
          <Title order={2} size="h4">
            Project telemetry
          </Title>
          <Text size="xs" c="dimmed">
            {history.length} recorded snapshot{history.length === 1 ? '' : 's'}
            {deltas.baselineLabel ? ` · comparing against ${deltas.baselineLabel}` : ''}
          </Text>
        </Stack>
        <Button size="compact-xs" variant="default" loading={saving} data-testid="telemetry-snapshot-btn" onClick={() => void recordSnapshot()}>
          Record snapshot
        </Button>
      </Group>
      <SimpleGrid cols={{ base: 2, sm: 3, md: 5 }} spacing="sm">
        {metrics.map((m) => (
          <Stack key={m.label} gap={2}>
            <Text size="xs" c="dimmed">
              {m.label}
            </Text>
            <Group gap={6} align="baseline">
              <Text fw={600} size="sm" className="gg-num">
                {m.value}
              </Text>
              {m.delta ? (
                <Text size="xs" c="dimmed" className="gg-num">
                  {m.delta}
                </Text>
              ) : null}
            </Group>
            <Sparkline values={m.series} label={`${m.label} trend`} />
          </Stack>
        ))}
      </SimpleGrid>
    </Paper>
  )
}
