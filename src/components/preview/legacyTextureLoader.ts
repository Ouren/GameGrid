/**
 * Texture loader for the older formats three.js has no browser decoder for: TGA, DDS (BC1-BC5 and
 * uncompressed), PCX. Uses our own decoders (src/engine/image), so model textures and the 2D preview
 * agree on what a file looks like. Registered on a LoadingManager by file extension; FBXLoader and
 * MTLLoader look handlers up there. Bytes come through the manager's URL modifier, like every
 * other sub-resource.
 */
import * as THREE from 'three'

import { decodeLegacyImage, sniffLegacyFormat } from '@/engine/image'

/** Texture references these handle, by extension. BMP is left to the browser's own decoder. */
export const LEGACY_TEXTURE_PATTERN = /\.(tga|targa|dds|pcx)$/i

export class LegacyTextureLoader extends THREE.DataTextureLoader {
  /** Bytes to texture data: RGBA rows flipped bottom-up, so UVs match textures loaded from <img>. */
  parse(buffer: ArrayBuffer): THREE.DataTextureLoaderTexData {
    const bytes = new Uint8Array(buffer)
    // TGA has no magic number: anything that is not BMP, DDS or PCX by content is tried as TGA.
    const format = sniffLegacyFormat(bytes, 'tga') ?? sniffLegacyFormat(bytes, 'pcx') ?? 'tga'
    const img = decodeLegacyImage(format, bytes)
    const row = img.width * 4
    const data = new Uint8Array(img.data.length)
    for (let y = 0; y < img.height; y++) data.set(img.data.subarray(y * row, (y + 1) * row), (img.height - 1 - y) * row)
    return {
      data,
      width: img.width,
      height: img.height,
      flipY: false,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
    }
  }
}

/** Adds the legacy handler to a manager (idempotent per manager). */
export function addLegacyTextureHandler(manager: THREE.LoadingManager): void {
  if (manager.getHandler('.tga') instanceof LegacyTextureLoader) return
  manager.addHandler(LEGACY_TEXTURE_PATTERN, new LegacyTextureLoader(manager))
}
