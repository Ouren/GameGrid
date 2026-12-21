'use client'

import dynamic from 'next/dynamic'
import { useMemo } from 'react'

import type { PbrSetMember } from '@/model/pbrSets'
import { buildPbrSetMaterialSource } from '@/preview/pbrSetMaterial'

const MaterialViewer = dynamic(() => import('./scene3d/MaterialViewer').then((m) => m.MaterialViewer), {
  ssr: false,
})

const NOOP = () => undefined

/**
 * Interactive 3D PBR material ball previewer for sibling texture sets (`PbrSetCard`).
 * Unified onto `MaterialViewer`, `buildMaterialScene`, `Viewport3dCanvas`, and `Lighting`
 * so all 5 bundled CC0 HDRIs, sky rotation/exposure/blur, view modes, Height/Displacement,
 * Opacity, Normal GL/DX flip, UV tiling, and turntable spin stay in one place.
 */
export function PbrMaterialBall({ members }: { members: readonly PbrSetMember[] }) {
  const source = useMemo(() => buildPbrSetMaterialSource(members), [members])
  return (
    <div data-testid="pbr-material-ball">
      <MaterialViewer source={source} onRendered={NOOP} compact testId="pbr-material-ball-viewer" />
    </div>
  )
}
