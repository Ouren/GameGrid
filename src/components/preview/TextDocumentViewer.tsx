'use client'

import { useVirtualizer } from '@tanstack/react-virtual'
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'

import { formatSize } from '@/components/app/format'
import { SYNTAX_THEMES, SYNTAX_THEME_LABELS, type SyntaxTheme, type TextPreviewPrefs } from '@/prefs/constants'
import {
  TEXT_LANGUAGES,
  TEXT_LANGUAGE_LABELS,
  TEXT_PREVIEW_MAX_LINES,
  TEXT_PREVIEW_SLICE_BYTES,
  findTextMatches,
  looksBinary,
  splitTokensWithMatches,
  tokenizeText,
  tryFormatJson,
  type TextLanguage,
  type TextSearchMatch,
  type TokenizedLine,
} from '@/preview/textDocument'
import type { PreviewSource } from '@/preview/types'

import './textDocument.css'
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

const VIRTUALIZE_LINE_THRESHOLD = 150

const TokenizedLineRow = memo(function TokenizedLineRow({
  line,
  syntaxHighlighting,
  lineNumbers,
  lineMatches,
  activeMatchIndex,
  measureRef,
  dataIndex,
  style,
}: {
  line: TokenizedLine
  syntaxHighlighting: boolean
  lineNumbers: boolean
  lineMatches: TextSearchMatch[] | undefined
  activeMatchIndex: number
  measureRef?: (el: HTMLDivElement | null) => void
  dataIndex?: number
  style?: CSSProperties
}) {
  const hasMatches = Boolean(lineMatches && lineMatches.length > 0)
  return (
    <div ref={measureRef} data-index={dataIndex} className="gg-textdoc-line" style={style}>
      {lineNumbers ? (
        <span className="gg-textdoc-gutter" aria-hidden="true">
          {line.lineNumber}
        </span>
      ) : null}
      <span className="gg-textdoc-code">
        {line.tokens.length > 0 ? (
          hasMatches ? (
            splitTokensWithMatches(line.tokens, lineMatches!, activeMatchIndex).map((seg, idx) => {
              const tokClass = syntaxHighlighting && seg.kind !== 'plain' ? `gg-tok gg-tok-${seg.kind}` : undefined
              if (seg.matchIndex !== null) {
                return (
                  <mark
                    key={idx}
                    className={`gg-textdoc-match${seg.active ? ' gg-textdoc-match-active' : ''}${tokClass ? ` ${tokClass}` : ''}`}
                    data-match-active={seg.active ? 'true' : undefined}
                  >
                    {seg.text}
                  </mark>
                )
              }
              return tokClass ? (
                <span key={idx} className={tokClass}>
                  {seg.text}
                </span>
              ) : (
                seg.text
              )
            })
          ) : syntaxHighlighting ? (
            line.tokens.map((tok, idx) =>
              tok.kind !== 'plain' ? (
                <span key={idx} className={`gg-tok gg-tok-${tok.kind}`}>
                  {tok.text}
                </span>
              ) : (
                tok.text
              ),
            )
          ) : (
            (line.raw ?? line.tokens.map((tok) => tok.text).join(''))
          )
        ) : (
          '\u00a0'
        )}
      </span>
    </div>
  )
})

function VirtualizedCodeLines({
  lines,
  prefs,
  matchesByLine,
  activeMatchIndex,
  activeMatchLineIndex,
  scrollRef,
}: {
  lines: readonly TokenizedLine[]
  prefs: TextPreviewPrefs
  matchesByLine?: Map<number, TextSearchMatch[]>
  activeMatchIndex: number
  activeMatchLineIndex: number
  scrollRef: React.RefObject<HTMLDivElement | null>
}) {
  const estimatePx = Math.max(16, Math.round(prefs.fontSize * 1.5))
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimatePx,
    overscan: 15,
    initialRect: { width: 800, height: 600 },
  })

  useEffect(() => {
    if (activeMatchLineIndex < 0) return
    virtualizer.scrollToIndex(activeMatchLineIndex, { align: 'center' })
  }, [activeMatchLineIndex, activeMatchIndex, virtualizer])

  const items = virtualizer.getVirtualItems()
  return (
    <div className="gg-textdoc-lines" style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
      {items.map((vItem) => {
        const line = lines[vItem.index]!
        const lineMatches = matchesByLine?.get(vItem.index)
        const hasActiveMatch = Boolean(lineMatches?.some((m) => m.index === activeMatchIndex))
        return (
          <TokenizedLineRow
            key={line.lineNumber}
            line={line}
            syntaxHighlighting={prefs.syntaxHighlighting}
            lineNumbers={prefs.lineNumbers}
            lineMatches={lineMatches}
            activeMatchIndex={hasActiveMatch ? activeMatchIndex : -1}
            measureRef={prefs.wordWrap ? virtualizer.measureElement : undefined}
            dataIndex={vItem.index}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${vItem.start}px)`,
            }}
          />
        )
      })}
    </div>
  )
}

/** Pure tokenized code surface shared between the file previewer and the Settings live sample. */
export const TokenizedCodeSurface = memo(function TokenizedCodeSurface({
  lines,
  language,
  prefs,
  compact = false,
  testId = 'text-document-viewer',
  matchesByLine,
  activeMatchIndex = -1,
  activeMatchLineIndex = -1,
}: {
  lines: readonly TokenizedLine[]
  language: TextLanguage
  prefs: TextPreviewPrefs
  compact?: boolean
  testId?: string
  matchesByLine?: Map<number, TextSearchMatch[]>
  activeMatchIndex?: number
  activeMatchLineIndex?: number
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const useVirtual = lines.length > VIRTUALIZE_LINE_THRESHOLD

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
      <div
        ref={scrollRef}
        className="gg-textdoc-scroll"
        tabIndex={0}
        role="region"
        aria-label={`${TEXT_LANGUAGE_LABELS[language]} document content`}
      >
        {useVirtual ? (
          <VirtualizedCodeLines
            lines={lines}
            prefs={prefs}
            matchesByLine={matchesByLine}
            activeMatchIndex={activeMatchIndex}
            activeMatchLineIndex={activeMatchLineIndex}
            scrollRef={scrollRef}
          />
        ) : (
          <div className="gg-textdoc-lines">
            {lines.map((line, lineIdx) => {
              const lineMatches = matchesByLine?.get(lineIdx)
              const hasActiveMatch = Boolean(lineMatches?.some((m) => m.index === activeMatchIndex))
              return (
                <TokenizedLineRow
                  key={line.lineNumber}
                  line={line}
                  syntaxHighlighting={prefs.syntaxHighlighting}
                  lineNumbers={prefs.lineNumbers}
                  lineMatches={lineMatches}
                  activeMatchIndex={hasActiveMatch ? activeMatchIndex : -1}
                />
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
})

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

/** Bounded UTF-8 viewer with clean-room syntax highlighting, search, language/theme pickers, and line-number toggle. */
export function TextDocumentViewer({ source, onRendered }: { source: TextSource; onRendered: () => void }) {
  return <TextDocumentBody key={source.url} source={source} onRendered={onRendered} />
}

function TextDocumentBody({ source, onRendered }: { source: TextSource; onRendered: () => void }) {
  const { prefs: savedPrefs, sizeMode } = useTextPreviewPrefs()
  const onRenderedRef = useRef(onRendered)
  const rootRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'binary' }
    | { status: 'error'; message: string }
    | { status: 'ready'; text: string; bytesLoaded: number; totalBytes: number | null; bytesTruncated: boolean }
  >({ status: 'loading' })

  const [languageOverride, setLanguageOverride] = useState<TextLanguage | null>(null)
  const [themeOverride, setThemeOverride] = useState<SyntaxTheme | null>(null)
  const [highlightOverride, setHighlightOverride] = useState<boolean | null>(null)
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null)
  const [lineNumbersOverride, setLineNumbersOverride] = useState<boolean | null>(null)
  const [prettyJson, setPrettyJson] = useState(false)
  const [copied, setCopied] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [activeMatchIndex, setActiveMatchIndex] = useState(0)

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
      const bytesTruncated =
        overSlice ||
        (contentRangeTotal !== null
          ? contentRangeTotal > bounded.length
          : knownTotal !== null && knownTotal > bounded.length && bounded.length >= TEXT_PREVIEW_SLICE_BYTES)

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

  const effectiveLanguage: TextLanguage = languageOverride ?? source.language

  const effectivePrefs: TextPreviewPrefs = useMemo(
    () => ({
      ...savedPrefs,
      theme: themeOverride ?? savedPrefs.theme,
      syntaxHighlighting: highlightOverride ?? savedPrefs.syntaxHighlighting,
      wordWrap: wrapOverride ?? savedPrefs.wordWrap,
      lineNumbers: lineNumbersOverride ?? savedPrefs.lineNumbers,
    }),
    [savedPrefs, themeOverride, highlightOverride, wrapOverride, lineNumbersOverride],
  )

  // Format lazily only when toggled on so large minified JSON never blocks initial render.
  const canOfferFormat = state.status === 'ready' && effectiveLanguage === 'json' && !state.bytesTruncated
  const formattedJson = useMemo(() => {
    if (!prettyJson || state.status !== 'ready' || effectiveLanguage !== 'json' || state.bytesTruncated) return null
    return tryFormatJson(state.text, effectivePrefs.tabSize)
  }, [prettyJson, effectivePrefs.tabSize, effectiveLanguage, state])

  const displayedText =
    state.status === 'ready'
      ? prettyJson && formattedJson !== null
        ? formattedJson
        : state.text
      : ''

  const deferredSearchQuery = useDeferredValue(searchQuery)

  const tokenized = useMemo(() => {
    if (state.status !== 'ready') return null
    const lexLanguage: TextLanguage = effectivePrefs.syntaxHighlighting ? effectiveLanguage : 'plain'
    return tokenizeText(displayedText, lexLanguage, TEXT_PREVIEW_MAX_LINES, { ext: source.ext })
  }, [displayedText, source.ext, effectiveLanguage, effectivePrefs.syntaxHighlighting, state.status])

  const searchResult = useMemo(() => {
    if (!tokenized || !deferredSearchQuery) {
      return { matches: [] as TextSearchMatch[], totalMatches: 0, truncated: false, byLine: new Map<number, TextSearchMatch[]>() }
    }
    return findTextMatches(tokenized.lines, deferredSearchQuery, { caseSensitive })
  }, [tokenized, deferredSearchQuery, caseSensitive])

  const safeActiveMatch =
    searchResult.matches.length > 0 ? ((activeMatchIndex % searchResult.matches.length) + searchResult.matches.length) % searchResult.matches.length : -1
  const activeMatchLineIndex = safeActiveMatch >= 0 ? (searchResult.matches[safeActiveMatch]?.lineIndex ?? -1) : -1

  useEffect(() => {
    if (safeActiveMatch < 0 || tokenized === null || tokenized.lines.length > VIRTUALIZE_LINE_THRESHOLD) return
    const activeEl = rootRef.current?.querySelector<HTMLElement>('[data-match-active="true"]')
    activeEl?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [safeActiveMatch, deferredSearchQuery, caseSensitive, tokenized])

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

  const stepMatch = (delta: number) => {
    const count = searchResult.matches.length
    if (count === 0) return
    setActiveMatchIndex((prev) => (((prev % count) + count) % count + delta + count) % count)
  }

  const onRootKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    }
  }

  const onSearchKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      stepMatch(e.shiftKey ? -1 : 1)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setSearchQuery('')
      setActiveMatchIndex(0)
    }
  }

  const { lines, totalLines, linesTruncated } = tokenized!
  const lineSummary = totalLines === 1 ? '1 line' : `${totalLines.toLocaleString('en-US')} lines`
  const matchLabel = !searchQuery
    ? ''
    : searchResult.totalMatches === 0
      ? 'No matches'
      : `${safeActiveMatch + 1} of ${searchResult.totalMatches.toLocaleString('en-US')}${searchResult.truncated ? '+' : ''}`

  return (
    <div
      ref={rootRef}
      data-testid="text-document-root"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
      onKeyDown={onRootKeyDown}
    >
      <ViewerBar ariaLabel="Text document preview controls" testId="text-viewer-bar">
        <span style={{ fontSize: 12, fontWeight: 600 }}>
          {TEXT_LANGUAGE_LABELS[effectiveLanguage]}
        </span>
        <span style={{ fontSize: 12, opacity: 0.85 }} data-testid="text-doc-stats">
          {lineSummary}
          {state.totalBytes !== null ? ` · ${formatSize(state.totalBytes, sizeMode)}` : ''}
        </span>
        <select
          className="gg-textdoc-select"
          aria-label="Syntax highlighting language"
          data-testid="text-select-language"
          value={languageOverride ?? 'auto'}
          onChange={(e) => {
            const val = e.target.value
            setLanguageOverride(val === 'auto' ? null : (val as TextLanguage))
          }}
        >
          <option value="auto">Auto ({TEXT_LANGUAGE_LABELS[source.language]})</option>
          {TEXT_LANGUAGES.map((lang) => (
            <option key={lang} value={lang}>
              {TEXT_LANGUAGE_LABELS[lang]}
            </option>
          ))}
        </select>
        <select
          className="gg-textdoc-select"
          aria-label="Syntax color theme"
          data-testid="text-select-theme"
          value={effectivePrefs.theme}
          onChange={(e) => setThemeOverride(e.target.value as SyntaxTheme)}
        >
          {SYNTAX_THEMES.map((t) => (
            <option key={t} value={t}>
              {SYNTAX_THEME_LABELS[t]}
            </option>
          ))}
        </select>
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

      <div className="gg-textdoc-search" role="search" aria-label="Search in document">
        <input
          ref={searchInputRef}
          type="search"
          className="gg-textdoc-search-input"
          data-testid="text-search-input"
          aria-label="Search in document"
          placeholder="Search in file… (Ctrl+F)"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value)
            setActiveMatchIndex(0)
          }}
          onKeyDown={onSearchKeyDown}
        />
        <button
          type="button"
          className="gg-viewer-toggle"
          data-testid="text-search-case"
          aria-pressed={caseSensitive}
          aria-label="Match case"
          title="Match case"
          onClick={() => {
            setCaseSensitive((c) => !c)
            setActiveMatchIndex(0)
          }}
        >
          Aa
        </button>
        {searchQuery ? (
          <span className="gg-textdoc-search-count" data-testid="text-search-count" aria-live="polite">
            {matchLabel}
          </span>
        ) : null}
        <button
          type="button"
          className="gg-viewer-toggle"
          data-testid="text-search-prev"
          disabled={searchResult.matches.length === 0}
          onClick={() => stepMatch(-1)}
        >
          Prev
        </button>
        <button
          type="button"
          className="gg-viewer-toggle"
          data-testid="text-search-next"
          disabled={searchResult.matches.length === 0}
          onClick={() => stepMatch(1)}
        >
          Next
        </button>
        {searchQuery ? (
          <button
            type="button"
            className="gg-viewer-toggle"
            data-testid="text-search-clear"
            onClick={() => {
              setSearchQuery('')
              setActiveMatchIndex(0)
            }}
          >
            Clear
          </button>
        ) : null}
      </div>

      <TokenizedCodeSurface
        lines={lines}
        language={effectiveLanguage}
        prefs={effectivePrefs}
        testId="text-document-viewer"
        matchesByLine={searchResult.byLine}
        activeMatchIndex={safeActiveMatch}
        activeMatchLineIndex={activeMatchLineIndex}
      />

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
