/** Image extension sets (lowercase, no dot). Pure data: safe to import from server and browser code. */

/** Older formats our own decoders read (src/engine/image). */
export const LEGACY_IMAGE_EXTS: ReadonlySet<string> = new Set(['bmp', 'dib', 'tga', 'targa', 'icb', 'vda', 'vst', 'pcx', 'dds'])
/** High-dynamic-range formats analyzed by header and previewed with interactive exposure tone-mapping. */
export const HDR_IMAGE_EXTS: ReadonlySet<string> = new Set(['hdr', 'exr'])
/** Images the browser shows straight from /files/:id/raw. */
export const BROWSER_IMAGE_EXTS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
/** Images the browser cannot show: the preview asks /files/:id/image for a PNG made on the server. */
export const DECODED_IMAGE_EXTS: ReadonlySet<string> = new Set(['tif', 'tiff', ...LEGACY_IMAGE_EXTS])
/** Every image extension the image analyzer accepts. */
export const IMAGE_ANALYSIS_EXTS: ReadonlySet<string> = new Set([...BROWSER_IMAGE_EXTS, ...DECODED_IMAGE_EXTS, ...HDR_IMAGE_EXTS])
