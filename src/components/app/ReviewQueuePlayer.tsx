'use client'

import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Paper,
  SegmentedControl,
  Stack,
  Text,
  Title,
} from '@mantine/core'
import Link from 'next/link'
import React, { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'

import {
  AnnotationOverlay,
  mediaPinMatches,
  type AnnotationTool,
  type MediaPin,
} from '@/components/preview/AnnotationOverlay'
import {
  cameraPoseClose,
  formatTimecode,
  type AnnotationStroke,
  type Camera3DPose,
  type NoteAnnotation,
} from '@/model/noteAnnotation'
import type { PlaylistView } from '@/model/playlists'
import type { ReviewReplyPreview } from '@/model/reviewPack'
import { createViewSync } from '@/preview/sync'

import { EmptyState } from './EmptyState'
import { NoteThread } from './NoteThread'
import { REVIEW_UI, ReviewBadge } from './ReviewBadge'
import { changeReview } from './reviewActions'
import { exportPlaylistSummaryAction, loadReviewItemAction, type ReviewItemData } from './reviewQueueActions'
import { VersionPreview, type VersionPreviewItem } from './VersionPreview'

const PLAYER_SYNC_ID = Symbol('review-queue-player')

const COLORS = [
  { hex: '#e03131', label: 'Red' },
  { hex: '#f08c00', label: 'Amber' },
  { hex: '#2f9e44', label: 'Green' },
  { hex: '#1971c2', label: 'Blue' },
  { hex: '#ffffff', label: 'White' },
] as const

export const is3DPreviewKind = (kind?: string) =>
  kind === 'mesh' ||
  kind === 'fbx' ||
  kind === 'obj' ||
  kind === 'stl' ||
  kind === 'ply' ||
  kind === 'dae' ||
  kind === 'material' ||
  kind === 'scene-3d' ||
  kind === 'godot-shader' ||
  kind === 'quake-map'

/** Two-column screening layout only when the player itself is wide enough; stacks below 960px (768px half-screen). */
const LAYOUT_CSS = `
.gg-review-split-host { container: gg-review-split / inline-size; min-width: 0; }
.gg-review-split { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; align-items: start; min-width: 0; }
.gg-review-split > * { min-width: 0; }
@container gg-review-split (min-width: 960px) {
  .gg-review-split { grid-template-columns: minmax(0, 1fr) minmax(300px, 380px); }
}
`

/** Live playback position of the media inside the stage: video/audio time and/or the viewer's frame index. */
const readLiveMediaPin = (root: HTMLElement | null): MediaPin => {
  if (!root) return {}
  const media = root.querySelector('video, audio') as HTMLMediaElement | null
  const timeS = media && Number.isFinite(media.currentTime) ? Number(media.currentTime.toFixed(3)) : undefined
  const frameAttr = root.querySelector('[data-frame]')?.getAttribute('data-frame')
  const frame = frameAttr !== null && frameAttr !== undefined && /^\d+$/.test(frameAttr) ? Number(frameAttr) : undefined
  return { ...(timeS !== undefined ? { timeS } : {}), ...(frame !== undefined ? { frame } : {}) }
}

const MEDIA_POSITION_EVENTS = ['timeupdate', 'seeked', 'seeking', 'play', 'pause', 'loadeddata', 'durationchange'] as const

const isEditableTarget = (el: EventTarget | null): boolean => {
  if (!el || !(el instanceof HTMLElement)) return false
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (el.isContentEditable || el.closest('[contenteditable="true"]')) return true
  return false
}

export function ReviewQueuePlayer({
  playlist,
  versionIds,
  initialItem,
}: {
  playlist: PlaylistView
  versionIds: number[]
  initialItem: ReviewItemData | null
}) {
  // Snapshot initial queue order for this screening session so triaging an item
  // out of a dynamic filter doesn't yank the current player mid-review.
  const [queueIds] = useState(versionIds)
  const [index, setIndex] = useState(0)
  const [item, setItem] = useState<ReviewItemData | null>(initialItem)
  const [loadingItem, startLoad] = useTransition()
  const [triagePending, startTriage] = useTransition()
  const [shortcutsEnabled, setShortcutsEnabled] = useState(true)
  const [createTask, setCreateTask] = useState(initialItem?.createTaskDefault ?? true)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)

  const [activeFile, setActiveFile] = useState<VersionPreviewItem | null>(
    initialItem?.previewItems[0] ?? null,
  )
  const [sync, setSync] = useState(() => createViewSync())
  const [cameraMatchesPose, setCameraMatchesPose] = useState(true)
  const liveCameraRef = useRef<Camera3DPose | null>(null)
  const targetPoseRef = useRef<Camera3DPose | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  const replyInputRef = useRef<HTMLInputElement>(null)
  const loadSeqRef = useRef(0)
  const [replyPending, setReplyPending] = useState(false)
  const [replyDraft, setReplyDraft] = useState<{ raw: unknown; preview: ReviewReplyPreview } | null>(null)

  const [drawing, setDrawing] = useState(false)
  const [tool, setTool] = useState<AnnotationTool>('freehand')
  const [color, setColor] = useState<string>(COLORS[0].hex)
  const [draftStrokes, setDraftStrokes] = useState<AnnotationStroke[]>([])
  const [draftCamera3d, setDraftCamera3d] = useState<Camera3DPose | null>(null)
  const [draftTimeS, setDraftTimeS] = useState<number | undefined>(undefined)
  const [draftFrame, setDraftFrame] = useState<number | undefined>(undefined)
  const [activeNote, setActiveNote] = useState<{ noteId: number; ann: NoteAnnotation } | null>(null)

  useEffect(() => {
    const unsubCam = sync.camera.subscribe(PLAYER_SYNC_ID, (pose) => {
      liveCameraRef.current = pose
      const target = targetPoseRef.current
      if (!target) return
      const next = cameraPoseClose(pose, target, 0.04)
      setCameraMatchesPose((prev) => (prev === next ? prev : next))
    })
    return () => unsubCam()
  }, [sync])

  const resetSpatialState = useCallback(() => {
    setDrawing(false)
    setDraftStrokes([])
    setDraftCamera3d(null)
    setDraftTimeS(undefined)
    setDraftFrame(undefined)
    setActiveNote(null)
    liveCameraRef.current = null
    setCameraMatchesPose(true)
    setSync(createViewSync())
  }, [])

  const selectIndex = useCallback(
    (nextIdx: number) => {
      if (nextIdx < 0 || nextIdx >= queueIds.length) return
      const targetId = queueIds[nextIdx]!
      const seq = ++loadSeqRef.current
      setIndex(nextIdx)
      setMsg(null)
      resetSpatialState()
      startLoad(async () => {
        const res = await loadReviewItemAction(targetId)
        if (seq !== loadSeqRef.current) return
        if (!res.ok) {
          setMsg({ text: res.error, bad: true })
          return
        }
        setItem(res.item)
        setActiveFile(res.item.previewItems[0] ?? null)
      })
    },
    [queueIds, resetSpatialState],
  )

  const reloadCurrent = useCallback(() => {
    if (!item) return
    const targetId = item.versionId
    const seq = ++loadSeqRef.current
    startLoad(async () => {
      const res = await loadReviewItemAction(targetId)
      if (seq !== loadSeqRef.current) return
      if (res.ok) setItem(res.item)
    })
  }, [item])

  const startDrawing = () => {
    if (!drawing) {
      setActiveNote(null)
      if (is3DPreviewKind(activeFile?.source?.kind) && liveCameraRef.current) {
        setDraftCamera3d(liveCameraRef.current)
      }
      const pin = readLiveMediaPin(stageRef.current)
      if (pin.timeS !== undefined) setDraftTimeS(pin.timeS)
      if (pin.frame !== undefined) setDraftFrame(pin.frame)
    }
    setDrawing((d) => !d)
  }

  const capturePinNow = () => {
    setActiveNote(null)
    if (is3DPreviewKind(activeFile?.source?.kind) && liveCameraRef.current) {
      setDraftCamera3d(liveCameraRef.current)
    }
    const pin = readLiveMediaPin(stageRef.current)
    if (pin.timeS !== undefined) setDraftTimeS(pin.timeS)
    if (pin.frame !== undefined) setDraftFrame(pin.frame)
  }

  const handleStrokeAdd = (stroke: AnnotationStroke) => {
    setActiveNote(null)
    if (!draftCamera3d && is3DPreviewKind(activeFile?.source?.kind) && liveCameraRef.current) {
      setDraftCamera3d(liveCameraRef.current)
    }
    setDraftStrokes((prev) => [...prev, stroke].slice(0, 32))
  }

  const clearDraft = () => {
    setDrawing(false)
    setDraftStrokes([])
    setDraftCamera3d(null)
    setDraftTimeS(undefined)
    setDraftFrame(undefined)
  }

  const pendingAnnotation = useMemo<NoteAnnotation | null>(() => {
    const hasData =
      draftStrokes.length > 0 ||
      draftCamera3d !== null ||
      draftTimeS !== undefined ||
      draftFrame !== undefined
    if (!hasData) return null
    return {
      schema: 1,
      ...(activeFile?.id ? { fileId: activeFile.id } : {}),
      ...(draftTimeS !== undefined ? { timeS: draftTimeS } : {}),
      ...(draftFrame !== undefined ? { frame: draftFrame } : {}),
      ...(draftCamera3d ? { camera3d: draftCamera3d } : {}),
      ...(draftStrokes.length > 0 ? { strokes: draftStrokes } : {}),
    }
  }, [activeFile, draftCamera3d, draftFrame, draftStrokes, draftTimeS])

  const handleSelectAnnotation = (ann: NoteAnnotation, noteId: number) => {
    setDrawing(false)
    setActiveNote({ noteId, ann })
    if (ann.camera3d) {
      sync.camera.publish(PLAYER_SYNC_ID, ann.camera3d)
      liveCameraRef.current = ann.camera3d
      setCameraMatchesPose(true)
    }
    if (ann.timeS !== undefined) {
      sync.play.publish(PLAYER_SYNC_ID, { playing: false, time: ann.timeS })
      const media = stageRef.current?.querySelector('video, audio') as HTMLMediaElement | null
      if (media) media.currentTime = ann.timeS
    } else if (ann.frame !== undefined && activeFile?.source?.kind === 'sprite') {
      // Sprite viewers take the frame index as the shared play time.
      sync.play.publish(PLAYER_SYNC_ID, { playing: false, time: ann.frame })
    }
  }

  const triage = useCallback(
    (status: 'approved' | 'needs-changes') => {
      if (!item || triagePending) return
      setMsg(null)
      startTriage(async () => {
        const res = await changeReview(item.versionId, status, '', status === 'needs-changes' && createTask)
        if (!res.ok) {
          setMsg({ text: res.error, bad: true })
          return
        }
        setItem((prev) => (prev ? { ...prev, reviewStatus: status } : prev))
        setMsg({
          text: status === 'approved' ? 'Approved.' : 'Marked as needs changes.',
          bad: false,
        })
        reloadCurrent()
      })
    },
    [createTask, item, reloadCurrent, triagePending],
  )

  const focusComposer = useCallback(() => {
    const target = composerRef.current?.querySelector<HTMLElement>('[contenteditable="true"], textarea, input')
    target?.focus()
    composerRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])

  const exportQueue = () => {
    startTriage(async () => {
      const r = await exportPlaylistSummaryAction(playlist.id)
      if (!r.ok) {
        setMsg({ text: r.error, bad: true })
        return
      }
      const url = URL.createObjectURL(new Blob([r.markdown], { type: 'text/markdown;charset=utf-8' }))
      const a = document.createElement('a')
      a.href = url
      a.download = r.filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      setMsg({ text: `Exported ${r.filename} (${r.count} versions).`, bad: false })
    })
  }

  const exportReviewPack = async () => {
    setReplyPending(true)
    setMsg(null)
    try {
      const res = await fetch(`/runtime/review/${playlist.id}/pack`)
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null
        setMsg({ text: body?.error || 'Could not export portable review pack.', bad: true })
        return
      }
      const html = await res.text()
      const cd = res.headers.get('content-disposition') ?? ''
      const extMatch = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(cd)
      let parsedName = ''
      if (extMatch?.[1]) {
        try {
          parsedName = decodeURIComponent(extMatch[1].trim())
        } catch {
          parsedName = extMatch[1].trim()
        }
      } else {
        const quoted = /filename\s*=\s*"([^"]+)"/i.exec(cd)
        const token = /filename\s*=\s*([^;\s]+)/i.exec(cd)
        parsedName = (quoted?.[1] ?? token?.[1] ?? '').trim()
      }
      const safeName = parsedName.replace(/[/\\]+/g, '')
      const filename = safeName || `review-pack-${playlist.id}.html`
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      setMsg({ text: `Exported offline review pack ${filename}.`, bad: false })
    } catch {
      setMsg({ text: 'Could not export portable review pack.', bad: true })
    } finally {
      setReplyPending(false)
    }
  }

  const handleReplyFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0]
    e.currentTarget.value = ''
    if (!file) return
    setReplyPending(true)
    setMsg(null)
    let raw: unknown
    try {
      const text = await file.text()
      raw = JSON.parse(text) as unknown
    } catch {
      setMsg({ text: 'Invalid JSON in selected feedback reply file.', bad: true })
      setReplyPending(false)
      return
    }
    try {
      const res = await fetch(`/runtime/review/${playlist.id}/import-reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'preview', reply: raw }),
      })
      const data = (await res.json().catch(() => null)) as { ok?: boolean; preview?: ReviewReplyPreview; error?: string } | null
      if (!res.ok || !data?.ok || !data.preview) {
        setMsg({ text: data?.error || 'Could not read feedback reply file.', bad: true })
        return
      }
      setReplyDraft({ raw, preview: data.preview })
    } catch {
      setMsg({ text: 'Could not upload feedback reply file.', bad: true })
    } finally {
      setReplyPending(false)
    }
  }

  const applyImportedReply = async () => {
    if (!replyDraft) return
    setReplyPending(true)
    setMsg(null)
    try {
      const res = await fetch(`/runtime/review/${playlist.id}/import-reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'apply', reply: replyDraft.raw }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        applied?: { appliedStatuses: number; notesCreated: number; skippedMissing: number; skippedOutOfQueue?: number }
        error?: string
      } | null
      if (!res.ok || !data?.ok || !data.applied) {
        setMsg({ text: data?.error || 'Could not apply feedback reply.', bad: true })
        return
      }
      const { appliedStatuses, notesCreated, skippedMissing, skippedOutOfQueue } = data.applied
      setReplyDraft(null)
      setMsg({
        text: `Imported feedback: ${appliedStatuses} status update(s), ${notesCreated} note(s)${skippedMissing ? `, ${skippedMissing} missing skipped` : ''}${skippedOutOfQueue ? `, ${skippedOutOfQueue} out-of-queue skipped` : ''}.`,
        bad: false,
      })
      reloadCurrent()
    } catch {
      setMsg({ text: 'Could not apply feedback reply.', bad: true })
    } finally {
      setReplyPending(false)
    }
  }

  // WCAG 2.1.4 guarded single-key review shortcuts (A, N, C, J, K)
  useEffect(() => {
    if (!shortcutsEnabled) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (isEditableTarget(e.target)) return
      if (document.querySelector('[role="dialog"]')) return

      const key = e.key.toLowerCase()
      if (key === 'a') {
        e.preventDefault()
        triage('approved')
      } else if (key === 'n') {
        e.preventDefault()
        triage('needs-changes')
      } else if (key === 'c') {
        e.preventDefault()
        focusComposer()
      } else if (key === 'j') {
        e.preventDefault()
        if (index + 1 < queueIds.length) selectIndex(index + 1)
      } else if (key === 'k') {
        e.preventDefault()
        if (index - 1 >= 0) selectIndex(index - 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [focusComposer, index, selectIndex, shortcutsEnabled, triage, queueIds.length])

  const shownStrokes = activeNote ? (activeNote.ann.strokes ?? []) : draftStrokes
  const targetPose = activeNote ? activeNote.ann.camera3d : draftCamera3d
  useEffect(() => {
    targetPoseRef.current = targetPose ?? null
    if (!targetPose || !liveCameraRef.current) {
      setCameraMatchesPose(true)
      return
    }
    setCameraMatchesPose(cameraPoseClose(liveCameraRef.current, targetPose, 0.04))
  }, [targetPose])
  const is3D = is3DPreviewKind(activeFile?.source?.kind)

  // Video / sprite marks belong to the pinned time or frame: show them only on or near it.
  const pinTimeS = activeNote ? activeNote.ann.timeS : draftTimeS
  const pinFrame = activeNote ? activeNote.ann.frame : draftFrame
  const [pinInRange, setPinInRange] = useState(true)
  const stageItemId = item?.versionId ?? null
  const stageFileId = activeFile?.id ?? null
  useEffect(() => {
    const root = stageRef.current
    const pin: MediaPin = { timeS: pinTimeS, frame: pinFrame }
    const refresh = () => setPinInRange(mediaPinMatches(pin, readLiveMediaPin(root)))
    refresh()
    if (!root || (pinTimeS === undefined && pinFrame === undefined)) return
    for (const name of MEDIA_POSITION_EVENTS) root.addEventListener(name, refresh, true)
    // Sprite/video viewers publish their frame index as `data-frame`; viewers also mount lazily.
    const observer = new MutationObserver(refresh)
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-frame'] })
    return () => {
      for (const name of MEDIA_POSITION_EVENTS) root.removeEventListener(name, refresh, true)
      observer.disconnect()
    }
  }, [pinTimeS, pinFrame, stageItemId, stageFileId])

  const spatialOk = is3D ? !targetPose || cameraMatchesPose : pinInRange
  const overlayVisible = drawing || (shownStrokes.length > 0 && spatialOk)

  if (queueIds.length === 0 || !item) {
    return (
      <Stack gap="md">
        <Group justify="space-between" align="center">
          <Title order={1} size="h3">
            {playlist.name}
          </Title>
        </Group>
        <EmptyState
          icon="version"
          testId="review-queue-empty"
          action={
            <Button component={Link} prefetch={false} href="/review" variant="default" size="sm">
              Back to queues
            </Button>
          }
        >
          No versions match this review queue yet.
        </EmptyState>
      </Stack>
    )
  }

  return (
    <Stack gap="sm" data-testid="review-queue-player">
      {/* Top screening-room transport header */}
      <Group justify="space-between" align="center" wrap="wrap" gap="xs">
        <Group gap="xs" wrap="wrap" align="center">
          <Button component={Link} prefetch={false} href="/review" size="compact-sm" variant="subtle">
            ← Queues
          </Button>
          <Title order={1} size="h4">
            {playlist.name}
          </Title>
          <Badge variant="outline" color="gray" size="sm" className="gg-num" data-testid="review-queue-counter">
            {index + 1} / {queueIds.length}
          </Badge>
          <Button
            size="compact-sm"
            variant="default"
            disabled={index <= 0 || loadingItem}
            onClick={() => selectIndex(index - 1)}
            data-testid="review-prev"
          >
            Prev (K)
          </Button>
          <Button
            size="compact-sm"
            variant="default"
            disabled={index + 1 >= queueIds.length || loadingItem}
            onClick={() => selectIndex(index + 1)}
            data-testid="review-next"
          >
            Next (J)
          </Button>
        </Group>

        <Group gap="xs" wrap="wrap" align="center">
          <Checkbox
            size="xs"
            label="Shortcuts (A/N/C/J/K)"
            checked={shortcutsEnabled}
            onChange={(e) => setShortcutsEnabled(e.currentTarget.checked)}
            data-testid="review-shortcuts-toggle"
          />
          <Button
            size="compact-sm"
            variant="default"
            loading={triagePending}
            onClick={exportQueue}
            data-testid="review-queue-export"
          >
            Export Markdown
          </Button>
          <Button
            size="compact-sm"
            variant="default"
            loading={replyPending}
            onClick={exportReviewPack}
            data-testid="review-queue-export-pack"
          >
            Export Review Pack
          </Button>
          <Button
            size="compact-sm"
            variant="default"
            loading={replyPending}
            onClick={() => replyInputRef.current?.click()}
            data-testid="review-queue-import-reply"
          >
            Import Feedback
          </Button>
          <input
            ref={replyInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleReplyFileChange}
            style={{ display: 'none' }}
            aria-label="Import offline review feedback JSON"
          />
        </Group>
      </Group>

      {replyDraft ? (
        <Alert color="blue" title={`Feedback from ${replyDraft.preview.reviewer}`} data-testid="review-reply-preview">
          <Stack gap="xs">
            <Text size="sm">
              {replyDraft.preview.statusChanges} status change(s), {replyDraft.preview.notesToAdd} note(s), and {replyDraft.preview.strokesToAdd} draw-over stroke(s) across {replyDraft.preview.totalDecisions} version(s).
              {replyDraft.preview.missingVersions.length
                ? ` ${replyDraft.preview.missingVersions.length} version(s) not found in this workspace and will be skipped.`
                : ''}
              {replyDraft.preview.outOfQueueVersions.length
                ? ` ${replyDraft.preview.outOfQueueVersions.length} version(s) are outside this review queue and will be skipped.`
                : ''}
            </Text>
            <Group gap="xs">
              <Button
                size="compact-sm"
                color="blue"
                loading={replyPending}
                disabled={
                  replyDraft.preview.statusChanges === 0 &&
                  replyDraft.preview.notesToAdd === 0 &&
                  replyDraft.preview.strokesToAdd === 0
                }
                onClick={applyImportedReply}
                data-testid="review-reply-apply"
              >
                Apply feedback
              </Button>
              <Button size="compact-sm" variant="default" disabled={replyPending} onClick={() => setReplyDraft(null)}>
                Cancel
              </Button>
            </Group>
          </Stack>
        </Alert>
      ) : null}

      {/* Main screening stage + triage/notes side panel: two columns only when the player is >= 960px wide. */}
      <style>{LAYOUT_CSS}</style>
      <div className="gg-review-split-host">
      <div className="gg-review-split" data-testid="review-queue-layout">
          <Paper withBorder radius="md" p="sm" style={{ minWidth: 0 }}>
            <Stack gap="xs">
              <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                <Group gap="xs" wrap="wrap" align="center">
                  <Text fw={700} data-testid="review-item-title">
                    {item.assetName} v{item.versionNumber}
                  </Text>
                  <ReviewBadge status={item.reviewStatus} testId="review-item-badge" />
                  <Link prefetch={false} className="gg-link" href={`/versions/${item.versionId}`} style={{ fontSize: 12 }}>
                    Open version page
                  </Link>
                </Group>
              </Group>

              {/* Draw-over & spatial pin toolbar */}
              <Group gap="xs" wrap="wrap" align="center">
                <Button
                  type="button"
                  size="compact-sm"
                  variant={drawing ? 'filled' : 'default'}
                  color={drawing ? 'orange' : undefined}
                  onClick={startDrawing}
                  data-testid="review-draw-toggle"
                >
                  {drawing ? 'Done drawing' : 'Draw over'}
                </Button>
                {drawing ? (
                  <>
                    <SegmentedControl
                      size="xs"
                      value={tool}
                      onChange={(v) => setTool(v as AnnotationTool)}
                      data={[
                        { value: 'freehand', label: 'Pen' },
                        { value: 'arrow', label: 'Arrow' },
                        { value: 'rect', label: 'Rect' },
                        { value: 'ellipse', label: 'Circle' },
                      ]}
                      data-testid="review-draw-tool"
                    />
                    <Group gap={4}>
                      {COLORS.map((c) => (
                        <button
                          key={c.hex}
                          type="button"
                          aria-label={`Color ${c.label}`}
                          onClick={() => setColor(c.hex)}
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: '50%',
                            background: c.hex,
                            border: color === c.hex ? '2px solid var(--mantine-primary-color-filled)' : '1px solid #888',
                            cursor: 'pointer',
                          }}
                        />
                      ))}
                    </Group>
                  </>
                ) : null}
                <Button
                  type="button"
                  size="compact-sm"
                  variant="subtle"
                  onClick={capturePinNow}
                  data-testid="review-pin-capture"
                >
                  Pin {is3D ? '3D pose' : 'frame/time'}
                </Button>
                {draftStrokes.length > 0 ? (
                  <Button
                    type="button"
                    size="compact-sm"
                    variant="subtle"
                    onClick={() => setDraftStrokes((s) => s.slice(0, -1))}
                  >
                    Undo mark
                  </Button>
                ) : null}
                {pendingAnnotation ? (
                  <Button type="button" size="compact-sm" variant="subtle" color="red" onClick={clearDraft}>
                    Clear pin
                  </Button>
                ) : null}
                {activeNote ? (
                  <Button type="button" size="compact-xs" variant="light" onClick={() => setActiveNote(null)}>
                    Showing note #{activeNote.noteId} (Clear)
                  </Button>
                ) : null}
                {pendingAnnotation ? (
                  <Badge size="xs" variant="light" color="blue">
                    {[
                      pendingAnnotation.timeS !== undefined
                        ? `@ ${formatTimecode(pendingAnnotation.timeS, pendingAnnotation.frame)}`
                        : null,
                      pendingAnnotation.camera3d ? '3D pose captured' : null,
                      pendingAnnotation.strokes?.length ? `${pendingAnnotation.strokes.length} marks` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Badge>
                ) : null}
              </Group>

              <div ref={stageRef}>
                <VersionPreview
                  key={item.versionId}
                  versionId={item.versionId}
                  versionNumber={item.versionNumber}
                  items={item.previewItems}
                  truncatedCount={item.truncatedCount}
                  sync={sync}
                  onActiveFileChange={(nextFile) => {
                    setActiveFile(nextFile)
                    setActiveNote(null)
                  }}
                  overlay={
                    <AnnotationOverlay
                      strokes={shownStrokes}
                      drawing={drawing}
                      visible={overlayVisible}
                      tool={tool}
                      color={color}
                      onStrokeAdd={handleStrokeAdd}
                    />
                  }
                />
              </div>
            </Stack>
          </Paper>

          <Paper withBorder radius="md" p="sm" style={{ minWidth: 0 }}>
            <Stack gap="sm">
              <Stack gap="xs">
                <Text fw={600} size="sm">
                  Triage
                </Text>
                <Group gap="xs" wrap="wrap">
                  <Button
                    size="sm"
                    color="green"
                    variant={item.reviewStatus === 'approved' ? 'filled' : 'light'}
                    loading={triagePending}
                    onClick={() => triage('approved')}
                    data-testid="review-action-approve"
                  >
                    <span aria-hidden="true">{REVIEW_UI.approved.glyph}</span>&nbsp;Approve (A)
                  </Button>
                  <Button
                    size="sm"
                    color="orange"
                    variant={item.reviewStatus === 'needs-changes' ? 'filled' : 'light'}
                    loading={triagePending}
                    onClick={() => triage('needs-changes')}
                    data-testid="review-action-needs-changes"
                  >
                    <span aria-hidden="true">{REVIEW_UI['needs-changes'].glyph}</span>&nbsp;Needs changes (N)
                  </Button>
                  <Button size="sm" variant="default" onClick={focusComposer} data-testid="review-action-comment">
                    Note (C)
                  </Button>
                </Group>
                <Checkbox
                  size="xs"
                  label="Create task when marking Needs changes"
                  checked={createTask}
                  onChange={(e) => setCreateTask(e.currentTarget.checked)}
                />
                {msg ? (
                  <Alert color={msg.bad ? 'red' : 'green'} role={msg.bad ? 'alert' : 'status'} data-testid="review-triage-msg">
                    {msg.text}
                  </Alert>
                ) : null}
              </Stack>

              <NoteThread
                key={item.versionId}
                targetType="versions"
                targetId={item.versionId}
                notes={item.notes}
                me={item.me}
                onSelectAnnotation={handleSelectAnnotation}
                activeAnnotationNoteId={activeNote?.noteId ?? null}
                pendingAnnotation={pendingAnnotation}
                onClearPendingAnnotation={clearDraft}
                composerRef={composerRef}
              />
            </Stack>
          </Paper>
      </div>
      </div>
    </Stack>
  )
}
