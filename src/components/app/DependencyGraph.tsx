'use client'

import { Box, Button, Group, SegmentedControl, Stack, Text } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useEffect, useId, useMemo, useRef, useState } from 'react'

import { layoutDependencyGraph } from '@/components/app/dependencyGraphLayout'
import type { DependencyGraphResult, GraphDirection } from '@/model/dependencyGraph'

const MIN_ZOOM = 0.5
const MAX_ZOOM = 1.75
const ZOOM_STEP = 0.25

function formatSummary(graph: DependencyGraphResult): string {
  const parts = [`Used by ${graph.upstreamCount}`, `Uses ${graph.downstreamCount}`]
  if (graph.missingCount > 0) parts.push(`${graph.missingCount} missing`)
  if (graph.truncated) parts.push(`showing ${graph.nodes.length} nodes`)
  return parts.join(' · ')
}

/** Lazy-loaded multi-hop upstream/downstream reference explorer on /files/[id]. */
export function DependencyGraph({ fileId }: { fileId: string }) {
  const router = useRouter()
  const markerId = useId().replace(/:/g, '')
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const [open, setOpen] = useState(false)
  const [direction, setDirection] = useState<GraphDirection>('both')
  const [depth, setDepth] = useState<'1' | '2' | '3'>('2')
  const [zoom, setZoom] = useState(1)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [settled, setSettled] = useState<{
    key: string
    graph: DependencyGraphResult | null
    error: string | null
  } | null>(null)

  const requestKey = `${fileId}:${direction}:${depth}`
  const loading = open && settled?.key !== requestKey
  const graph = settled?.graph ?? null
  const error = settled?.key === requestKey ? settled.error : null

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()

    fetch(`/files/${encodeURIComponent(fileId)}/graph?dir=${direction}&depth=${depth}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return (await res.json()) as DependencyGraphResult
      })
      .then((data) => {
        setSettled({ key: requestKey, graph: data, error: null })
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return
        setSettled((prev) => ({
          key: requestKey,
          graph: prev?.graph ?? null,
          error: 'Could not load dependency graph.',
        }))
      })

    return () => controller.abort()
  }, [open, fileId, direction, depth, requestKey])

  const layout = useMemo(() => (graph ? layoutDependencyGraph(graph) : null), [graph])

  const connectedIds = useMemo(() => {
    if (!hoveredId || !graph) return null
    const set = new Set<string>([hoveredId])
    for (const edge of graph.edges) {
      if (edge.from === hoveredId) set.add(edge.to)
      if (edge.to === hoveredId) set.add(edge.from)
    }
    return set
  }, [hoveredId, graph])

  const handleFit = () => {
    if (!layout || !scrollRef.current) {
      setZoom(1)
      return
    }
    const available = Math.max(240, scrollRef.current.clientWidth - 16)
    const ratio = Math.min(1, Math.max(MIN_ZOOM, available / layout.width))
    setZoom(Number(ratio.toFixed(2)))
  }

  return (
    <Stack gap="xs" data-testid="dependency-graph">
      <Group justify="space-between" align="center" wrap="wrap" gap="xs">
        <Group gap="xs" align="center">
          <Button
            size="xs"
            variant={open ? 'filled' : 'light'}
            onClick={() => setOpen((v) => !v)}
            data-testid="dependency-graph-toggle"
            aria-expanded={open}
          >
            {open ? 'Hide graph' : 'Explore graph'}
          </Button>
          {open && graph && (
            <Text size="xs" c="dimmed" data-testid="dependency-graph-summary">
              {formatSummary(graph)}
            </Text>
          )}
        </Group>

        {open && (
          <Group gap="xs" align="center" wrap="wrap">
            <SegmentedControl
              size="xs"
              aria-label="Graph direction"
              value={direction}
              onChange={(v) => setDirection(v as GraphDirection)}
              data={[
                { label: 'Both', value: 'both' },
                { label: 'Impact', value: 'usedBy' },
                { label: 'Uses', value: 'uses' },
              ]}
            />
            <SegmentedControl
              size="xs"
              aria-label="Graph depth"
              value={depth}
              onChange={(v) => setDepth(v as '1' | '2' | '3')}
              data={[
                { label: '1 hop', value: '1' },
                { label: '2 hops', value: '2' },
                { label: '3 hops', value: '3' },
              ]}
            />
            <Group gap={4}>
              <Button
                size="compact-xs"
                variant="default"
                aria-label="Zoom out graph"
                disabled={zoom <= MIN_ZOOM}
                onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2))))}
              >
                -
              </Button>
              <Button size="compact-xs" variant="default" onClick={handleFit}>
                Fit
              </Button>
              <Button
                size="compact-xs"
                variant="default"
                aria-label="Zoom in graph"
                disabled={zoom >= MAX_ZOOM}
                onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2))))}
              >
                +
              </Button>
            </Group>
          </Group>
        )}
      </Group>

      {open && (
        <Box
          ref={scrollRef}
          style={{
            border: '1px solid var(--mantine-color-default-border)',
            borderRadius: 'var(--mantine-radius-sm)',
            background: 'var(--gg-card, var(--mantine-color-body))',
            overflow: 'auto',
            maxHeight: 420,
            padding: 8,
          }}
        >
          {loading && !layout && (
            <Text size="sm" c="dimmed" p="xs">
              Loading dependency graph...
            </Text>
          )}
          {error && (
            <Text size="sm" c="red" p="xs" role="alert">
              {error}
            </Text>
          )}
          {layout && layout.nodes.length > 0 && (
            <svg
              width={Math.round(layout.width * zoom)}
              height={Math.round(layout.height * zoom)}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              role="img"
              aria-label="File dependency graph"
              style={{ display: 'block', opacity: loading ? 0.65 : 1 }}
            >
              <defs>
                <marker
                  id={markerId}
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor" />
                </marker>
              </defs>

              {layout.columns.map((col) => (
                <text
                  key={col.depth}
                  x={col.x}
                  y={20}
                  fontSize="11"
                  fontWeight={600}
                  fill="var(--mantine-color-dimmed)"
                >
                  {col.label}
                </text>
              ))}

              {layout.edges.map((item) => {
                const { edge, path } = item
                const active = !hoveredId || edge.from === hoveredId || edge.to === hoveredId
                const targetMissing = layout.nodeById[edge.to]?.node.missing ?? false
                const stroke = targetMissing
                  ? 'var(--mantine-color-red-6)'
                  : hoveredId && active
                    ? 'var(--mantine-primary-color-filled)'
                    : 'var(--mantine-color-dimmed)'
                return (
                  <g
                    key={`${edge.id}:${edge.from}:${edge.to}:${edge.kind}`}
                    style={{ color: stroke, opacity: active ? 0.9 : 0.18 }}
                  >
                    <path
                      d={path}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={hoveredId && active ? 2 : 1.35}
                      strokeDasharray={edge.ambiguous || targetMissing ? '5 4' : undefined}
                      markerEnd={`url(#${markerId})`}
                    />
                    <title>{`${edge.kindLabel} via ${edge.via}`}</title>
                  </g>
                )
              })}

              {layout.nodes.map((item) => {
                const { node, x, y, width, height, shortPath } = item
                const isRoot = node.depth === 0
                const navigable = !node.missing && node.fileId !== null && !isRoot
                const dimmed = connectedIds !== null && !connectedIds.has(node.id)
                const stroke = isRoot
                  ? 'var(--mantine-primary-color-filled)'
                  : node.missing
                    ? 'var(--mantine-color-red-6)'
                    : node.ambiguous
                      ? 'var(--mantine-color-yellow-6)'
                      : 'var(--mantine-color-default-border)'
                const fill = isRoot
                  ? 'var(--mantine-primary-color-light)'
                  : 'var(--mantine-color-default)'

                const openNode = () => {
                  if (navigable && node.fileId) router.push(`/files/${node.fileId}`)
                }

                return (
                  <g
                    key={node.id}
                    transform={`translate(${x}, ${y})`}
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() => setHoveredId((prev) => (prev === node.id ? null : prev))}
                    onClick={openNode}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && navigable) {
                        e.preventDefault()
                        openNode()
                      }
                    }}
                    tabIndex={navigable ? 0 : undefined}
                    role={navigable ? 'link' : undefined}
                    aria-label={navigable ? `Open ${node.name} (${node.relPath})` : node.name}
                    style={{
                      cursor: navigable ? 'pointer' : 'default',
                      opacity: dimmed ? 0.25 : 1,
                    }}
                  >
                    <rect
                      width={width}
                      height={height}
                      rx={6}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth={isRoot ? 2 : 1.25}
                      strokeDasharray={node.missing ? '4 3' : undefined}
                    />
                    <text
                      x={10}
                      y={22}
                      fontSize="12.5"
                      fontWeight={600}
                      fill="var(--mantine-color-text)"
                    >
                      {node.name.length > 26 ? `${node.name.slice(0, 25)}…` : node.name}
                    </text>
                    <text
                      x={10}
                      y={40}
                      fontSize="10.5"
                      fill={node.missing ? 'var(--mantine-color-red-6)' : 'var(--mantine-color-dimmed)'}
                    >
                      {node.missing ? `Missing · ${shortPath}` : shortPath}
                    </text>
                    <title>{node.relPath || node.name}</title>
                  </g>
                )
              })}
            </svg>
          )}
        </Box>
      )}
    </Stack>
  )
}
