'use client'

import { Modal, Text } from '@mantine/core'
import dynamic from 'next/dynamic'
import React, { useCallback, useMemo, useState } from 'react'

import type { SpriteSetSummary } from '@/lib/spriteSets'
import type { PreviewSource } from '@/preview/types'

import { useModalPause } from './runtimeActivity'

const SpritePlayer = dynamic(() => import('@/components/preview/SpritePlayer').then((m) => m.SpritePlayer), { ssr: false })

const DEFAULT_FLIPBOOK_FPS = 12

type SpriteSource = Extract<PreviewSource, { kind: 'sprite' }>

function FlipbookBody({ set, source }: { set: SpriteSetSummary; source: SpriteSource }) {
  const [rendered, setRendered] = useState(false)
  const [frame, setFrame] = useState(0)
  const onRendered = useCallback(() => setRendered(true), [])
  const onFrame = useCallback((i: number) => setFrame(i), [])

  return (
    <div data-testid="sprite-set-flipbook" data-rendered={String(rendered)} data-frame={String(frame)}>
      <SpritePlayer key={set.key} source={source} onRendered={onRendered} onFrame={onFrame} />
      <Text size="xs" c="dimmed" mt="xs">
        View-only grouping ({set.kind === 'sequence' ? `${set.memberIds.length} image files in this folder` : `${set.grid?.cols}×${set.grid?.rows} ${set.kind}`}). Nothing on disk is changed.
      </Text>
    </div>
  )
}

/** Accessible modal flipbook preview for a view-grouped loose image sequence or named strip/sheet. */
export function SpriteSetFlipbook({ set, onClose }: { set: SpriteSetSummary | null; onClose: () => void }) {
  const source = useMemo<SpriteSource | null>(() => {
    if (!set || set.memberIds.length === 0) return null
    return {
      kind: 'sprite',
      frames: set.memberIds.map((id) => `/files/${id}/raw`),
      fps: DEFAULT_FLIPBOOK_FPS,
      ...(set.grid ? { gridSlice: set.grid } : {}),
    }
  }, [set])

  useModalPause(Boolean(set && source))

  return (
    <Modal
      opened={Boolean(set && source)}
      onClose={onClose}
      title={set ? `${set.label} — ${set.frameCount} frames` : ''}
      size="lg"
      centered
      closeButtonProps={{ 'aria-label': 'Close flipbook preview' }}
    >
      {set && source ? <FlipbookBody key={set.key} set={set} source={source} /> : null}
    </Modal>
  )
}
