'use client'

import { useEffect, useRef, useState } from 'react'

import type { PreviewSource } from '@/preview/types'

import { decodeKtx2ToBlobUrl, type DecodedKtx2Level } from './ktx2Decode'
import { TextureInspector } from './TextureInspector'

type Ktx2ImageSource = Extract<PreviewSource, { kind: 'ktx2-image' }>

const FACE_LABELS = ['+X', '-X', '+Y', '-Y', '+Z', '-Z'] as const

/** Client-side KTX2 previewer feeding decoded mip levels/cubemap faces into `TextureInspector`. */
export function Ktx2Viewer({ source, onRendered }: { source: Ktx2ImageSource; onRendered: () => void }) {
  return <Ktx2Canvas key={source.url} source={source} onRendered={onRendered} />
}

function Ktx2Canvas({ source, onRendered }: { source: Ktx2ImageSource; onRendered: () => void }) {
  const bufferRef = useRef<ArrayBuffer | null>(null)
  const activeUrlRef = useRef<string | null>(null)

  const [mip, setMip] = useState(0)
  const [face, setFace] = useState(0)
  const [decoded, setDecoded] = useState<DecodedKtx2Level | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    return () => {
      if (activeUrlRef.current) {
        URL.revokeObjectURL(activeUrlRef.current)
        activeUrlRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    let active = true

    async function run() {
      let buf = bufferRef.current
      if (!buf) {
        const res = await fetch(source.url, { signal: abort.signal })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        buf = await res.arrayBuffer()
        if (!active || abort.signal.aborted) return
        bufferRef.current = buf
      }
      const next = await decodeKtx2ToBlobUrl(buf, { mip, face, signal: abort.signal })
      if (!active || abort.signal.aborted) {
        URL.revokeObjectURL(next.blobUrl)
        return
      }
      if (activeUrlRef.current) URL.revokeObjectURL(activeUrlRef.current)
      activeUrlRef.current = next.blobUrl
      setDecoded(next)
    }

    run().catch((err) => {
      if (!active || abort.signal.aborted) return
      setError(err instanceof Error && err.message ? err.message : 'This KTX2 texture could not be previewed.')
    })

    return () => {
      active = false
      abort.abort()
    }
  }, [source.url, mip, face])

  if (error) return <p role="alert">{error}</p>
  if (!decoded) return <p role="status">Decoding KTX2 texture…</p>

  const showToolbar = decoded.mipCount > 1 || decoded.faceCount > 1

  return (
    <div data-testid="ktx2-viewer">
      {showToolbar && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 10,
            marginBottom: 8,
            fontSize: 12,
          }}
        >
          {decoded.mipCount > 1 && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              Mip
              <select
                aria-label="KTX2 mip level"
                value={mip}
                onChange={(e) => setMip(Number(e.target.value))}
                style={{ fontSize: 12, padding: '2px 6px' }}
              >
                {Array.from({ length: decoded.mipCount }, (_, i) => (
                  <option key={i} value={i}>
                    Level {i}
                  </option>
                ))}
              </select>
            </label>
          )}
          {decoded.faceCount === 6 && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              Face
              <select
                aria-label="KTX2 cubemap face"
                value={face}
                onChange={(e) => setFace(Number(e.target.value))}
                style={{ fontSize: 12, padding: '2px 6px' }}
              >
                {FACE_LABELS.map((label, i) => (
                  <option key={label} value={i}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <span style={{ opacity: 0.7 }}>
            {decoded.width}x{decoded.height} · {decoded.colorSpace}
            {decoded.pixelFormat ? ` · ${decoded.pixelFormat}` : ''}
          </span>
        </div>
      )}
      <TextureInspector url={decoded.blobUrl} onRendered={onRendered} />
    </div>
  )
}
