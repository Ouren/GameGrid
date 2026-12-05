/**
 * URI policy for glTF sub-resources (textures, buffers). Pure, so it can be unit tested and used by
 * the client viewer. Nothing leaves the app: absolute paths and scheme URIs are blocked; only inline
 * `data:` / `blob:` URIs (made by the loader itself) and relative refs under `resolveBase` pass.
 */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i

const DRIVE = /^[a-z]:[\\/]/i

/**
 * FBX texture refs: FBXLoader keeps only the part after the last backslash, but forward-slash
 * absolute paths (`C:/Users/x/tex.png`, `/home/x/tex.png`) reach us whole. Those map to their base
 * name, looked up next to the model through `resolveBase`. The absolute path itself is never used.
 * Real URLs (http:, file:, javascript:, ...) stay blocked.
 */
export function mapFbxUri(uri: string, resolveBase: string, mainUrl: string): string | null {
  // Windows separators first, so a relative `textures\wood\a.png` keeps its folders.
  const slashed = SCHEME.test(uri) && !DRIVE.test(uri) ? uri : uri.replaceAll('\\', '/')
  const direct = mapGltfUri(slashed, resolveBase, mainUrl)
  if (direct !== null) return direct
  if (!resolveBase) return null
  // Fallback for absolute paths (drive, POSIX or UNC): the base name, next to the model.
  const pathLike = DRIVE.test(uri) || uri.startsWith('/') || uri.startsWith('\\')
  if (!pathLike || uri.startsWith('//')) return null
  const name = slashed.split('/').pop() ?? ''
  if (!name || name === '.' || name === '..') return null
  return mapGltfUri(name, resolveBase, mainUrl)
}

/** Returns the URL to fetch, or null when the URI must be blocked. */
export function mapGltfUri(uri: string, resolveBase: string, mainUrl: string): string | null {
  if (uri === mainUrl) return uri
  if (/^data:/i.test(uri) || /^blob:/i.test(uri)) return uri
  if (!resolveBase) return null // .glb: everything is embedded; no external loads
  if (!uri || SCHEME.test(uri) || uri.startsWith('/') || uri.includes('\\') || uri.includes('\u0000')) return null
  let decoded: string
  try {
    decoded = decodeURIComponent(uri)
  } catch {
    return null
  }
  if (decoded.startsWith('/') || SCHEME.test(decoded) || decoded.includes('\\')) return null
  return resolveBase + encodeURIComponent(decoded)
}

/**
 * COLLADA image refs are URIs, and exporters often write the artist's own file as `file:///C:/...`
 * or `file:///home/...`. The `file:` scheme is dropped and the path goes through the FBX policy:
 * a relative path resolves beside the model, an absolute one by its base name only. Every other
 * scheme stays blocked.
 */
export function mapDaeUri(uri: string, resolveBase: string, mainUrl: string): string | null {
  // file:///C:/x/a.png, file:///home/x/a.png, file://server/share/a.png: all absolute.
  const m = /^file:(?:\/\/[^/]*)?(\/.*)?$/i.exec(uri)
  if (!m) return mapFbxUri(uri, resolveBase, mainUrl)
  const name = (m[1] ?? '').split(/[\\/]/).pop() ?? ''
  if (!name || name === '.' || name === '..' || !resolveBase) return null
  return mapGltfUri(name, resolveBase, mainUrl)
}
