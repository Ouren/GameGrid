'use client'

import { ActionIcon, Alert, Button, Divider, Group, Stack, Table, TableTbody, TableTd, TableTh, TableTr, Text, Title } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import Link from 'next/link'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { FileKind } from '@/lib/fileKind'
import type { BudgetEvaluation } from '@/model/budgets'
import type { FileSpecs } from '@/model/fileSpecs'
import type { GmView } from '@/model/gamemakerView'

import { BudgetStrip } from './BudgetStrip'
import { formatSize } from './format'
import { GameMakerCard } from './GameMakerCard'
import { GodotFactsCard } from './GodotFactsCard'
import type { GodotFacts } from './godotFactsView'
import { OpenReveal } from './OpenReveal'
import { QuakeFactsCard } from './QuakeFactsCard'
import type { QuakeFacts } from './quakeFactsView'
import { REVIEW_ORDER, REVIEW_UI, ReviewBadge, type ReviewStatusUi } from './ReviewBadge'
import { changeReview } from './reviewActions'
import { useFocusFile } from './runtimeActivity'
import { SpecCard } from './SpecCard'
import { TagEditor, type EditableTag } from './TagEditor'
import { TypeIcon } from './TypeIcon'
import { UnityFactsCard } from './UnityFactsCard'
import type { UnityFacts } from './unityFactsView'
import { UnrealFactsCard } from './UnrealFactsCard'
import type { UnrealFacts } from './unrealFactsView'

/** Delay after selection settles before fetching /files/:id/inspector. */
export const INSPECTOR_DEBOUNCE_MS = 180

/** Delay after selection settles before notifying /runtime/focus for thumbnail prioritisation. */
export const FOCUS_DEBOUNCE_MS = 275

export interface FileInspectorVersion {
  id: number
  number: number
  label: string
  reviewStatus: ReviewStatusUi
  assetId: number
  assetName: string
}

export interface FileInspectorData {
  id: number
  sourceId: string
  name: string
  relPath: string
  ext: string
  assetType: string
  class: string
  status: string
  size: number
  mtimeMs: number
  isCode: boolean
  thumbnailUrl: string | null
  subtype: string | null
  kindHint: FileKind | null
  tags: EditableTag[]
  hiddenTags: string[]
  latestVersion: FileInspectorVersion | null
  specs: FileSpecs
  budgetEval: BudgetEvaluation | null
  godotFacts: GodotFacts | null
  gamemakerView: GmView | null
  unrealFacts: UnrealFacts | null
  unityFacts?: UnityFacts | null
  quakeFacts: QuakeFacts | null
}

export interface FileInspectorRowHint {
  id: number
  name: string
  relPath: string
  assetType: string
  ext: string
  kindHint?: FileKind
}

export interface FileBrowserInspectorProps {
  fileId: number | null
  hint?: FileInspectorRowHint | null
  sizeMode?: 'iec' | 'si'
  onClose: () => void
  onOpenFull?: (fileId: number) => void
  onMutated?: () => void
}

type FetchState =
  | { kind: 'idle'; fileId: null }
  | { kind: 'loaded'; fileId: number; data: FileInspectorData }
  | { kind: 'error'; fileId: number; message: string }

function formatReviewError(err: unknown): string {
  const name = err instanceof Error ? err.name : ''
  const msg = err instanceof Error ? err.message : String(err ?? '')
  const status = typeof err === 'object' && err !== null && 'status' in err ? Number((err as { status?: unknown }).status) : NaN
  if (name === 'DatabaseClosingError' || /closing/i.test(msg)) {
    return 'GameGrid is closing — review change was not saved.'
  }
  if (name === 'DatabaseBusyError' || status === 503 || /\bbusy\b|503/i.test(msg)) {
    return 'Database is busy — review change was not saved. Try again.'
  }
  return 'Could not save the review status. Try again.'
}

function InspectorPoster({
  thumbnailUrl,
  isCode,
  assetType,
  name,
  ext,
  kindHint,
}: {
  thumbnailUrl: string | null
  isCode: boolean
  assetType: string
  name: string
  ext: string
  kindHint?: FileKind | null
}) {
  const [failed, setFailed] = useState(false)
  const boxStyle: React.CSSProperties = {
    width: '100%',
    height: 196,
    display: 'grid',
    placeItems: 'center',
    background: 'var(--mantine-color-default-hover)',
    borderRadius: 6,
    overflow: 'hidden',
    padding: 8,
    boxSizing: 'border-box',
  }

  if (isCode) {
    return (
      <div style={boxStyle} data-testid="inspector-poster-code">
        <Stack gap={6} align="center">
          <TypeIcon type={assetType} name={name} size={40} />
          <Text size="xs" c="dimmed" ta="center">
            Code files are tracked, not previewed.
          </Text>
        </Stack>
      </div>
    )
  }

  if (!thumbnailUrl || failed) {
    return (
      <div style={boxStyle} data-testid="inspector-poster-fallback">
        <Stack gap={6} align="center">
          <TypeIcon type={assetType} name={name} hint={kindHint ?? undefined} size={48} />
          <Text size="xs" c="dimmed">
            {ext ? ext.replace(/^\./, '').toUpperCase() : 'No thumbnail'}
          </Text>
        </Stack>
      </div>
    )
  }

  return (
    <div style={boxStyle} data-testid="inspector-poster">
      {/* eslint-disable-next-line @next/next/no-img-element -- local cached 256 px WebP thumbnail route */}
      <img
        src={thumbnailUrl}
        alt={`Preview thumbnail of ${name}`}
        width={256}
        height={256}
        style={{ maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto', objectFit: 'contain' }}
        onError={() => setFailed(true)}
      />
    </div>
  )
}

/**
 * Poster-first docked split inspector for the /files browser.
 * Explicitly unmounted when closed: never uses a detached portal, never calls useModalPause(true),
 * never mounts WebGL/video/worker previews, and never writes on row selection changes.
 */
export function FileBrowserInspector({
  fileId,
  hint,
  sizeMode = 'iec',
  onClose,
  onOpenFull,
  onMutated,
}: FileBrowserInspectorProps) {
  const narrow = useMediaQuery('(max-width: 1100px)', false) ?? false
  const [fetchState, setFetchState] = useState<FetchState>({ kind: 'idle', fileId: null })
  const [reloadNonce, setReloadNonce] = useState(0)
  const [optimisticReview, setOptimisticReview] = useState<Record<number, { versionId: number; status: ReviewStatusUi }>>({})
  const [reviewError, setReviewError] = useState<{ fileId: number; text: string } | null>(null)
  const [savingFileIds, setSavingFileIds] = useState<number[]>([])

  const reqSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const inFlightWritesRef = useRef(new Set<number>())
  const tagRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Debounced /runtime/focus signal (275 ms); cleared immediately when fileId becomes null or on unmount.
  const [debouncedFocusId, setDebouncedFocusId] = useState<number | null>(null)
  useEffect(() => {
    const t = setTimeout(() => setDebouncedFocusId(fileId), fileId === null ? 0 : FOCUS_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [fileId])
  useFocusFile(fileId === null ? null : debouncedFocusId)

  // Debounced DB-only fetch of /files/:id/inspector with monotonic seq + AbortController.
  useEffect(() => {
    abortRef.current?.abort()
    abortRef.current = null
    if (tagRefreshTimerRef.current) {
      clearTimeout(tagRefreshTimerRef.current)
      tagRefreshTimerRef.current = null
    }
    if (fileId === null) return

    const seq = ++reqSeqRef.current
    const targetId = fileId
    const controller = new AbortController()
    abortRef.current = controller

    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch(`/files/${targetId}/inspector`, {
            method: 'GET',
            cache: 'no-store',
            signal: controller.signal,
          })
          if (controller.signal.aborted || seq !== reqSeqRef.current) return
          if (!res.ok) {
            const msg =
              res.status === 503
                ? 'Database is busy. Try again shortly.'
                : res.status === 404
                  ? 'File is no longer in the index.'
                  : 'Could not load file details.'
            setFetchState({ kind: 'error', fileId: targetId, message: msg })
            return
          }
          const payload = (await res.json()) as FileInspectorData
          if (controller.signal.aborted || seq !== reqSeqRef.current) return
          setFetchState({ kind: 'loaded', fileId: targetId, data: payload })
        } catch (err) {
          if (controller.signal.aborted || seq !== reqSeqRef.current) return
          if (err instanceof DOMException && err.name === 'AbortError') return
          setFetchState({ kind: 'error', fileId: targetId, message: 'Could not load file details.' })
        }
      })()
    }, INSPECTOR_DEBOUNCE_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
      if (abortRef.current === controller) abortRef.current = null
    }
  }, [fileId, reloadNonce])

  // Clean up any scheduled post-tag-edit refresh on unmount.
  useEffect(
    () => () => {
      if (tagRefreshTimerRef.current) clearTimeout(tagRefreshTimerRef.current)
    },
    [],
  )

  const scheduleTagRefresh = useCallback(() => {
    if (tagRefreshTimerRef.current) clearTimeout(tagRefreshTimerRef.current)
    tagRefreshTimerRef.current = setTimeout(() => {
      setReloadNonce((n) => n + 1)
      onMutated?.()
    }, 350)
  }, [onMutated])

  const data = fetchState.kind === 'loaded' && fetchState.fileId === fileId ? fetchState.data : null
  const error = fetchState.kind === 'error' && fetchState.fileId === fileId ? fetchState.message : null
  const loading = fileId !== null && data === null && error === null

  const activeHint = hint && hint.id === fileId ? hint : null
  const titleName = data?.name ?? activeHint?.name ?? (fileId !== null ? `File #${fileId}` : 'Inspector')
  const titlePath = data?.relPath ?? activeHint?.relPath ?? null
  const titleAssetType = data?.assetType ?? activeHint?.assetType ?? ''
  const titleKindHint = data?.kindHint ?? activeHint?.kindHint ?? undefined

  const version = data?.latestVersion ?? null
  const pendingOpt = data ? optimisticReview[data.id] : undefined
  const effectiveReviewStatus: ReviewStatusUi | null = version
    ? pendingOpt && pendingOpt.versionId === version.id
      ? pendingOpt.status
      : version.reviewStatus
    : null
  const isSavingThisFile = data !== null && savingFileIds.includes(data.id)
  const visibleReviewError = data !== null && reviewError?.fileId === data.id ? reviewError.text : null

  const handleReviewChange = useCallback(
    async (nextStatus: ReviewStatusUi) => {
      if (!data || !data.latestVersion) return
      const targetFileId = data.id
      const versionId = data.latestVersion.id
      const currentStatus =
        optimisticReview[targetFileId]?.versionId === versionId
          ? optimisticReview[targetFileId]!.status
          : data.latestVersion.reviewStatus
      if (currentStatus === nextStatus) return
      // Enforce strictly one in-flight write per file at a time.
      if (inFlightWritesRef.current.has(targetFileId)) return

      inFlightWritesRef.current.add(targetFileId)
      setSavingFileIds((cur) => (cur.includes(targetFileId) ? cur : [...cur, targetFileId]))
      setReviewError((prev) => (prev?.fileId === targetFileId ? null : prev))
      setOptimisticReview((prev) => ({ ...prev, [targetFileId]: { versionId, status: nextStatus } }))

      try {
        const res = await changeReview(versionId, nextStatus, '', false)
        if (!res.ok) {
          // Roll back optimistic status cleanly.
          setOptimisticReview((prev) => {
            const copy = { ...prev }
            delete copy[targetFileId]
            return copy
          })
          setReviewError({ fileId: targetFileId, text: res.error || 'Could not save the review status.' })
          return
        }
        setFetchState((prev) => {
          if (prev.kind !== 'loaded' || prev.fileId !== targetFileId || prev.data.latestVersion?.id !== versionId) {
            return prev
          }
          return {
            ...prev,
            data: {
              ...prev.data,
              latestVersion: { ...prev.data.latestVersion, reviewStatus: nextStatus },
            },
          }
        })
        setOptimisticReview((prev) => {
          const copy = { ...prev }
          delete copy[targetFileId]
          return copy
        })
        onMutated?.()
      } catch (err) {
        // Roll back optimistic status on DatabaseBusyError / DatabaseClosingError / 503 / network failure.
        setOptimisticReview((prev) => {
          const copy = { ...prev }
          delete copy[targetFileId]
          return copy
        })
        setReviewError({ fileId: targetFileId, text: formatReviewError(err) })
      } finally {
        inFlightWritesRef.current.delete(targetFileId)
        setSavingFileIds((cur) => cur.filter((id) => id !== targetFileId))
      }
    },
    [data, onMutated, optimisticReview],
  )

  const panelStyle: React.CSSProperties = narrow
    ? {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        width: 'min(360px, 100%)',
        zIndex: 20,
        background: 'var(--gg-panel, var(--mantine-color-body))',
        borderLeft: '1px solid var(--mantine-color-default-border)',
        boxShadow: 'var(--mantine-shadow-md)',
        overflowY: 'auto',
        padding: 12,
        boxSizing: 'border-box',
      }
    : {
        width: 340,
        flex: '0 0 340px',
        height: '100%',
        background: 'var(--gg-panel, var(--mantine-color-body))',
        borderLeft: '1px solid var(--mantine-color-default-border)',
        overflowY: 'auto',
        padding: 12,
        boxSizing: 'border-box',
      }

  return (
    <aside aria-label="File inspector" data-testid="files-inspector" style={panelStyle}>
      <Stack gap="sm">
        <Group justify="space-between" align="flex-start" wrap="nowrap" gap="xs">
          <Group gap="xs" wrap="nowrap" align="center" style={{ minWidth: 0, flex: 1 }}>
            {titleAssetType ? <TypeIcon type={titleAssetType} name={titleName} hint={titleKindHint} size={20} /> : null}
            <Title order={2} size="h5" data-testid="inspector-title" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {titleName}
            </Title>
          </Group>
          <ActionIcon
            variant="subtle"
            size="sm"
            aria-label="Close inspector"
            data-testid="inspector-close"
            onClick={onClose}
          >
            <span aria-hidden="true">&times;</span>
          </ActionIcon>
        </Group>

        {titlePath ? (
          <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
            {titlePath}
          </Text>
        ) : null}

        {fileId === null ? (
          <Text size="sm" c="dimmed" data-testid="inspector-empty">
            Select a file to inspect its details.
          </Text>
        ) : (
          <>
            <Group justify="space-between" align="center" gap="xs">
              <Link
                className="gg-link"
                href={`/files/${fileId}`}
                data-testid="inspector-open-full"
                onClick={() => onOpenFull?.(fileId)}
                style={{ fontSize: 13, fontWeight: 500 }}
              >
                Open full preview &rarr;
              </Link>
              {data && data.status !== 'present' ? (
                <Text size="xs" c="dimmed">
                  {data.status}
                </Text>
              ) : null}
            </Group>

            {loading ? (
              <Text size="sm" c="dimmed" data-testid="inspector-loading">
                Loading details&hellip;
              </Text>
            ) : error ? (
              <Stack gap="xs" data-testid="inspector-error">
                <Alert color="red" role="alert">
                  {error}
                </Alert>
                <Button
                  size="compact-sm"
                  variant="default"
                  w="fit-content"
                  data-testid="inspector-retry"
                  onClick={() => setReloadNonce((n) => n + 1)}
                >
                  Try again
                </Button>
              </Stack>
            ) : data ? (
              <>
                <InspectorPoster
                  key={data.id}
                  thumbnailUrl={data.thumbnailUrl}
                  isCode={data.isCode}
                  assetType={data.assetType}
                  name={data.name}
                  ext={data.ext}
                  kindHint={data.kindHint}
                />

                {!data.isCode && data.assetType === 'audio' ? (
                  <audio
                    key={`audio-${data.id}`}
                    controls
                    preload="none"
                    src={`/files/${data.id}/raw`}
                    data-testid="inspector-audio-player"
                    aria-label={`Audition ${data.name}`}
                    style={{ width: '100%', height: 32 }}
                  />
                ) : null}

                <Table aria-label="File summary" withRowBorders>
                  <TableTbody>
                    <TableTr>
                      <TableTh scope="row" w="36%">
                        Type
                      </TableTh>
                      <TableTd>
                        {data.isCode ? 'Code' : data.subtype ? `${data.subtype} (${data.assetType})` : data.assetType}
                      </TableTd>
                    </TableTr>
                    <TableTr>
                      <TableTh scope="row">Size</TableTh>
                      <TableTd className="gg-num">{formatSize(data.size, sizeMode)}</TableTd>
                    </TableTr>
                    {data.mtimeMs ? (
                      <TableTr>
                        <TableTh scope="row">Modified</TableTh>
                        <TableTd className="gg-num">{new Date(data.mtimeMs).toLocaleDateString()}</TableTd>
                      </TableTr>
                    ) : null}
                  </TableTbody>
                </Table>

                <OpenReveal
                  fileId={data.id}
                  isCode={data.isCode}
                  ext={data.ext}
                  relPath={data.relPath}
                  engineHint={
                    data.godotFacts
                      ? 'godot'
                      : data.unityFacts
                        ? 'unity'
                        : data.unrealFacts
                          ? 'unreal'
                          : data.gamemakerView
                            ? 'gamemaker'
                            : null
                  }
                />

                {version && effectiveReviewStatus ? (
                  <>
                    <Divider />
                    <section aria-labelledby="insp-review-h" data-testid="inspector-review">
                      <Stack gap="xs">
                        <Group justify="space-between" align="center" gap="xs" wrap="wrap">
                          <Title order={3} size="h6" id="insp-review-h">
                            Review
                          </Title>
                          <ReviewBadge status={effectiveReviewStatus} testId="inspector-review-badge" />
                        </Group>
                        <Link className="gg-link" href={`/versions/${version.id}`} data-testid="inspector-version-link" style={{ fontSize: 13 }}>
                          {version.label}
                        </Link>
                        <Group gap={6} wrap="wrap">
                          {REVIEW_ORDER.map((status) => {
                            const ui = REVIEW_UI[status]
                            const active = effectiveReviewStatus === status
                            return (
                              <Button
                                key={status}
                                type="button"
                                size="compact-xs"
                                color={active ? ui.color : undefined}
                                variant={active ? 'filled' : 'default'}
                                disabled={isSavingThisFile}
                                aria-pressed={active}
                                data-testid={`inspector-review-${status}`}
                                onClick={() => void handleReviewChange(status)}
                              >
                                <span aria-hidden="true">{ui.glyph}</span>&nbsp;{ui.label}
                              </Button>
                            )
                          })}
                        </Group>
                        {visibleReviewError ? (
                          <Text size="xs" c="red" role="alert" data-testid="inspector-review-error">
                            {visibleReviewError}
                          </Text>
                        ) : null}
                      </Stack>
                    </section>
                  </>
                ) : null}

                {data.budgetEval ? (
                  <>
                    <Divider />
                    <BudgetStrip evaluation={data.budgetEval} scopeLabel="Budget" />
                  </>
                ) : null}

                <SpecCard specs={data.specs} subtype={data.subtype} />

                {data.quakeFacts ? (
                  <>
                    <Divider />
                    <QuakeFactsCard facts={data.quakeFacts} />
                  </>
                ) : null}
                {data.godotFacts ? (
                  <>
                    <Divider />
                    <GodotFactsCard facts={data.godotFacts} />
                  </>
                ) : null}
                {data.unrealFacts ? (
                  <>
                    <Divider />
                    <UnrealFactsCard facts={data.unrealFacts} />
                  </>
                ) : null}
                {data.unityFacts ? (
                  <>
                    <Divider />
                    <UnityFactsCard facts={data.unityFacts} />
                  </>
                ) : null}
                {data.gamemakerView ? (
                  <>
                    <Divider />
                    <GameMakerCard view={data.gamemakerView} />
                  </>
                ) : null}

                <Divider />
                <section
                  aria-labelledby="insp-tags-h"
                  onClickCapture={(e) => {
                    const target = e.target as HTMLElement | null
                    if (target?.closest('button[type="button"]')) scheduleTagRefresh()
                  }}
                  onSubmitCapture={() => scheduleTagRefresh()}
                >
                  <Title order={3} size="h6" id="insp-tags-h" mb="xs">
                    Tags
                  </Title>
                  <TagEditor key={data.id} fileId={data.id} tags={data.tags} hidden={data.hiddenTags} />
                </section>
              </>
            ) : null}
          </>
        )}
      </Stack>
    </aside>
  )
}
