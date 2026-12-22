'use client'

import { Badge, Box, Button, Group, NativeSelect, SegmentedControl, Stack, Text, TextInput } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'

import {
  buildGraphAdjacency,
  computeImpactChain,
  dependencyEdgeKey,
  filterDependencyGraph,
  layoutDependencyGraph,
  type GraphStatusFilter,
} from '@/components/app/dependencyGraphLayout'
import type { DependencyGraphNode, DependencyGraphResult, GraphDirection } from '@/model/dependencyGraph'

const MIN_ZOOM = 0.25
const MAX_ZOOM = 2.5
const ZOOM_STEP = 0.25
const DRAG_THRESHOLD_PX = 5

interface ViewportTransform {
  zoom: number
  x: number
  y: number
}

interface TrailEntry {
  fileId: string
  name: string
}

function clampZoom(value: number): number {
  return Number(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value)).toFixed(3))
}

function formatSummary(graph: DependencyGraphResult): string {
  const parts = [`Used by ${graph.upstreamCount}`, `Uses ${graph.downstreamCount}`]
  if (graph.missingCount > 0) parts.push(`${graph.missingCount} missing`)
  if (graph.truncated) parts.push(`showing ${graph.nodes.length} nodes`)
  return parts.join(' · ')
}

function formatDepthLabel(depth: number): string {
  if (depth === 0) return 'Root (0 hops)'
  if (depth < 0) {
    const hops = Math.abs(depth)
    return hops === 1 ? 'Used by (1 hop)' : `Used by (${hops} hops)`
  }
  return depth === 1 ? 'Uses (1 hop)' : `Uses (${depth} hops)`
}

function nodeStatus(node: DependencyGraphNode): { label: string; color: string } {
  if (node.missing) return { label: 'Missing', color: 'red' }
  if (node.ambiguous) return { label: 'Ambiguous', color: 'yellow' }
  return { label: 'Resolved', color: 'green' }
}

/** Lazy-loaded interactive multi-hop upstream/downstream reference explorer. */
export const DependencyGraph = React.memo(function DependencyGraph({
  fileId,
  defaultOpen = false,
  fullScreen = false,
}: {
  fileId: string
  defaultOpen?: boolean
  fullScreen?: boolean
}) {
  const router = useRouter()
  const markerId = useId().replace(/:/g, '')
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const panRafRef = useRef<number | null>(null)
  const pendingPanRef = useRef<{ x: number; y: number } | null>(null)
  useEffect(
    () => () => {
      if (panRafRef.current !== null) cancelAnimationFrame(panRafRef.current)
    },
    [],
  )
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    startPanX: number
    startPanY: number
    moved: boolean
    captured: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)

  const [prevPropFileId, setPrevPropFileId] = useState(fileId)
  const [currentFileId, setCurrentFileId] = useState(fileId)
  const [trail, setTrail] = useState<TrailEntry[]>([])
  const [open, setOpen] = useState(defaultOpen || fullScreen)
  const [direction, setDirection] = useState<GraphDirection>('both')
  const [depth, setDepth] = useState<'1' | '2' | '3'>('2')
  const [view, setView] = useState<ViewportTransform>({ zoom: 1, x: 0, y: 0 })
  const [isDragging, setIsDragging] = useState(false)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<GraphStatusFilter>('all')
  const [edgeKindFilter, setEdgeKindFilter] = useState('all')
  const [settled, setSettled] = useState<{
    key: string
    graph: DependencyGraphResult | null
    error: string | null
  } | null>(null)

  // Reset local navigation state cleanly if the parent switches fileId.
  if (prevPropFileId !== fileId) {
    setPrevPropFileId(fileId)
    setCurrentFileId(fileId)
    setTrail([])
    setSelectedId(null)
    setHoveredId(null)
    setSearchQuery('')
    setStatusFilter('all')
    setEdgeKindFilter('all')
    setView({ zoom: 1, x: 0, y: 0 })
  }

  const requestKey = `${currentFileId}:${direction}:${depth}`
  const loading = open && settled?.key !== requestKey
  const graph = settled?.graph ?? null
  const error = settled?.key === requestKey ? settled.error : null

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()

    fetch(`/files/${encodeURIComponent(currentFileId)}/graph?dir=${direction}&depth=${depth}`, {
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
  }, [open, currentFileId, direction, depth, requestKey])

  const layout = useMemo(() => (graph ? layoutDependencyGraph(graph) : null), [graph])

  const edgeKindOptions = useMemo(() => {
    if (!graph) return []
    const kinds = new Map<string, string>()
    for (const edge of graph.edges) {
      if (!kinds.has(edge.kind)) kinds.set(edge.kind, edge.kindLabel || edge.kind)
    }
    return [...kinds.entries()]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([value, label]) => ({ value, label }))
  }, [graph])

  const effectiveEdgeKind = useMemo(() => {
    if (edgeKindFilter === 'all') return 'all'
    return edgeKindOptions.some((o) => o.value === edgeKindFilter) ? edgeKindFilter : 'all'
  }, [edgeKindFilter, edgeKindOptions])

  const hasActiveFilter = searchQuery.trim().length > 0 || statusFilter !== 'all' || effectiveEdgeKind !== 'all'

  const filtered = useMemo(
    () =>
      graph
        ? filterDependencyGraph(graph, {
            query: searchQuery,
            status: statusFilter,
            edgeKind: effectiveEdgeKind,
          })
        : null,
    [graph, searchQuery, statusFilter, effectiveEdgeKind],
  )

  const focusNodeId = useMemo(() => {
    if (!graph) return null
    if (selectedId && graph.nodes.some((n) => n.id === selectedId)) return selectedId
    if (hoveredId && graph.nodes.some((n) => n.id === hoveredId)) return hoveredId
    return null
  }, [graph, selectedId, hoveredId])

  const adjacency = useMemo(
    () => (graph ? buildGraphAdjacency(graph.edges) : null),
    [graph],
  )

  const impact = useMemo(
    () => (graph && focusNodeId && adjacency ? computeImpactChain(graph, focusNodeId, adjacency) : null),
    [graph, focusNodeId, adjacency],
  )

  const selectedNode = useMemo(
    () => (graph && selectedId ? graph.nodes.find((n) => n.id === selectedId) ?? null : null),
    [graph, selectedId],
  )

  const selectedImpact = selectedNode ? impact : null

  const computeZoomedView = (
    prev: { zoom: number; x: number; y: number },
    el: HTMLDivElement | null,
    nextZoomRaw: number,
    clientX?: number,
    clientY?: number,
  ) => {
    const nextZoom = clampZoom(nextZoomRaw)
    if (nextZoom === prev.zoom) return prev
    if (!el) return { ...prev, zoom: nextZoom }
    const rect = el.getBoundingClientRect()
    const cx = clientX !== undefined ? clientX - rect.left : rect.width / 2
    const cy = clientY !== undefined ? clientY - rect.top : rect.height / 2
    const ratio = nextZoom / prev.zoom
    return {
      zoom: nextZoom,
      x: cx - (cx - prev.x) * ratio,
      y: cy - (cy - prev.y) * ratio,
    }
  }

  const zoomAtPoint = useCallback((nextZoomRaw: number, clientX?: number, clientY?: number) => {
    const el = viewportRef.current
    setView((prev) => computeZoomedView(prev, el, nextZoomRaw, clientX, clientY))
  }, [])

  const handleFit = useCallback(() => {
    const el = viewportRef.current
    if (!layout || !el) {
      setView({ zoom: 1, x: 0, y: 0 })
      return
    }
    const pad = 20
    const availW = Math.max(200, el.clientWidth - pad * 2)
    const availH = Math.max(160, el.clientHeight - pad * 2)
    const fitScale = Math.min(1.25, availW / layout.width, availH / layout.height)
    const zoom = clampZoom(fitScale)
    const x = Math.round((el.clientWidth - layout.width * zoom) / 2)
    const y = Math.round((el.clientHeight - layout.height * zoom) / 2)
    setView({ zoom, x, y })
  }, [layout])

  const handleResetView = useCallback(() => {
    setView({ zoom: 1, x: 0, y: 0 })
  }, [])

  // Non-passive wheel listener for smooth cursor-centered zooming.
  useEffect(() => {
    if (!open) return
    const el = viewportRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12
      setView((prev) => computeZoomedView(prev, el, prev.zoom * factor, e.clientX, e.clientY))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [open])

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    suppressClickRef.current = false
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startPanX: view.x,
      startPanY: view.y,
      moved: false,
      captured: false,
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    const dx = e.clientX - drag.startX
    const dy = e.clientY - drag.startY
    if (!drag.moved) {
      if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return
      drag.moved = true
      setIsDragging(true)
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId)
        drag.captured = true
      } catch {
        // Ignore if environment does not support pointer capture.
      }
    }
    const nextX = drag.startPanX + dx
    const nextY = drag.startPanY + dy
    pendingPanRef.current = { x: nextX, y: nextY }
    if (panRafRef.current === null) {
      panRafRef.current = requestAnimationFrame(() => {
        panRafRef.current = null
        const p = pendingPanRef.current
        if (!p || !svgRef.current) return
        svgRef.current.style.transform = `translate(${p.x}px, ${p.y}px) scale(${view.zoom})`
      })
    }
  }

  const endDrag = (e: React.PointerEvent<HTMLDivElement>, cancel = false) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    suppressClickRef.current = !cancel && drag.moved
    if (panRafRef.current !== null) {
      cancelAnimationFrame(panRafRef.current)
      panRafRef.current = null
    }
    const finalPan = pendingPanRef.current
    pendingPanRef.current = null
    if (finalPan && drag.moved) {
      setView((prev) => ({ ...prev, x: finalPan.x, y: finalPan.y }))
    }
    if (drag.captured) {
      try {
        e.currentTarget.releasePointerCapture?.(e.pointerId)
      } catch {
        // Ignore capture release failures.
      }
    }
    dragRef.current = null
    setIsDragging(false)
  }

  const handleViewportKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
    if (e.key === '+' || e.key === '=') {
      e.preventDefault()
      zoomAtPoint(view.zoom + ZOOM_STEP)
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault()
      zoomAtPoint(view.zoom - ZOOM_STEP)
    } else if (e.key === '0') {
      e.preventDefault()
      handleResetView()
    }
  }

  const handleRecenter = (node: DependencyGraphNode) => {
    if (node.missing || !node.fileId || node.fileId === currentFileId) return
    const rootNode = graph?.nodes.find((n) => n.depth === 0)
    const nextFileId = node.fileId
    setTrail((prev) => {
      const base =
        prev.length > 0
          ? prev
          : [{ fileId: currentFileId, name: rootNode?.name ?? currentFileId }]
      const existingIdx = base.findIndex((entry) => entry.fileId === nextFileId)
      if (existingIdx >= 0) return base.slice(0, existingIdx + 1)
      return [...base, { fileId: nextFileId, name: node.name }]
    })
    setCurrentFileId(nextFileId)
    setSelectedId(null)
    setHoveredId(null)
    setView({ zoom: 1, x: 0, y: 0 })
  }

  const handleJumpTrail = (entry: TrailEntry, index: number) => {
    setTrail((prev) => prev.slice(0, index + 1))
    setCurrentFileId(entry.fileId)
    setSelectedId(null)
    setHoveredId(null)
    setView({ zoom: 1, x: 0, y: 0 })
  }

  const viewportHeight = fullScreen ? 'calc(100vh - 280px)' : 400
  const rootName = graph?.nodes.find((n) => n.depth === 0)?.name ?? currentFileId
  const displayTrail: TrailEntry[] =
    trail.length > 0 ? trail : [{ fileId: currentFileId, name: rootName }]

  return (
    <Stack gap="xs" data-testid="dependency-graph">
      <Group justify="space-between" align="center" wrap="wrap" gap="xs">
        <Group gap="xs" align="center" wrap="wrap">
          {!fullScreen && (
            <Button
              size="xs"
              variant={open ? 'filled' : 'light'}
              onClick={() => setOpen((v) => !v)}
              data-testid="dependency-graph-toggle"
              aria-expanded={open}
            >
              {open ? 'Hide graph' : 'Explore graph'}
            </Button>
          )}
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
            <Group gap={4} align="center">
              <Button
                size="compact-xs"
                variant="default"
                aria-label="Zoom out graph"
                disabled={view.zoom <= MIN_ZOOM}
                onClick={() => zoomAtPoint(view.zoom - ZOOM_STEP)}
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
                disabled={view.zoom >= MAX_ZOOM}
                onClick={() => zoomAtPoint(view.zoom + ZOOM_STEP)}
              >
                +
              </Button>
              <Button size="compact-xs" variant="default" onClick={handleResetView}>
                Reset
              </Button>
              <Text size="xs" c="dimmed" style={{ minWidth: 38, textAlign: 'right' }}>
                {`${Math.round(view.zoom * 100)}%`}
              </Text>
            </Group>
          </Group>
        )}
      </Group>

      {open && (
        <>
          <Group justify="space-between" align="center" wrap="wrap" gap="xs">
            <Group gap="xs" align="center" wrap="wrap">
              <TextInput
                size="xs"
                aria-label="Search graph nodes"
                placeholder="Filter nodes..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.currentTarget.value)}
                rightSection={
                  searchQuery ? (
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      aria-label="Clear node search"
                      onClick={() => setSearchQuery('')}
                      px={4}
                    >
                      ×
                    </Button>
                  ) : undefined
                }
                style={{ width: 200 }}
              />
              <SegmentedControl
                size="xs"
                aria-label="Filter graph status"
                value={statusFilter}
                onChange={(v) => setStatusFilter(v as GraphStatusFilter)}
                data={[
                  { label: 'All', value: 'all' },
                  { label: 'Missing', value: 'missing' },
                  { label: 'Ambiguous', value: 'ambiguous' },
                ]}
              />
              {edgeKindOptions.length > 1 && (
                <NativeSelect
                  size="xs"
                  aria-label="Filter edge kind"
                  value={effectiveEdgeKind}
                  onChange={(e) => setEdgeKindFilter(e.currentTarget.value)}
                  data={[{ value: 'all', label: 'All links' }, ...edgeKindOptions]}
                />
              )}
              {graph && filtered && hasActiveFilter && (
                <Text size="xs" c="dimmed" data-testid="dependency-graph-match-count">
                  {`${filtered.matchCount} match${filtered.matchCount === 1 ? '' : 'es'}`}
                </Text>
              )}
            </Group>

            {!fullScreen && (
              <Button
                component={Link} prefetch={false}
                href={`/graph?fileId=${encodeURIComponent(currentFileId)}`}
                size="xs"
                variant="default"
                data-testid="dependency-graph-full-view"
              >
                Full view
              </Button>
            )}
          </Group>

          {displayTrail.length > 1 && (
            <Group gap={4} align="center" wrap="wrap" aria-label="Focus trail" data-testid="dependency-graph-trail">
              <Text size="xs" c="dimmed">
                Focus:
              </Text>
              {displayTrail.map((entry, idx) => {
                const isLast = idx === displayTrail.length - 1
                return (
                  <React.Fragment key={`${entry.fileId}:${idx}`}>
                    {idx > 0 && (
                      <Text size="xs" c="dimmed" aria-hidden="true">
                        /
                      </Text>
                    )}
                    {isLast ? (
                      <Text size="xs" fw={600}>
                        {entry.name}
                      </Text>
                    ) : (
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        onClick={() => handleJumpTrail(entry, idx)}
                      >
                        {entry.name}
                      </Button>
                    )}
                  </React.Fragment>
                )
              })}
            </Group>
          )}

          <Box
            ref={viewportRef}
            tabIndex={0}
            aria-label="Dependency graph viewport. Drag to pan, scroll to zoom, press plus, minus, or 0."
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(e) => endDrag(e, false)}
            onPointerCancel={(e) => endDrag(e, true)}
            onKeyDown={handleViewportKeyDown}
            data-testid="dependency-graph-viewport"
            style={{
              position: 'relative',
              border: '1px solid var(--mantine-color-default-border)',
              borderRadius: 'var(--mantine-radius-sm)',
              background: 'var(--gg-card, var(--mantine-color-body))',
              overflow: 'hidden',
              height: viewportHeight,
              minHeight: fullScreen ? 420 : 280,
              touchAction: 'none',
              cursor: isDragging ? 'grabbing' : 'grab',
              userSelect: 'none',
            }}
          >
            {loading && !layout && (
              <Text size="sm" c="dimmed" p="sm">
                Loading dependency graph...
              </Text>
            )}
            {error && (
              <Text size="sm" c="red" p="sm" role="alert">
                {error}
              </Text>
            )}
            {layout && layout.nodes.length > 0 && (
              <svg
                ref={svgRef}
                width={layout.width}
                height={layout.height}
                viewBox={`0 0 ${layout.width} ${layout.height}`}
                role="img"
                aria-label="File dependency graph"
                onClick={(e) => {
                  if (suppressClickRef.current) {
                    suppressClickRef.current = false
                    return
                  }
                  if (e.target === e.currentTarget) {
                    setSelectedId(null)
                  }
                }}
                style={{
                  display: 'block',
                  transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
                  transformOrigin: '0 0',
                  opacity: loading ? 0.65 : 1,
                }}
              >
                <defs>
                  <marker
                    id={`${markerId}-default`}
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--mantine-color-dimmed)" />
                  </marker>
                  <marker
                    id={`${markerId}-up`}
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--mantine-color-orange-filled)" />
                  </marker>
                  <marker
                    id={`${markerId}-down`}
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--mantine-primary-color-filled)" />
                  </marker>
                  <marker
                    id={`${markerId}-missing`}
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--mantine-color-red-filled)" />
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
                  const key = dependencyEdgeKey(edge)
                  const inFilter = !filtered || !hasActiveFilter || filtered.visibleEdgeKeys.has(key)
                  const inUpstream = impact?.upstreamEdges.has(key) ?? false
                  const inDownstream = impact?.downstreamEdges.has(key) ?? false
                  const inImpact = !impact || inUpstream || inDownstream
                  const targetMissing = layout.nodeById[edge.to]?.node.missing ?? false

                  let stroke = 'var(--mantine-color-dimmed)'
                  let marker = `${markerId}-default`
                  let strokeWidth = 1.35

                  if (targetMissing) {
                    stroke = 'var(--mantine-color-red-filled)'
                    marker = `${markerId}-missing`
                  } else if (impact && inUpstream) {
                    stroke = 'var(--mantine-color-orange-filled)'
                    marker = `${markerId}-up`
                    strokeWidth = 2.1
                  } else if (impact && inDownstream) {
                    stroke = 'var(--mantine-primary-color-filled)'
                    marker = `${markerId}-down`
                    strokeWidth = 2.1
                  }

                  const dimmed = !inFilter || !inImpact

                  return (
                    <g
                      key={key}
                      data-edge-state={inUpstream ? 'upstream' : inDownstream ? 'downstream' : 'neutral'}
                      style={{ color: stroke, opacity: dimmed ? 0.14 : 0.92 }}
                    >
                      <path
                        d={path}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={strokeWidth}
                        strokeDasharray={edge.ambiguous || targetMissing ? '5 4' : undefined}
                        markerEnd={`url(#${marker})`}
                      />
                      <title>{`${edge.kindLabel} via ${edge.via}`}</title>
                    </g>
                  )
                })}

                {layout.nodes.map((item) => {
                  const { node, x, y, width, height, shortPath } = item
                  const isRoot = node.depth === 0
                  const isSelected = selectedId === node.id
                  const isFocus = focusNodeId === node.id
                  const isUpstream = impact?.upstreamNodes.has(node.id) ?? false
                  const isDownstream = impact?.downstreamNodes.has(node.id) ?? false
                  const inFilter = !filtered || !hasActiveFilter || filtered.matchingNodeIds.has(node.id)
                  const inImpact = !impact || isFocus || isUpstream || isDownstream
                  const navigable = !node.missing && node.fileId !== null
                  const dimmed = !inFilter || !inImpact

                  let stroke = 'var(--mantine-color-default-border)'
                  let fill = 'var(--mantine-color-default)'
                  let strokeWidth = 1.25

                  if (isSelected || isFocus) {
                    stroke = 'var(--mantine-primary-color-filled)'
                    fill = 'var(--mantine-primary-color-light)'
                    strokeWidth = 2.4
                  } else if (node.missing) {
                    stroke = 'var(--mantine-color-red-filled)'
                    strokeWidth = 1.5
                  } else if (impact && isUpstream) {
                    stroke = 'var(--mantine-color-orange-filled)'
                    fill = 'var(--mantine-color-orange-light)'
                    strokeWidth = 1.9
                  } else if (impact && isDownstream) {
                    stroke = 'var(--mantine-primary-color-filled)'
                    fill = 'var(--mantine-primary-color-light)'
                    strokeWidth = 1.9
                  } else if (isRoot) {
                    stroke = 'var(--mantine-primary-color-filled)'
                    fill = 'var(--mantine-primary-color-light)'
                    strokeWidth = 2
                  } else if (node.ambiguous) {
                    stroke = 'var(--mantine-color-yellow-outline)'
                    strokeWidth = 1.5
                  }

                  const subColor = node.missing
                    ? 'var(--mantine-color-red-text)'
                    : impact && isUpstream && !isFocus
                      ? 'var(--mantine-color-orange-text)'
                      : 'var(--mantine-color-dimmed)'

                  const highlightKind = isSelected
                    ? 'selected'
                    : isUpstream && isDownstream
                      ? 'both'
                      : isUpstream
                        ? 'upstream'
                        : isDownstream
                          ? 'downstream'
                          : 'neutral'

                  return (
                    <g
                      key={node.id}
                      transform={`translate(${x}, ${y})`}
                      data-testid="dependency-graph-node"
                      data-node-id={node.id}
                      data-highlight={highlightKind}
                      data-dimmed={dimmed ? 'true' : 'false'}
                      aria-pressed={isSelected}
                      onMouseEnter={() => {
                        if (!selectedId) setHoveredId(node.id)
                      }}
                      onMouseLeave={() => {
                        if (!selectedId) setHoveredId((prev) => (prev === node.id ? null : prev))
                      }}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (suppressClickRef.current) {
                          suppressClickRef.current = false
                          return
                        }
                        setSelectedId(node.id)
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation()
                        if (navigable && node.fileId) {
                          router.push(`/files/${node.fileId}`)
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setSelectedId(node.id)
                        }
                      }}
                      tabIndex={0}
                      role="button"
                      aria-label={`${node.name} (${node.relPath || 'missing'})`}
                      style={{
                        cursor: 'pointer',
                        opacity: dimmed ? 0.18 : 1,
                      }}
                    >
                      <rect
                        width={width}
                        height={height}
                        rx={6}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={strokeWidth}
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
                        fill={subColor}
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

          <Box
            data-testid="dependency-graph-inspector"
            style={{
              border: '1px solid var(--mantine-color-default-border)',
              borderRadius: 'var(--mantine-radius-sm)',
              background: 'var(--gg-panel, var(--mantine-color-body))',
              padding: '8px 12px',
            }}
          >
            {selectedNode && selectedImpact ? (
              <Group justify="space-between" align="center" wrap="wrap" gap="sm">
                <Stack gap={2} style={{ minWidth: 0, flex: '1 1 260px' }}>
                  <Group gap="xs" align="center" wrap="wrap">
                    <Text size="sm" fw={600}>
                      {selectedNode.name}
                    </Text>
                    <Badge size="xs" variant="light" color={nodeStatus(selectedNode).color}>
                      {nodeStatus(selectedNode).label}
                    </Badge>
                    <Text size="xs" c="dimmed">
                      {formatDepthLabel(selectedNode.depth)}
                    </Text>
                  </Group>
                  <Group gap="sm" align="center" wrap="wrap">
                    <Text size="xs" c="dimmed" style={{ wordBreak: 'break-all' }}>
                      {selectedNode.relPath || selectedNode.name}
                    </Text>
                    <Text size="xs" style={{ color: 'var(--mantine-color-orange-text)' }} data-testid="inspector-upstream-count">
                      {`Upstream: ${selectedImpact.upstreamNodes.size}`}
                    </Text>
                    <Text size="xs" style={{ color: 'var(--mantine-primary-color-light-color, var(--mantine-primary-color-filled))' }} data-testid="inspector-downstream-count">
                      {`Downstream: ${selectedImpact.downstreamNodes.size}`}
                    </Text>
                  </Group>
                </Stack>

                <Group gap="xs" align="center" wrap="wrap">
                  {!selectedNode.missing && selectedNode.fileId !== null && selectedNode.fileId !== currentFileId && (
                    <Button
                      size="xs"
                      variant="light"
                      onClick={() => handleRecenter(selectedNode)}
                      data-testid="inspector-recenter-btn"
                    >
                      Re-center graph here
                    </Button>
                  )}
                  {!selectedNode.missing && selectedNode.fileId !== null && (
                    <Button
                      component={Link} prefetch={false}
                      href={`/files/${selectedNode.fileId}`}
                      size="xs"
                      variant="default"
                      data-testid="inspector-open-file-btn"
                    >
                      Open file
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="subtle"
                    onClick={() => setSelectedId(null)}
                  >
                    Clear
                  </Button>
                </Group>
              </Group>
            ) : (
              <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                <Text size="xs" c="dimmed">
                  Select a node to inspect its upstream impact and downstream dependencies. Double-click a file node to open it.
                </Text>
                <Group gap="sm" align="center" wrap="wrap">
                  <Group gap={4} align="center">
                    <span
                      aria-hidden="true"
                      style={{
                        display: 'inline-block',
                        width: 10,
                        height: 3,
                        background: 'var(--mantine-color-orange-filled)',
                      }}
                    />
                    <Text size="xs" c="dimmed">
                      Upstream impact
                    </Text>
                  </Group>
                  <Group gap={4} align="center">
                    <span
                      aria-hidden="true"
                      style={{
                        display: 'inline-block',
                        width: 10,
                        height: 3,
                        background: 'var(--mantine-primary-color-filled)',
                      }}
                    />
                    <Text size="xs" c="dimmed">
                      Downstream uses
                    </Text>
                  </Group>
                  <Group gap={4} align="center">
                    <span
                      aria-hidden="true"
                      style={{
                        display: 'inline-block',
                        width: 10,
                        height: 3,
                        background: 'var(--mantine-color-red-filled)',
                      }}
                    />
                    <Text size="xs" c="dimmed">
                      Missing
                    </Text>
                  </Group>
                </Group>
              </Group>
            )}
          </Box>
        </>
      )}
    </Stack>
  )
})
