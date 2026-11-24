/**
 * URI policy for glTF sub-resources (textures, buffers). Pure, so it can be unit tested and used by
 * the client viewer. Nothing leaves the app: absolute paths and scheme URIs are blocked; only inline
 * `data:` / `blob:` URIs (made by the loader itself) and relative refs under `resolveBase` pass.
 */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i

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
