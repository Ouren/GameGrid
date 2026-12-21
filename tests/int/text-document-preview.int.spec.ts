// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { TextDocumentViewer } from '@/components/preview/TextDocumentViewer'
import { PrefsProvider } from '@/prefs/PrefsProvider'
import { DEFAULT_PREFS } from '@/prefs/schema'
import { scriptPreviewLanguageForExt } from '@/lib/codeFiles'
import {
  TEXT_PREVIEW_SLICE_BYTES,
  findTextMatches,
  looksBinary,
  splitTokensWithMatches,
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

  it('supports expanded metadata/script languages, clean-room script tokenizers, and search matching', () => {
    expect(textLanguageForExt('uxml')).toBe('xml')
    expect(textLanguageForExt('xlf')).toBe('xml')
    expect(textLanguageForExt('tx')).toBe('xml')
    expect(textLanguageForExt('uss')).toBe('css')
    expect(textLanguageForExt('ink')).toBe('markdown')
    expect(textLanguageForExt('yarn')).toBe('markdown')
    expect(textLanguageForExt('fgd')).toBe('ini')
    expect(textLanguageForExt('vmt')).toBe('ini')
    expect(textLanguageForExt('arb')).toBe('json')
    expect(textLanguageForExt('sql')).toBe('sql')
    expect(textLanguageForExt('uid')).toBe('plain')
    expect(textLanguageForExt('gdextension')).toBe('ini')

    expect(scriptPreviewLanguageForExt('gd')).toBe('gdscript')
    expect(scriptPreviewLanguageForExt('.cs')).toBe('csharp')
    expect(scriptPreviewLanguageForExt('lua')).toBe('lua')
    expect(scriptPreviewLanguageForExt('gml')).toBe('gml')
    expect(scriptPreviewLanguageForExt('py')).toBe('python')
    expect(scriptPreviewLanguageForExt('hlsl')).toBe('shader')
    expect(scriptPreviewLanguageForExt('asmdef')).toBe('json')
    expect(scriptPreviewLanguageForExt('vfx')).toBe('yaml')

    const gd = tokenizeText('@export var speed: float = 120.0\n# comment\nfunc _ready() -> void:\n\tvar p: Node2D = $Player', 'gdscript')
    expect(gd.lines[0].tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'attr', text: '@export' }),
        expect.objectContaining({ kind: 'keyword', text: 'var' }),
        expect.objectContaining({ kind: 'type', text: 'float' }),
        expect.objectContaining({ kind: 'number', text: '120.0' }),
      ]),
    )
    expect(gd.lines[1].tokens[0].kind).toBe('comment')
    expect(gd.lines[3].tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'type', text: 'Node2D' }),
        expect.objectContaining({ kind: 'attr', text: '$Player' }),
      ]),
    )

    const cs = tokenizeText('[SerializeField]\npublic class Hero : MonoBehaviour { // hi\n  int hp = 10;\n}', 'csharp')
    expect(cs.lines[0].tokens[0]).toMatchObject({ kind: 'attr', text: '[SerializeField]' })
    expect(cs.lines[1].tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'keyword', text: 'class' }),
        expect.objectContaining({ kind: 'type', text: 'MonoBehaviour' }),
        expect.objectContaining({ kind: 'comment', text: '// hi' }),
      ]),
    )

    const lua = tokenizeText('--[[ multi\nline ]] local x: number = 1\nreturn nil', 'lua')
    expect(lua.lines[0].tokens[0].kind).toBe('comment')
    expect(lua.lines[1].tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'comment', text: 'line ]]' }),
        expect.objectContaining({ kind: 'keyword', text: 'local' }),
      ]),
    )
    expect(lua.lines[2].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'null', text: 'nil' })]))

    const sh = tokenizeText('#pragma vertex vert\nuniform vec4 uColor;\nvoid main() { discard; }', 'shader')
    expect(sh.lines[0].tokens[0].kind).toBe('section')
    expect(sh.lines[1].tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'keyword', text: 'uniform' }),
        expect.objectContaining({ kind: 'type', text: 'vec4' }),
      ]),
    )

    const css = tokenizeText('.btn { color: #ff8800; padding: 8px; }', 'css')
    expect(css.lines[0].tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'key', text: 'color' }),
        expect.objectContaining({ kind: 'number', text: '#ff8800' }),
      ]),
    )

    const sql = tokenizeText('SELECT id, name FROM assets WHERE active = TRUE; -- end', 'sql')
    expect(sql.lines[0].tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'keyword', text: 'SELECT' }),
        expect.objectContaining({ kind: 'boolean', text: 'TRUE' }),
        expect.objectContaining({ kind: 'comment', text: '-- end' }),
      ]),
    )

    const found = findTextMatches(gd.lines, 'player', { caseSensitive: false })
    expect(found.totalMatches).toBe(1)
    expect(findTextMatches(gd.lines, 'player', { caseSensitive: true }).totalMatches).toBe(0)
    const segs = splitTokensWithMatches(gd.lines[3].tokens, found.byLine.get(3)!, 0)
    expect(segs.some((s) => s.matchIndex === 0 && s.active && s.text === 'Player' && s.kind === 'attr')).toBe(true)

    const capped = findTextMatches(tokenizeText('a a a a a', 'plain').lines, 'a', { maxMatches: 3 })
    expect(capped.truncated).toBe(true)
    expect(capped.totalMatches).toBe(3)
  })

  it('supports in-viewer search, case toggle, language/theme selection, and line-numbers toggle', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('func Alpha():\n  var alpha = 1\n  return ALPHA', { status: 200 })))
    await mountViewer(DEFAULT_PREFS.textPreview, {
      kind: 'text',
      url: '/files/55/text-preview',
      fileName: 'hero.gd',
      ext: 'gd',
      language: 'gdscript',
      size: 46,
    })

    const viewer = host!.querySelector<HTMLElement>('[data-testid="text-document-viewer"]')!
    expect(viewer.getAttribute('data-language')).toBe('gdscript')
    expect(viewer.getAttribute('data-linenumbers')).toBe('true')
    expect(viewer.querySelectorAll('.gg-textdoc-gutter').length).toBe(3)

    // Toggle line numbers off and back on
    const linesBtn = host!.querySelector<HTMLButtonElement>('[data-testid="text-toggle-linenumbers"]')!
    await act(async () => linesBtn.click())
    expect(viewer.getAttribute('data-linenumbers')).toBe('false')
    expect(viewer.querySelectorAll('.gg-textdoc-gutter').length).toBe(0)
    await act(async () => linesBtn.click())
    expect(viewer.querySelectorAll('.gg-textdoc-gutter').length).toBe(3)

    // Switch syntax language and color theme live
    const langSelect = host!.querySelector<HTMLSelectElement>('[data-testid="text-select-language"]')!
    const themeSelect = host!.querySelector<HTMLSelectElement>('[data-testid="text-select-theme"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
      setter.call(langSelect, 'python')
      langSelect.dispatchEvent(new Event('change', { bubbles: true }))
      setter.call(themeSelect, 'solarized')
      themeSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(viewer.getAttribute('data-language')).toBe('python')
    expect(viewer.getAttribute('data-syntax-theme')).toBe('solarized')

    // Search, cycle Next/Prev, toggle Match Case, and Clear
    const searchInput = host!.querySelector<HTMLInputElement>('[data-testid="text-search-input"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(searchInput, 'alpha')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host!.querySelector('[data-testid="text-search-count"]')?.textContent).toBe('1 of 3')
    expect(viewer.querySelectorAll('mark.gg-textdoc-match').length).toBe(3)

    const nextBtn = host!.querySelector<HTMLButtonElement>('[data-testid="text-search-next"]')!
    await act(async () => nextBtn.click())
    expect(host!.querySelector('[data-testid="text-search-count"]')?.textContent).toBe('2 of 3')

    const prevBtn = host!.querySelector<HTMLButtonElement>('[data-testid="text-search-prev"]')!
    await act(async () => prevBtn.click())
    expect(host!.querySelector('[data-testid="text-search-count"]')?.textContent).toBe('1 of 3')

    const caseBtn = host!.querySelector<HTMLButtonElement>('[data-testid="text-search-case"]')!
    await act(async () => caseBtn.click())
    expect(host!.querySelector('[data-testid="text-search-count"]')?.textContent).toBe('1 of 1')

    const clearBtn = host!.querySelector<HTMLButtonElement>('[data-testid="text-search-clear"]')!
    await act(async () => clearBtn.click())
    expect(viewer.querySelectorAll('mark.gg-textdoc-match').length).toBe(0)

    // Match case toggle button has an explicit accessible name
    expect(caseBtn.getAttribute('aria-label')).toBe('Match case')
  })

  it('handles Unicode case-folding, overlapping ranges, script edge cases, long-line state sync, and stale size', async () => {
    // Unicode case-folding length mismatch (İ -> i\u0307) must keep offsets aligned in original raw string
    const uniLine = tokenizeText('\u0130 foo bar', 'plain').lines
    const uniMatch = findTextMatches(uniLine, 'foo', { caseSensitive: false })
    expect(uniMatch.matches).toEqual([{ index: 0, lineIndex: 0, start: 2, end: 5 }])

    // Overlapping contained ranges must not duplicate characters
    const segs = splitTokensWithMatches(
      [{ kind: 'plain', text: '0123456789' }],
      [
        { index: 0, lineIndex: 0, start: 0, end: 6 },
        { index: 1, lineIndex: 0, start: 2, end: 4 },
      ],
      0,
    )
    expect(segs.map((s) => s.text).join('')).toBe('0123456789')

    // Unspaced subtraction must not be merged as an ISO date in scripts
    const jsSub = tokenizeText('const x = 10-20;', 'javascript')
    expect(jsSub.lines[0].tokens.filter((t) => t.kind === 'number').map((t) => t.text)).toEqual(['10', '20'])

    // Lua equals-level long comments
    const luaLong = tokenizeText('--[=[\nlocal x = 1\n]=]\nlocal y = 2', 'lua')
    expect(luaLong.lines[1].tokens.every((t) => t.kind === 'comment')).toBe(true)
    expect(luaLong.lines[3].tokens[0]).toMatchObject({ kind: 'keyword', text: 'local' })

    // C# verbatim strings and SQL single-quote strings ignore backslash escapes
    const cs = tokenizeText('var p = @"C:\\dir\\"; var x = 1;', 'csharp')
    expect(cs.lines[0].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'keyword', text: 'var' }), expect.objectContaining({ kind: 'number', text: '1' })]))
    const sqlStr = tokenizeText("SELECT * FROM t WHERE p = 'C:\\temp\\' AND a = 1;", 'sql')
    expect(sqlStr.lines[0].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'keyword', text: 'AND' }), expect.objectContaining({ kind: 'number', text: '1' })]))

    // JS multiline template literal and regex literal containing /* and '
    const jsTmpl = tokenizeText('const s = `a\nb`;\nconst r = /a/*b/; const ok = true;\nconst z = 1;', 'javascript')
    expect(jsTmpl.lines[1].tokens[0]).toMatchObject({ kind: 'string', text: 'b`' })
    expect(jsTmpl.lines[2].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'boolean', text: 'true' })]))
    expect(jsTmpl.lines[3].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'keyword', text: 'const' })]))

    // Python/GDScript escaped triple quotes do not terminate string early
    const py = tokenizeText('s = """a \\""" b"""\nx = 1', 'python')
    expect(py.lines[1].tokens[0]).toMatchObject({ kind: 'plain', text: 'x ' })

    // Long line closing a block comment past maxLineChars still updates state for next line
    const longLine = `/* ${'a'.repeat(50)} */\nconst alive = 1`
    const synced = tokenizeText(longLine, 'javascript', 100, { maxLineChars: 20 })
    expect(synced.lines[1].tokens[0]).toMatchObject({ kind: 'keyword', text: 'const' })

    // Long line with // comment or string containing /* past maxLineChars must not poison next line
    const longLineComment = `// ${'a'.repeat(50)} /* not block\nconst afterComment = 1`
    const syncedComment = tokenizeText(longLineComment, 'javascript', 100, { maxLineChars: 20 })
    expect(syncedComment.lines[1].tokens[0]).toMatchObject({ kind: 'keyword', text: 'const' })
    const longLineStr = `const s = "${'a'.repeat(50)} /* not block"\nconst afterStr = 2`
    const syncedStr = tokenizeText(longLineStr, 'javascript', 100, { maxLineChars: 20 })
    expect(syncedStr.lines[1].tokens[0]).toMatchObject({ kind: 'keyword', text: 'const' })

    // JS template literal with ${...} interpolation containing a backtick comment and nested template literal
    const interpTmpl = tokenizeText('const s = `a ${/* ` */ 1} b`;\nconst next = 123;\nconst nested = `a ${`inner`} b`;\nconst after = 456;', 'javascript')
    expect(interpTmpl.lines[1].tokens[0]).toMatchObject({ kind: 'keyword', text: 'const' })
    expect(interpTmpl.lines[1].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'number', text: '123' })]))
    expect(interpTmpl.lines[3].tokens[0]).toMatchObject({ kind: 'keyword', text: 'const' })
    expect(interpTmpl.lines[3].tokens).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'number', text: '456' })]))

    // JS regex literal context across postfix ++/-- and newlines; /a/*b/ remains a regex literal
    const divAfterInc = tokenizeText('const x = a++ / b / c;', 'javascript')
    expect(divAfterInc.lines[0].tokens.filter((t) => t.kind === 'string')).toHaveLength(0)
    expect(divAfterInc.lines[0].tokens.some((t) => t.kind === 'punctuation' && t.text === '/')).toBe(true)
    const divAcrossLines = tokenizeText('const x = total\n  / count // comment', 'javascript')
    expect(divAcrossLines.lines[1].tokens.some((t) => t.kind === 'punctuation' && t.text === '/')).toBe(true)
    expect(divAcrossLines.lines[1].tokens.some((t) => t.kind === 'comment' && t.text === '// comment')).toBe(true)
    const regexWithStar = tokenizeText('const r = /a/*b/;', 'javascript')
    expect(regexWithStar.lines[0].tokens.some((t) => t.kind === 'string' && t.text === '/a/')).toBe(true)
    expect(regexWithStar.lines[0].tokens.some((t) => t.kind === 'comment')).toBe(false)
    const regexWithCharClass = tokenizeText('const r = /a[/*]b/g;', 'javascript')
    expect(regexWithCharClass.lines[0].tokens.some((t) => t.kind === 'string' && t.text === '/a[/*]b/g')).toBe(true)

    // Greek final sigma (Σ -> ς) alongside expanding İ (İ -> i\u0307) keeps raw offsets accurate
    const sigmaLine = tokenizeText('\u0130 \u039F\u03A3', 'plain').lines
    expect(findTextMatches(sigmaLine, '\u039F\u03A3', { caseSensitive: false }).matches).toEqual([
      { index: 0, lineIndex: 0, start: 2, end: 4 },
    ])

    // Stale source.size larger than actual 200 response without Content-Range must not show truncation banner
    vi.stubGlobal('fetch', vi.fn(async () => new Response('hello', { status: 200 })))
    await mountViewer(DEFAULT_PREFS.textPreview, {
      kind: 'text',
      url: '/files/77/text-preview',
      fileName: 'small.txt',
      ext: 'txt',
      language: 'plain',
      size: 99_999,
    })
    expect(host!.textContent).not.toContain('Showing first')
  })

  it('virtualizes large files (>150 lines) to keep rendered DOM node count bounded', async () => {
    const big = Array.from({ length: 4000 }, (_, i) => `const line_${i} = ${i};`).join('\n')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(big, { status: 200 })))
    await mountViewer(DEFAULT_PREFS.textPreview, {
      kind: 'text',
      url: '/files/99/text-preview',
      fileName: 'big.js',
      ext: 'js',
      language: 'javascript',
      size: big.length,
    })
    const viewer = host!.querySelector<HTMLElement>('[data-testid="text-document-viewer"]')!
    const renderedLines = viewer.querySelectorAll('.gg-textdoc-line').length
    expect(renderedLines).toBeGreaterThan(0)
    expect(renderedLines).toBeLessThan(80)
  })
})
