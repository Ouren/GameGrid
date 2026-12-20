// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { TextDocumentViewer } from '@/components/preview/TextDocumentViewer'
import { PrefsProvider } from '@/prefs/PrefsProvider'
import { DEFAULT_PREFS } from '@/prefs/schema'
import {
  TEXT_PREVIEW_SLICE_BYTES,
  looksBinary,
  textLanguageForExt,
  tokenizeText,
  tryFormatJson,
} from '@/preview/textDocument'
import type { PreviewSource } from '@/preview/types'

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({
    matches: false,
    media,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

describe('textDocument registry & tokenizer', () => {
  it('maps common data, config, markup, and document extensions without code extensions', () => {
    expect(textLanguageForExt('.JSON')).toBe('json')
    expect(textLanguageForExt('jsonc')).toBe('json')
    expect(textLanguageForExt('xml')).toBe('xml')
    expect(textLanguageForExt('yml')).toBe('yaml')
    expect(textLanguageForExt('yaml')).toBe('yaml')
    expect(textLanguageForExt('toml')).toBe('toml')
    expect(textLanguageForExt('ini')).toBe('ini')
    expect(textLanguageForExt('cfg')).toBe('ini')
    expect(textLanguageForExt('csv')).toBe('csv')
    expect(textLanguageForExt('tsv')).toBe('csv')
    expect(textLanguageForExt('md')).toBe('markdown')
    expect(textLanguageForExt('log')).toBe('plain')
    expect(textLanguageForExt('html')).toBeNull()
    expect(textLanguageForExt('svg')).toBeNull()
    expect(textLanguageForExt('tsx')).toBeNull()
  })

  it('tokenizes JSON / JSONC keys, strings, numbers, booleans, null, and comments', () => {
    const res = tokenizeText(
      '{\n  // header\n  /* block\n     note */\n  "name": "Hero",\n  "hp": 100,\n  "boss": true,\n  "drop": null\n}',
      'json',
    )
    expect(res.totalLines).toBe(9)
    expect(res.lines[1].tokens.some((t) => t.kind === 'comment' && t.text.includes('header'))).toBe(true)
    expect(res.lines[2].tokens.some((t) => t.kind === 'comment' && t.text.includes('/* block'))).toBe(true)
    expect(res.lines[3].tokens[0]).toMatchObject({ kind: 'comment' })
    expect(res.lines[4].tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'key', text: '"name"' }),
        expect.objectContaining({ kind: 'string', text: '"Hero"' }),
      ]),
    )
    expect(res.lines[5].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'number', text: '100' })]))
    expect(res.lines[6].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'boolean', text: 'true' })]))
    expect(res.lines[7].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'null', text: 'null' })]))
  })

  it('tokenizes XML tags, attributes, multi-line comments, and CDATA', () => {
    const res = tokenizeText('<!-- a\nb -->\n<root id="1">\n  <![CDATA[x<y]]>\n</root>', 'xml')
    expect(res.lines[0].tokens[0].kind).toBe('comment')
    expect(res.lines[1].tokens[0].kind).toBe('comment')
    expect(res.lines[2].tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'tag', text: 'root' }),
        expect.objectContaining({ kind: 'attr', text: 'id' }),
        expect.objectContaining({ kind: 'string', text: '"1"' }),
      ]),
    )
    expect(res.lines[3].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'string', text: 'x<y' })]))
  })

  it('tokenizes YAML, TOML, INI, CSV/TSV, Markdown, and plain text', () => {
    const yml = tokenizeText('---\n# note\nname: "Arena"\nflags: [true, 42]\n- item: null\nfoo\n...', 'yaml')
    expect(yml.lines[0].tokens[0].kind).toBe('section')
    expect(yml.lines[1].tokens[0].kind).toBe('comment')
    expect(yml.lines[2].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'key', text: 'name' }), expect.objectContaining({ kind: 'string', text: '"Arena"' })]))
    expect(yml.lines[5].tokens[0]).toEqual({ kind: 'plain', text: 'foo' })
    expect(yml.lines[6].tokens[0]).toEqual({ kind: 'section', text: '...' })

    const toml = tokenizeText('[build]\ntarget = "win64"\ncount = 3', 'toml')
    expect(toml.lines[0].tokens[0]).toEqual({ kind: 'section', text: '[build]' })
    expect(toml.lines[1].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'key', text: 'target' }), expect.objectContaining({ kind: 'string', text: '"win64"' })]))

    const ini = tokenizeText('; config\n[Audio]\nVolume=0.8', 'ini')
    expect(ini.lines[0].tokens[0].kind).toBe('comment')
    expect(ini.lines[1].tokens[0]).toEqual({ kind: 'section', text: '[Audio]' })
    expect(ini.lines[2].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'key', text: 'Volume' }), expect.objectContaining({ kind: 'number', text: '0.8' })]))

    const csv = tokenizeText('id,name\n1,"Potion, Red"', 'csv')
    expect(csv.lines[0].tokens.filter((t) => t.kind === 'heading')).toHaveLength(2)
    expect(csv.lines[1].tokens.some((t) => t.text === '"Potion, Red"')).toBe(true)

    const md = tokenizeText('# Title\nUse `config.yml`\n```\nraw\n```', 'markdown')
    expect(md.lines[0].tokens[0].kind).toBe('heading')
    expect(md.lines[1].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'string', text: '`config.yml`' })]))
    expect(md.lines[3].tokens[0].kind).toBe('string')
  })

  it('detects binary content and formats valid JSON cleanly', () => {
    expect(looksBinary(new TextEncoder().encode('hello\nworld'))).toBe(false)
    expect(looksBinary(new Uint8Array([0x7b, 0x00, 0x7d]))).toBe(true)
    expect(tryFormatJson('{"a":1,"b":[2,3]}', 2)).toBe('{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}')
    expect(tryFormatJson('{bad json', 2)).toBeNull()
  })

  it('handles whitespace-heavy YAML/TOML/INI lines in linear time without backtracking', () => {
    const line = `a${' '.repeat(100_000)}b`
    const start = performance.now()
    expect(tokenizeText(`${line}: 1`, 'yaml').lines[0].tokens.length).toBeGreaterThan(0)
    expect(tokenizeText(`${line}= 1`, 'toml').lines[0].tokens.length).toBeGreaterThan(0)
    expect(tokenizeText(`${line}= 1`, 'ini').lines[0].tokens.length).toBeGreaterThan(0)
    expect(performance.now() - start).toBeLessThan(500)
  })

  it('handles XML Windows backslash paths, TSV headers with commas, and JSON5 single-quote escapes', () => {
    const xml = tokenizeText('<OutDir path="C:\\build\\" name="x"/>\n<next />', 'xml')
    expect(xml.lines[0].tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'string', text: '"C:\\build\\"' }),
        expect.objectContaining({ kind: 'attr', text: 'name' }),
        expect.objectContaining({ kind: 'string', text: '"x"' }),
      ]),
    )
    expect(xml.lines[1].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'tag', text: 'next' })]))

    const tsv = tokenizeText('id\t"Title, Sub"\tval\n1\tAlpha\t2', 'csv', undefined, { ext: 'tsv' })
    expect(tsv.lines[0].tokens.filter((t) => t.kind === 'heading')).toHaveLength(3)

    const json5 = tokenizeText("{ msg: 'it\\'s ok', n: 1 }", 'json')
    expect(json5.lines[0].tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'string', text: "'it\\'s ok'" }),
        expect.objectContaining({ kind: 'number', text: '1' }),
      ]),
    )
  })
})

describe('TextDocumentViewer component', () => {
  let host: HTMLDivElement | null = null
  let root: Root | null = null

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount())
      root = null
    }
    host?.remove()
    host = null
    vi.unstubAllGlobals()
  })

  const mountViewer = async (
    textPreviewPrefs = DEFAULT_PREFS.textPreview,
    source: Extract<PreviewSource, { kind: 'text' }> = {
      kind: 'text',
      url: '/files/7/raw',
      fileName: 'settings.json',
      ext: 'json',
      language: 'json',
      size: 17,
    },
  ) => {
    const onRendered = vi.fn()
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => {
      root!.render(
        createElement(
          PrefsProvider,
          { initialPrefs: { ...DEFAULT_PREFS, textPreview: textPreviewPrefs }, profileId: '1' } as ComponentProps<typeof PrefsProvider>,
          createElement(TextDocumentViewer, { source, onRendered }),
        ),
      )
      await new Promise((r) => setTimeout(r, 20))
    })
    return { onRendered }
  }

  it('fetches with bounded Range header, renders tokens, respects prefs, and handles toolbar toggles', async () => {
    const fetchSpy = vi.fn(async () => new Response('{"name":"Hero","hp":10}', { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)

    const { onRendered } = await mountViewer({
      syntaxHighlighting: true,
      theme: 'monokai',
      fontSize: 16,
      lineNumbers: true,
      wordWrap: true,
      tabSize: 4,
    })

    expect(fetchSpy).toHaveBeenCalledWith(
      '/files/7/raw',
      expect.objectContaining({
        headers: { Range: `bytes=0-${TEXT_PREVIEW_SLICE_BYTES - 1}` },
      }),
    )
    expect(onRendered).toHaveBeenCalledTimes(1)

    const viewer = host!.querySelector<HTMLElement>('[data-testid="text-document-viewer"]')!
    expect(viewer.getAttribute('data-language')).toBe('json')
    expect(viewer.getAttribute('data-syntax-theme')).toBe('monokai')
    expect(viewer.getAttribute('data-syntax-enabled')).toBe('true')
    expect(viewer.getAttribute('data-wrap')).toBe('true')
    expect(viewer.style.getPropertyValue('--gg-textdoc-size')).toBe('16px')
    expect(viewer.querySelectorAll('.gg-tok-key').length).toBeGreaterThanOrEqual(2)

    // Toggle Highlight off
    const hlBtn = host!.querySelector<HTMLButtonElement>('[data-testid="text-toggle-highlight"]')!
    await act(async () => hlBtn.click())
    expect(viewer.getAttribute('data-syntax-enabled')).toBe('false')
    expect(viewer.querySelectorAll('.gg-tok-key').length).toBe(0)

    // Toggle Format JSON on -> expands to multi-line with 4-space indent
    const fmtBtn = host!.querySelector<HTMLButtonElement>('[data-testid="text-toggle-format"]')!
    await act(async () => fmtBtn.click())
    expect(viewer.querySelectorAll('.gg-textdoc-line').length).toBe(4)
  })

  it('shows a truncation notice when Content-Range reports a larger file', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response('<root />', {
          status: 206,
          headers: { 'content-range': 'bytes 0-7/1048576' },
        }),
      ),
    )

    await mountViewer(DEFAULT_PREFS.textPreview, {
      kind: 'text',
      url: '/files/8/raw',
      fileName: 'big.xml',
      ext: 'xml',
      language: 'xml',
      size: 1048576,
    })

    const trunc = host!.querySelector<HTMLElement>('[data-testid="text-document-truncated"]')
    expect(trunc?.textContent).toContain('Showing the first')
    expect(trunc?.textContent).toContain('1.0 MiB')
  })

  it('shows a binary-data notice instead of garbled text when NUL bytes appear', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([0x50, 0x4b, 0x00, 0x03]), { status: 200 })))

    const { onRendered } = await mountViewer()
    expect(onRendered).toHaveBeenCalledTimes(1)
    expect(host!.querySelector('[data-testid="text-document-binary"]')?.textContent).toContain('binary data')
  })

  it('handles 0-byte files cleanly without HTTP 416 failure', async () => {
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.headers && 'Range' in (init.headers as Record<string, string>)) {
        return new Response('', { status: 416 })
      }
      return new Response('', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    const { onRendered } = await mountViewer(DEFAULT_PREFS.textPreview, {
      kind: 'text',
      url: '/files/9/raw',
      fileName: 'empty.txt',
      ext: 'txt',
      language: 'plain',
      size: 0,
    })
    expect(onRendered).toHaveBeenCalledTimes(1)
    expect(host!.querySelector('[data-testid="text-document-viewer"]')).not.toBeNull()
    expect(host!.querySelector('[role="alert"]')).toBeNull()
    // Omitted Range when size === 0
    expect(fetchSpy.mock.calls[0]?.[1]).not.toHaveProperty('headers')
  })

  it('avoids U+FFFD when a multi-byte UTF-8 character is split at the truncated slice boundary', async () => {
    const prefix = new Uint8Array(TEXT_PREVIEW_SLICE_BYTES - 1).fill(0x61) // 'a'
    const partialEmojiLead = new Uint8Array([0xf0, 0x9f]) // incomplete UTF-8 sequence across slice edge
    const payload = new Uint8Array(prefix.length + partialEmojiLead.length)
    payload.set(prefix, 0)
    payload.set(partialEmojiLead, prefix.length)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(payload, { status: 206, headers: { 'content-range': `bytes 0-${payload.length - 1}/${payload.length + 10}` } })),
    )

    await mountViewer(DEFAULT_PREFS.textPreview, {
      kind: 'text',
      url: '/files/10/raw',
      fileName: 'utf8.txt',
      ext: 'txt',
      language: 'plain',
      size: payload.length + 10,
    })
    const viewer = host!.querySelector<HTMLElement>('[data-testid="text-document-viewer"]')!
    expect(viewer.textContent).not.toContain('\uFFFD')
  })

  it('collapses inner token spans when syntaxHighlighting is disabled', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"a":1,"b":"two","c":true}', { status: 200 })))
    await mountViewer({ ...DEFAULT_PREFS.textPreview, syntaxHighlighting: false })
    const codeCell = host!.querySelector<HTMLElement>('.gg-textdoc-code')!
    expect(codeCell.querySelectorAll('span').length).toBe(0)
    expect(codeCell.textContent).toBe('{"a":1,"b":"two","c":true}')
  })
})
