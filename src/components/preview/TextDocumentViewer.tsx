'use client'

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'

import { formatSize } from '@/components/app/format'
import type { TextPreviewPrefs } from '@/prefs/textPreview'
import {
  TEXT_LANGUAGE_LABELS,
  TEXT_PREVIEW_MAX_LINES,
  TEXT_PREVIEW_SLICE_BYTES,
  looksBinary,
  tokenizeText,
  tryFormatJson,
  type TextLanguage,
  type TokenizedLine,
} from '@/preview/textDocument'
import type { PreviewSource } from '@/preview/types'

import { useTextPreviewPrefs } from './useTextPreviewPrefs'
import { ViewerBar } from './ViewerBar'

type TextSource = Extract<PreviewSource, { kind: 'text' }>

function parseTotalFromContentRange(header: string | null): number | null {
  if (!header) return null
  const match = header.match(/\/\s*(\d+)\s*$/)
  if (!match) return null
  const total = Number(match[1])
  return Number.isFinite(total) && total >= 0 ? total : null
}

/** Pure tokenized code surface shared between the file previewer and the Settings live sample. */
export function TokenizedCodeSurface({
  lines,
  language,
  prefs,
  compact = false,
  testId = 'text-document-viewer',
}: {
  lines: readonly TokenizedLine[]
  language: TextLanguage
  prefs: TextPreviewPrefs
  compact?: boolean
  testId?: string
}) {
  return (
    <div
      className={`gg-viewer-surface gg-textdoc${compact ? ' gg-textdoc-compact' : ''}`}
      data-testid={testId}
      data-language={language}
      data-syntax-theme={prefs.theme}
      data-syntax-enabled={prefs.syntaxHighlighting ? 'true' : 'false'}
      data-wrap={prefs.wordWrap ? 'true' : 'false'}
      data-linenumbers={prefs.lineNumbers ? 'true' : 'false'}
      style={{ '--gg-textdoc-size': `${prefs.fontSize}px`, tabSize: prefs.tabSize } as CSSProperties}
    >
      <div className="gg-textdoc-scroll" tabIndex={0} role="region" aria-label={`${TEXT_LANGUAGE_LABELS[language]} document content`}>
        <div className="gg-textdoc-lines">
          {lines.map((line) => (
            <div key={line.lineNumber} className="gg-textdoc-line">
              {prefs.lineNumbers ? (
                <span className="gg-textdoc-gutter" aria-hidden="true">
                  {line.lineNumber}
                </span>
              ) : null}
              <span className="gg-textdoc-code">
                {line.tokens.length > 0 ? (
                  prefs.syntaxHighlighting ? (
                    line.tokens.map((tok, idx) =>
                      tok.kind !== 'plain' ? (
                        <span key={idx} className={`gg-tok gg-tok-${tok.kind}`}>
                          {tok.text}
                        </span>
                      ) : (
                        <span key={idx}>{tok.text}</span>
                      ),
                    )
                  ) : (
                    line.tokens.map((tok) => tok.text).join('')
                  )
                ) : (
                  '\u00a0'
                )}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** Convenience wrapper that tokenizes `text` and renders `TokenizedCodeSurface`. */
export function SyntaxCodeBlock({
  text,
  language,
  prefs,
  maxLines = TEXT_PREVIEW_MAX_LINES,
  compact = false,
  testId = 'text-document-viewer',
}: {
  text: string
  language: TextLanguage
  prefs: TextPreviewPrefs
  maxLines?: number
  compact?: boolean
  testId?: string
}) {
  const { lines } = useMemo(() => tokenizeText(text, language, maxLines), [text, language, maxLines])
  return <TokenizedCodeSurface lines={lines} language={language} prefs={prefs} compact={compact} testId={testId} />
}

/** Bounded UTF-8 viewer with clean-room syntax highlighting for structured data, config, markup, and plain text. */
export function TextDocumentViewer({ source, onRendered }: { source: TextSource; onRendered: () => void }) {
  return <TextDocumentBody key={source.url} source={source} onRendered={onRendered} />
}

function TextDocumentBody({ source, onRendered }: { source: TextSource; onRendered: () => void }) {
  const { prefs: savedPrefs, sizeMode } = useTextPreviewPrefs()
  const onRenderedRef = useRef(onRendered)

  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'binary' }
    | { status: 'error'; message: string }
    | { status: 'ready'; text: string; bytesLoaded: number; totalBytes: number | null; bytesTruncated: boolean }
  >({ status: 'loading' })

  const [highlightOverride, setHighlightOverride] = useState<boolean | null>(null)
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null)
  const [lineNumbersOverride, setLineNumbersOverride] = useState<boolean | null>(null)
  const [prettyJson, setPrettyJson] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    onRenderedRef.current = onRendered
  }, [onRendered])

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    const loadSlice = async () => {
      const fetchOnce = (useRange: boolean) =>
        fetch(source.url, {
          signal: controller.signal,
          ...(useRange ? { headers: { Range: `bytes=0-${TEXT_PREVIEW_SLICE_BYTES - 1}` } } : {}),
        })

      let res = await fetchOnce(source.size !== 0)
      if (res.status === 416) {
        // Empty (0-byte) files reject byte-range requests with 416; retry without Range.
        res = await fetchOnce(false)
      }
      if (!res.ok) throw new Error(`Could not load document (${res.status}).`)
      const buf = await res.arrayBuffer()
      if (!active) return
      const fullBytes = new Uint8Array(buf)
      const contentRangeTotal = parseTotalFromContentRange(res.headers.get('content-range'))
      const knownTotal = contentRangeTotal ?? (typeof source.size === 'number' ? source.size : null)
      const overSlice = fullBytes.length > TEXT_PREVIEW_SLICE_BYTES
      const bounded = overSlice ? fullBytes.subarray(0, TEXT_PREVIEW_SLICE_BYTES) : fullBytes
      const bytesTruncated = overSlice || (knownTotal !== null && knownTotal > bounded.length)

      if (looksBinary(bounded)) {
        setState({ status: 'binary' })
        onRenderedRef.current()
        return
      }

      // Use `{ stream: true }` when truncated so a multi-byte UTF-8 sequence split at the slice edge never emits U+FFFD.
      const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bounded, { stream: bytesTruncated }).replace(/^\uFEFF/, '')
      setState({
        status: 'ready',
        text: decoded,
        bytesLoaded: bounded.length,
        totalBytes: knownTotal,
        bytesTruncated,
      })
      onRenderedRef.current()
    }

    loadSlice().catch((err) => {
      if (!active || (err instanceof DOMException && err.name === 'AbortError')) return
      setState({
        status: 'error',
        message: err instanceof Error && err.message ? err.message : 'This document could not be loaded.',
      })
    })

    return () => {
      active = false
      controller.abort()
    }
  }, [source.size, source.url])

  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])

  const effectivePrefs: TextPreviewPrefs = useMemo(
    () => ({
      ...savedPrefs,
      syntaxHighlighting: highlightOverride ?? savedPrefs.syntaxHighlighting,
      wordWrap: wrapOverride ?? savedPrefs.wordWrap,
      lineNumbers: lineNumbersOverride ?? savedPrefs.lineNumbers,
    }),
    [savedPrefs, highlightOverride, wrapOverride, lineNumbersOverride],
  )

  // Format lazily only when toggled on so large minified JSON never blocks initial render.
  const canOfferFormat = state.status === 'ready' && source.language === 'json' && !state.bytesTruncated
  const formattedJson = useMemo(() => {
    if (!prettyJson || state.status !== 'ready' || source.language !== 'json' || state.bytesTruncated) return null
    return tryFormatJson(state.text, effectivePrefs.tabSize)
  }, [prettyJson, effectivePrefs.tabSize, source.language, state])

  const displayedText =
    state.status === 'ready'
      ? prettyJson && formattedJson !== null
        ? formattedJson
        : state.text
      : ''

  const tokenized = useMemo(() => {
    if (state.status !== 'ready') return null
    return tokenizeText(displayedText, source.language, TEXT_PREVIEW_MAX_LINES, { ext: source.ext })
  }, [displayedText, source.ext, source.language, state.status])

  if (state.status === 'error') {
    return <p role="alert">{state.message}</p>
  }

  if (state.status === 'loading') {
    return (
      <p role="status" data-testid="text-document-loading">
        Loading {source.fileName}&hellip;
      </p>
    )
  }

  if (state.status === 'binary') {
    return (
      <p role="status" data-testid="text-document-binary">
        This file contains binary data and cannot be displayed as text.
      </p>
    )
  }

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(displayedText)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const { lines, totalLines, linesTruncated } = tokenized!
  const lineSummary = totalLines === 1 ? '1 line' : `${totalLines.toLocaleString('en-US')} lines`

  return (
    <div data-testid="text-document-root" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <ViewerBar ariaLabel="Text document preview controls" testId="text-viewer-bar">
        <span style={{ fontSize: 12, fontWeight: 600 }}>
          {TEXT_LANGUAGE_LABELS[source.language]}
        </span>
        <span style={{ fontSize: 12, opacity: 0.85 }} data-testid="text-doc-stats">
          {lineSummary}
          {state.totalBytes !== null ? ` · ${formatSize(state.totalBytes, sizeMode)}` : ''}
        </span>
        <button
          type="button"
          className="gg-viewer-toggle"
          aria-pressed={effectivePrefs.syntaxHighlighting}
          data-testid="text-toggle-highlight"
          onClick={() => setHighlightOverride(!effectivePrefs.syntaxHighlighting)}
        >
          Highlight
        </button>
        <button
          type="button"
          className="gg-viewer-toggle"
          aria-pressed={effectivePrefs.wordWrap}
          data-testid="text-toggle-wrap"
          onClick={() => setWrapOverride(!effectivePrefs.wordWrap)}
        >
          Wrap
        </button>
        <button
          type="button"
          className="gg-viewer-toggle"
          aria-pressed={effectivePrefs.lineNumbers}
          data-testid="text-toggle-linenumbers"
          onClick={() => setLineNumbersOverride(!effectivePrefs.lineNumbers)}
        >
          Lines
        </button>
        {canOfferFormat ? (
          <button
            type="button"
            className="gg-viewer-toggle"
            aria-pressed={prettyJson && formattedJson !== null}
            data-testid="text-toggle-format"
            onClick={() => setPrettyJson((p) => !p)}
          >
            Format
          </button>
        ) : null}
        <button type="button" className="gg-viewer-toggle" data-testid="text-copy" onClick={copyText}>
          {copied ? 'Copied' : 'Copy'}
        </button>
        <a href="/settings#h-textPreview" className="gg-link" style={{ fontSize: 12, marginLeft: 'auto' }}>
          Settings
        </a>
      </ViewerBar>

      <TokenizedCodeSurface lines={lines} language={source.language} prefs={effectivePrefs} testId="text-document-viewer" />

      {state.bytesTruncated || linesTruncated ? (
        <p className="gg-textdoc-trunc" role="status" data-testid="text-document-truncated">
          {state.bytesTruncated
            ? `Showing the first ${formatSize(state.bytesLoaded, sizeMode)}${state.totalBytes !== null ? ` of ${formatSize(state.totalBytes, sizeMode)}` : ''}. Open the file to view the rest.`
            : `Showing the first ${lines.length.toLocaleString('en-US')} of ${totalLines.toLocaleString('en-US')} lines. Open the file to view the rest.`}
        </p>
      ) : null}
    </div>
  )
}
