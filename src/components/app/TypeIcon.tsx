import React from 'react'

import { fileKind } from '@/lib/fileKind'
import type { FileKind } from '@/lib/fileKind'

import animation from './icons/animation.svg'
import archive from './icons/archive.svg'
import audio from './icons/audio.svg'
import code from './icons/code.svg'
import data from './icons/data.svg'
import document from './icons/document.svg'
import engine from './icons/engine.svg'
import font from './icons/font.svg'
import image from './icons/image.svg'
import material from './icons/material.svg'
import model3d from './icons/model3d.svg'
import other from './icons/other.svg'
import scene from './icons/scene.svg'
import shader from './icons/shader.svg'
import video from './icons/video.svg'

/**
 * Small icons for kinds of file. The first few are by Delapouite (game-icons.net, CC BY 3.0); font, scene, material,
 * shader, animation, archive, document, data and code are original to GameGrid (MIT). The credit is in Settings and in
 * src/components/app/icons/. They are shown with <img>, never inlined, and are decorative: the kind is always written
 * next to them.
 */
const ICONS: Record<FileKind, { src: string }> = { image, model3d, audio, video, font, scene, material, shader, animation, archive, document, data, engine, code, other }

/** The icon group of a file: from the asset type the index stored and, when known, the file's name and optional kind hint. */
export function typeGroup(assetType: string, name?: string, hint?: FileKind): FileKind {
  return fileKind(assetType, name, hint)
}

export function TypeIcon({ type, name, hint, size = 16 }: { type: string; name?: string; hint?: FileKind; size?: number }) {
  const group = typeGroup(type, name, hint)
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a small bundled static icon; next/image adds nothing here
    <img src={ICONS[group].src} alt="" aria-hidden="true" decoding="async" width={size} height={size} data-testid="type-icon" data-group={group} className="gg-icon" style={{ width: size, height: size, flex: `0 0 ${size}px`, display: 'inline-block', verticalAlign: 'middle' }} />
  )
}
