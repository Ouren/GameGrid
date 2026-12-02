import React from 'react'

import audio from './icons/audio.svg'
import engine from './icons/engine.svg'
import image from './icons/image.svg'
import model3d from './icons/model3d.svg'
import other from './icons/other.svg'
import video from './icons/video.svg'

/**
 * Small icons for kinds of file. Icons made by Delapouite (game-icons.net, CC BY 3.0); the credit is in
 * Settings and in src/components/app/icons/. They are shown with <img>, never inlined, and are
 * decorative: the kind is always written next to them.
 */
const GROUPS: Record<string, { src: string }> = { model3d, image, engine, audio, video, other }

const MODEL_3D = new Set(['gltf', 'fbx', 'obj', 'stl', 'ply', 'blend', 'bin', 'mtl'])
const IMAGE = new Set(['png', 'jpg', 'webp', 'gif', 'tga', 'bmp', 'psd', 'kra', 'aseprite', 'exr', 'hdr', 'svg'])
const ENGINE = new Set(['tscn', 'tres', 'scn', 'yy', 'yyp', 'uasset', 'umap'])

export function typeGroup(assetType: string): keyof typeof GROUPS {
  if (MODEL_3D.has(assetType)) return 'model3d'
  if (IMAGE.has(assetType)) return 'image'
  if (ENGINE.has(assetType)) return 'engine'
  if (assetType === 'audio') return 'audio'
  if (assetType === 'video') return 'video'
  return 'other'
}

export function TypeIcon({ type, size = 16 }: { type: string; size?: number }) {
  const group = typeGroup(type)
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a small bundled static icon; next/image adds nothing here
    <img src={GROUPS[group].src} alt="" aria-hidden="true" width={size} height={size} data-testid="type-icon" data-group={group} className="gg-icon" style={{ width: size, height: size, flex: `0 0 ${size}px`, display: 'inline-block', verticalAlign: 'middle' }} />
  )
}
