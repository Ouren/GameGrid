import { getPayload } from 'payload'
import React from 'react'

import { PosterHost } from '@/components/app/PosterHost'
import config from '@/payload.config'
import { getPreviewSource } from '@/preview'
import type { PreviewSource } from '@/preview'
import { isPosterable } from '@/preview/poster'

export const dynamic = 'force-dynamic'

type Posterable = Extract<PreviewSource, { kind: 'mesh' | 'fbx' }>

async function lookup(id: number): Promise<{ source: Posterable | null; problem?: string }> {
  try {
    const payload = await getPayload({ config: await config })
    const source = await getPreviewSource(payload, id)
    if (isPosterable(source)) return { source }
    return { source: null, problem: source.kind === 'none' ? source.reason : 'not a 3D file' }
  } catch {
    return { source: null, problem: 'could not read the file record' }
  }
}

/**
 * Hidden-window page for 3D poster thumbnails (B5). The Electron main process loads it, one file at
 * a time. No shell, profile gate or event stream: AppFrame renders posters bare. Default look only.
 */
export default async function PosterPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params
  if (!/^\d{1,15}$/.test(raw)) return <PosterHost id={0} source={null} problem="bad id" />
  const id = Number(raw)
  const { source, problem } = await lookup(id)
  return <PosterHost id={id} source={source} problem={problem} />
}
