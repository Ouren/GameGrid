'use client'

import { Button, Group, Stack, Text } from '@mantine/core'
import Link from 'next/link'
import React, { useEffect, useMemo, useRef, useState } from 'react'

import type { BudgetEvaluation } from '@/model/budgets'
import type { SpecDelta } from '@/model/fileSpecs'
import type { PreviewSource } from '@/preview'
import type { ViewSync } from '@/preview/sync'

import { compareHref } from '@/model/compareTargets'
import { BudgetStrip, PerfDeltaStrip } from './BudgetStrip'
import { CompareWithPrefs } from './CompareWithPrefs'
import { PreviewWithPrefs } from './PreviewWithPrefs'

export interface VersionPreviewCounterpart {
  versionId: number
  versionNumber: number
  fileId: number
  fileName: string
  source: PreviewSource
}

export interface VersionPreviewItem {
  id: number
  name: string
  relPath: string
  status: string
  isCode: boolean
  source: PreviewSource | null
  budget?: BudgetEvaluation | null
  deltas?: SpecDelta[]
  previous?: VersionPreviewCounterpart | null
}

export interface VersionPreviewProps {
  versionId: number
  versionNumber: number
  items: VersionPreviewItem[]
  truncatedCount?: number
  sync?: ViewSync
  overlay?: React.ReactNode
  onActiveFileChange?: (item: VersionPreviewItem) => void
}

interface StageRect {
  left: number
  top: number
  width: number
  height: number
}

/** The rendered picture of a viewer: video, canvas (3D, sprites) or image. Never its controls bar. */
const MEDIA_SELECTOR = 'video, canvas, img'

/** The largest visible rendered media element inside `host`, ignoring the overlay stage itself. */
function findMediaStage(host: HTMLElement): HTMLElement | null {
  let best: HTMLElement | null = null
  let bestArea = -1
  for (const el of Array.from(host.querySelectorAll<HTMLElement>(MEDIA_SELECTOR))) {
    if (el.closest('[data-testid="annotation-stage"]')) continue
    const r = el.getBoundingClientRect()
    const area = r.width * r.height
    if (area > bestArea) {
      best = el
      bestArea = area
    }
  }
  return best
}

const sameRect = (a: StageRect | null, b: StageRect | null) =>
  a === b || (a !== null && b !== null && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height)

/**
 * Pins `children` (the draw-over layer) exactly over the rendered media element, so it never covers
 * the scrubber, `ViewerBar`, or any toolbar below it, even while drawing. Renders nothing until a
 * media element exists (e.g. audio has no picture to draw on).
 */
function MediaStageOverlay({ hostRef, children }: { hostRef: React.RefObject<HTMLDivElement | null>; children: React.ReactNode }) {
  const [rect, setRect] = useState<StageRect | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let observed: HTMLElement | null = null
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null
    function measure() {
      const media = findMediaStage(host!)
      if (media !== observed) {
        if (observed) ro?.unobserve(observed)
        observed = media
        if (media) ro?.observe(media)
      }
      let next: StageRect | null = null
      if (media) {
        const h = host!.getBoundingClientRect()
        const m = media.getBoundingClientRect()
        next = {
          left: Math.round((m.left - h.left) * 100) / 100,
          top: Math.round((m.top - h.top) * 100) / 100,
          width: Math.round(m.width * 100) / 100,
          height: Math.round(m.height * 100) / 100,
        }
      }
      setRect((prev) => (sameRect(prev, next) ? prev : next))
    }
    measure()
    ro?.observe(host)
    // Viewers load lazily and swap their media element: re-measure on structural / sizing changes.
    const mo = new MutationObserver(measure)
    mo.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'width', 'height', 'src'] })
    window.addEventListener('resize', measure)
    return () => {
      ro?.disconnect()
      mo.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [hostRef])

  if (!rect) return null
  return (
    <div
      data-testid="annotation-stage"
      style={{
        position: 'absolute',
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        overflow: 'hidden',
        pointerEvents: 'none',
        zIndex: 4,
      }}
    >
      {children}
    </div>
  )
}

const isPreviewable = (item: VersionPreviewItem) =>
  !item.isCode && item.status === 'present' && item.source !== null && item.source.kind !== 'none'

/**
 * Embedded preview on `/versions/[id]` with a file-switcher strip for multi-file versions and a
 * 1-click inline toggle to compare the active file against its counterpart in `v(n-1)`.
 */
export function VersionPreview({
  versionId,
  versionNumber,
  items,
  truncatedCount = 0,
  sync,
  overlay,
  onActiveFileChange,
}: VersionPreviewProps) {
  const defaultId = useMemo(() => (items.find(isPreviewable) ?? items[0])?.id ?? null, [items])
  const [selectedId, setSelectedId] = useState<number | null>(defaultId)
  const [comparing, setComparing] = useState(false)
  const singleRef = useRef<HTMLDivElement>(null)

  const active = items.length > 0 ? (items.find((i) => i.id === selectedId) ?? items[0]!) : null
  const activeId = active?.id ?? null
  React.useEffect(() => {
    if (active && onActiveFileChange) onActiveFileChange(active)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])

  if (items.length === 0 || !active) {
    return (
      <Text size="sm" data-testid="version-preview-empty">
        No files in this version to preview yet.
      </Text>
    )
  }

  const canCompare = Boolean(
    !active.isCode &&
      active.status === 'present' &&
      active.source &&
      active.previous &&
      (active.source.kind !== 'none' || active.previous.source.kind !== 'none'),
  )
  const showCompare = comparing && canCompare && active.previous && active.source

  const selectFile = (id: number) => {
    setSelectedId(id)
    const next = items.find((i) => i.id === id)
    if (!next?.previous) setComparing(false)
  }

  return (
    <Stack gap="sm" data-testid="version-preview">
      {items.length > 1 ? (
        <Group gap="xs" wrap="wrap" role="group" aria-label="Files in this version" data-testid="version-preview-switcher">
          {items.map((item) => {
            const current = item.id === active.id
            return (
              <Button
                key={item.id}
                type="button"
                size="compact-sm"
                variant={current ? 'filled' : 'default'}
                aria-pressed={current}
                title={item.relPath}
                data-testid="version-preview-file"
                data-file-id={item.id}
                onClick={() => selectFile(item.id)}
              >
                {item.name}
              </Button>
            )
          })}
          {truncatedCount > 0 ? (
            <Text size="xs" c="dimmed" data-testid="version-preview-truncated">
              +{truncatedCount} more file{truncatedCount === 1 ? '' : 's'} in this version
            </Text>
          ) : null}
        </Group>
      ) : null}

      <Group justify="space-between" align="center" gap="sm" wrap="wrap">
        <Group gap="xs" wrap="wrap" align="baseline" style={{ minWidth: 0 }}>
          <Link prefetch={false} className="gg-link" href={`/files/${active.id}`} data-testid="version-preview-active-link">
            {active.name}
          </Link>
          <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
            {active.relPath}
          </Text>
        </Group>

        {canCompare && active.previous ? (
          <Group gap="xs" wrap="wrap">
            <Button
              type="button"
              size="compact-sm"
              variant={showCompare ? 'filled' : 'default'}
              aria-pressed={Boolean(showCompare)}
              data-testid="version-preview-compare-toggle"
              onClick={() => setComparing((v) => !v)}
            >
              {showCompare ? `Exit compare (v${active.previous.versionNumber})` : `Compare with v${active.previous.versionNumber}`}
            </Button>
            {showCompare ? (
              <Link prefetch={false}
                className="gg-link"
                href={compareHref(active.previous.fileId, active.id, { va: active.previous.versionId, vb: versionId })}
                data-testid="version-preview-compare-full"
              >
                Open full compare
              </Link>
            ) : null}
          </Group>
        ) : null}
      </Group>

      {active.budget ? <BudgetStrip evaluation={active.budget} scopeLabel="Budget" /> : null}
      {active.deltas?.length && active.previous ? (
        <PerfDeltaStrip deltas={active.deltas} label={`vs v${active.previous.versionNumber}`} />
      ) : null}

      {active.isCode ? (
        <Text size="sm" data-testid="version-preview-unavailable">
          Code files are tracked, not previewed.
        </Text>
      ) : active.status !== 'present' ? (
        <Text size="sm" data-testid="version-preview-unavailable">
          This file is not present on disk ({active.status}).
        </Text>
      ) : showCompare && active.previous && active.source ? (
        <div data-testid="version-preview-compare">
          <CompareWithPrefs
            key={`${active.previous.fileId}-${active.id}`}
            a={{ source: active.previous.source, label: `v${active.previous.versionNumber}: ${active.previous.fileName}` }}
            b={{ source: active.source, label: `v${versionNumber}: ${active.name}` }}
          />
        </div>
      ) : active.source && active.source.kind !== 'none' ? (
        <div ref={singleRef} data-testid="version-preview-single" style={{ position: 'relative' }}>
          <PreviewWithPrefs key={active.id} source={active.source} sync={sync} />
          {overlay ? <MediaStageOverlay hostRef={singleRef}>{overlay}</MediaStageOverlay> : null}
        </div>
      ) : (
        <Text size="sm" data-testid="version-preview-unavailable">
          {active.source?.kind === 'none' && active.source.reason
            ? `No preview available: ${active.source.reason}.`
            : 'No preview available for this file.'}
        </Text>
      )}
    </Stack>
  )
}
