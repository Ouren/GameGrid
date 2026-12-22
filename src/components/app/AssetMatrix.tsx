'use client'

import { Alert, Badge, Button, Group, NativeSelect, Stack, Text } from '@mantine/core'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import React, { useMemo, useRef, useState, useTransition } from 'react'

import { ASSET_TYPES } from '@/model/assetConstants'
import { isTaskBlocked, stepsForAssetType, type PipelineStep, type ProjectPipelineConfig } from '@/model/pipelineSchema'

import { applyPipelineTemplateAction } from './pipelineActions'
import { ReviewBadge } from './ReviewBadge'
import { STATUS_COLOR, statusWord } from './tasksView'

export interface MatrixAssetRow {
  id: number
  name: string
  assetType: string
  status: string
}

export interface MatrixTaskCell {
  id: number
  ref?: number | null
  title: string
  assetId: number
  step: string
  status: string
  blockedBy: number[]
}

export interface MatrixVersionCell {
  id: number
  assetId: number
  step: string
  number: number
  reviewStatus: string
}

export function AssetsViewToggle({ view }: { view: 'list' | 'matrix' }) {
  return (
    <Group gap="xs" mb="sm">
      <Button component={Link} prefetch={false} href="/assets" size="compact-sm" variant={view === 'list' ? 'filled' : 'default'} data-testid="assets-view-list">
        List
      </Button>
      <Button component={Link} prefetch={false} href="/assets?view=matrix" size="compact-sm" variant={view === 'matrix' ? 'filled' : 'default'} data-testid="assets-view-matrix">
        Pipeline matrix
      </Button>
    </Group>
  )
}

export const MATRIX_PAGE_SIZE = 100

export function AssetMatrix({
  assets,
  pipeline,
  tasks,
  versions,
  initialTypeFilter = '',
}: {
  assets: MatrixAssetRow[]
  pipeline: ProjectPipelineConfig
  tasks: MatrixTaskCell[]
  versions: MatrixVersionCell[]
  initialTypeFilter?: string
}) {
  const router = useRouter()
  const [typeFilter, setTypeFilter] = useState(initialTypeFilter)
  const [pageState, setPageState] = useState<{ filter: string; count: number }>({
    filter: initialTypeFilter,
    count: MATRIX_PAGE_SIZE,
  })
  const [focusCell, setFocusCell] = useState<{ r: number; c: number }>({ r: 0, c: 0 })
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [pending, start] = useTransition()
  const gridRef = useRef<HTMLTableElement>(null)

  const filteredAssets = useMemo(
    () => (typeFilter ? assets.filter((a) => a.assetType === typeFilter) : assets),
    [assets, typeFilter],
  )

  const visibleCount = pageState.filter === typeFilter ? pageState.count : MATRIX_PAGE_SIZE
  const visibleAssets = useMemo(
    () => filteredAssets.slice(0, visibleCount),
    [filteredAssets, visibleCount],
  )
  const remainingCount = filteredAssets.length - visibleAssets.length

  const stepsByAssetType = useMemo(() => {
    const map = new Map<string, { steps: PipelineStep[]; ids: Set<string> }>()
    for (const type of ASSET_TYPES) {
      const steps = stepsForAssetType(pipeline, type)
      map.set(type, { steps, ids: new Set(steps.map((s) => s.id)) })
    }
    return map
  }, [pipeline])

  const getTypeSteps = (assetType: string) => {
    const cached = stepsByAssetType.get(assetType)
    if (cached) return cached
    const steps = stepsForAssetType(pipeline, assetType)
    return { steps, ids: new Set(steps.map((s) => s.id)) }
  }

  const columns: PipelineStep[] = useMemo(() => {
    if (typeFilter) return (stepsByAssetType.get(typeFilter) ?? { steps: stepsForAssetType(pipeline, typeFilter) }).steps
    const seen = new Set<string>()
    const out: PipelineStep[] = []
    const relevantTypes = new Set(assets.map((a) => a.assetType))
    const listTypes = relevantTypes.size > 0 ? ASSET_TYPES.filter((t) => relevantTypes.has(t)) : ASSET_TYPES
    for (const type of listTypes) {
      for (const s of (stepsByAssetType.get(type) ?? { steps: stepsForAssetType(pipeline, type) }).steps) {
        if (seen.has(s.id)) continue
        seen.add(s.id)
        out.push(s)
      }
    }
    return out
  }, [assets, pipeline, stepsByAssetType, typeFilter])

  const statusByTaskId = useMemo(() => new Map(tasks.map((t) => [t.id, t.status])), [tasks])

  const taskByAssetStep = useMemo(() => {
    const m = new Map<string, MatrixTaskCell>()
    for (const t of tasks) {
      const k = `${t.assetId}:${t.step}`
      if (!m.has(k)) m.set(k, t)
    }
    return m
  }, [tasks])

  const latestVersionByAssetStep = useMemo(() => {
    const m = new Map<string, MatrixVersionCell>()
    for (const v of versions) {
      const k = `${v.assetId}:${v.step}`
      const prev = m.get(k)
      if (!prev || v.number > prev.number) m.set(k, v)
    }
    return m
  }, [versions])

  const moveFocus = (r: number, c: number) => {
    const clampedR = Math.max(0, Math.min(filteredAssets.length - 1, r))
    const clampedC = Math.max(0, Math.min(columns.length, c)) // col 0 = asset col, 1..columns.length = step cols
    if (clampedR >= visibleCount) {
      setPageState({
        filter: typeFilter,
        count: Math.min(filteredAssets.length, Math.max(visibleCount + MATRIX_PAGE_SIZE, clampedR + 1)),
      })
    }
    setFocusCell({ r: clampedR, c: clampedC })
    requestAnimationFrame(() => {
      const el = gridRef.current?.querySelector<HTMLElement>(
        `[data-grid-row="${clampedR}"][data-grid-col="${clampedC}"]`,
      )
      el?.focus()
    })
  }

  const onCellKeyDown = (e: React.KeyboardEvent, r: number, c: number) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      moveFocus(r, c + 1)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      moveFocus(r, c - 1)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      moveFocus(r + 1, c)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      moveFocus(r - 1, c)
    } else if (e.key === 'Home') {
      e.preventDefault()
      moveFocus(e.ctrlKey ? 0 : r, 0)
    } else if (e.key === 'End') {
      e.preventDefault()
      moveFocus(e.ctrlKey ? filteredAssets.length - 1 : r, columns.length)
    }
  }

  const applyTemplate = (assetId: number, assetName: string) => {
    setMsg(null)
    start(async () => {
      const r = await applyPipelineTemplateAction(assetId)
      if (!r.ok) {
        setMsg({ text: r.error, bad: true })
        return
      }
      setMsg({
        text:
          r.created > 0
            ? `Generated ${r.created} pipeline step task${r.created === 1 ? '' : 's'} for "${assetName}".`
            : `All pipeline steps already exist for "${assetName}".`,
        bad: false,
      })
      router.refresh()
    })
  }

  return (
    <Stack gap="sm">
      <Group justify="space-between" align="flex-end" wrap="wrap" gap="sm">
        <NativeSelect
          label="Asset type filter"
          value={typeFilter}
          onChange={(e) => {
            const next = e.currentTarget.value
            setTypeFilter(next)
            setPageState({ filter: next, count: MATRIX_PAGE_SIZE })
            setFocusCell({ r: 0, c: 0 })
          }}
          data={[{ value: '', label: 'All asset types' }, ...ASSET_TYPES.map((t) => ({ value: t, label: t }))]}
          data-testid="matrix-type-filter"
          w={200}
        />
        <Text size="xs" c="dimmed">
          Arrow keys move between cells (Home/End jump within row). Blocked steps stay editable with a warning.
        </Text>
      </Group>

      {msg ? (
        <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'}>
          {msg.text}
        </Alert>
      ) : null}

      {filteredAssets.length === 0 ? (
        <Text size="sm" c="dimmed" data-testid="matrix-empty">
          No assets match the selected type filter.
        </Text>
      ) : (
        <div
          style={{
            overflow: 'auto',
            maxHeight: 'min(72vh, 720px)',
            border: '1px solid var(--mantine-color-default-border)',
            borderRadius: 6,
            scrollPaddingTop: 42,
            scrollPaddingLeft: 210,
          }}
        >
          <table
            ref={gridRef}
            role="grid"
            aria-label="Asset pipeline matrix"
            data-testid="asset-matrix"
            style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 0 }}
          >
            <thead>
              <tr role="row">
                <th
                  role="columnheader"
                  scope="col"
                  style={{
                    position: 'sticky',
                    top: 0,
                    left: 0,
                    zIndex: 3,
                    minWidth: 200,
                    background: 'var(--gg-card, var(--mantine-color-body))',
                    borderBottom: '1px solid var(--mantine-color-default-border)',
                    borderRight: '1px solid var(--mantine-color-default-border)',
                    padding: '8px 10px',
                    textAlign: 'left',
                    fontSize: 12,
                  }}
                >
                  Asset
                </th>
                {columns.map((s) => (
                  <th
                    key={s.id}
                    role="columnheader"
                    scope="col"
                    style={{
                      position: 'sticky',
                      top: 0,
                      zIndex: 2,
                      minWidth: 130,
                      background: 'var(--gg-card, var(--mantine-color-body))',
                      borderBottom: '1px solid var(--mantine-color-default-border)',
                      borderRight: '1px solid var(--mantine-color-default-border)',
                      padding: '8px 10px',
                      textAlign: 'left',
                      fontSize: 12,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleAssets.map((asset, rIdx) => {
                const { steps: assetSteps, ids: assetStepIds } = getTypeSteps(asset.assetType)
                const hasAnyStepTask = assetSteps.some((s) => taskByAssetStep.has(`${asset.id}:${s.id}`))
                const isRowFocus0 = focusCell.r === rIdx && focusCell.c === 0

                return (
                  <tr key={asset.id} role="row" data-testid={`matrix-row-${asset.id}`}>
                    <th
                      role="rowheader"
                      scope="row"
                      tabIndex={isRowFocus0 ? 0 : -1}
                      data-grid-row={rIdx}
                      data-grid-col={0}
                      onFocus={() => setFocusCell({ r: rIdx, c: 0 })}
                      onKeyDown={(e) => onCellKeyDown(e, rIdx, 0)}
                      style={{
                        position: 'sticky',
                        left: 0,
                        zIndex: 1,
                        background: 'var(--mantine-color-body)',
                        borderBottom: '1px solid var(--mantine-color-default-border)',
                        borderRight: '1px solid var(--mantine-color-default-border)',
                        padding: '8px 10px',
                        textAlign: 'left',
                        fontWeight: 600,
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'nowrap' }}>
                          <Link prefetch={false} className="gg-link" href={`/assets/${asset.id}`} style={{ fontSize: 13 }}>
                            {asset.name}
                          </Link>
                          <Badge size="xs" variant="outline" color="gray">
                            {asset.assetType}
                          </Badge>
                        </div>
                        {!hasAnyStepTask ? (
                          <Button
                            type="button"
                            size="compact-xs"
                            variant="subtle"
                            loading={pending}
                            onClick={() => applyTemplate(asset.id, asset.name)}
                            data-testid="asset-apply-pipeline"
                          >
                            Generate steps
                          </Button>
                        ) : null}
                      </div>
                    </th>

                    {columns.map((s, cOffset) => {
                      const cIdx = cOffset + 1
                      const isFocused = focusCell.r === rIdx && focusCell.c === cIdx
                      const applicable = assetStepIds.has(s.id)
                      const task = taskByAssetStep.get(`${asset.id}:${s.id}`)
                      const ver = latestVersionByAssetStep.get(`${asset.id}:${s.id}`)
                      const blockInfo = task ? isTaskBlocked(task.blockedBy, statusByTaskId) : { blocked: false, openBlockers: [] }

                      return (
                        <td
                          key={s.id}
                          role="gridcell"
                          tabIndex={isFocused ? 0 : -1}
                          data-grid-row={rIdx}
                          data-grid-col={cIdx}
                          onFocus={() => setFocusCell({ r: rIdx, c: cIdx })}
                          onKeyDown={(e) => onCellKeyDown(e, rIdx, cIdx)}
                          style={{
                            borderBottom: '1px solid var(--mantine-color-default-border)',
                            borderRight: '1px solid var(--mantine-color-default-border)',
                            padding: '6px 10px',
                            verticalAlign: 'middle',
                            background: !applicable ? 'var(--mantine-color-default-hover)' : undefined,
                          }}
                        >
                          {!applicable ? (
                            <span style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>n/a</span>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              {task ? (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                                  <Link prefetch={false} href={`/tasks/${task.id}`} style={{ textDecoration: 'none' }}>
                                    <Badge
                                      size="xs"
                                      variant="light"
                                      color={STATUS_COLOR[task.status] ?? 'gray'}
                                    >
                                      {statusWord(task.status)}
                                    </Badge>
                                  </Link>
                                  {blockInfo.blocked ? (
                                    <Badge
                                      size="xs"
                                      variant="outline"
                                      color="orange"
                                      title="Upstream dependency still open (warn-only)"
                                    >
                                      Blocked
                                    </Badge>
                                  ) : null}
                                </div>
                              ) : (
                                <span style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>—</span>
                              )}
                              {ver ? (
                                <Link prefetch={false} href={`/versions/${ver.id}`} style={{ textDecoration: 'none' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'nowrap' }}>
                                    <span className="gg-num" style={{ fontSize: 12, color: 'var(--mantine-color-dimmed)' }}>
                                      v{ver.number}
                                    </span>
                                    <ReviewBadge status={ver.reviewStatus} />
                                  </div>
                                </Link>
                              ) : null}
                            </div>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {remainingCount > 0 ? (
        <Group justify="space-between" align="center" wrap="wrap" gap="sm" data-testid="matrix-pagination">
          <Text size="xs" c="dimmed" className="gg-num">
            Showing {visibleAssets.length} of {filteredAssets.length} assets
          </Text>
          <Group gap="xs">
            <Button
              type="button"
              size="xs"
              variant="default"
              onClick={() =>
                setPageState({
                  filter: typeFilter,
                  count: Math.min(filteredAssets.length, visibleCount + MATRIX_PAGE_SIZE),
                })
              }
              data-testid="matrix-show-more"
            >
              Show {Math.min(MATRIX_PAGE_SIZE, remainingCount)} more
            </Button>
            {remainingCount > MATRIX_PAGE_SIZE ? (
              <Button
                type="button"
                size="xs"
                variant="subtle"
                onClick={() => setPageState({ filter: typeFilter, count: filteredAssets.length })}
                data-testid="matrix-show-all"
              >
                Show all ({filteredAssets.length})
              </Button>
            ) : null}
          </Group>
        </Group>
      ) : null}
    </Stack>
  )
}
