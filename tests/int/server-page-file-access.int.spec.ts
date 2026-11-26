/**
 * Nothing under src/app (pages and route modules) may use the process-wide FileAccess
 * (src/runtime/shared.ts). In the built app a page and a download route can hold different copies of
 * the storage error classes; a shared instance created by a page threw errors the routes did not
 * recognise, and a refused code file answered 500 instead of 403. A page uses getFilePagePreview
 * (src/preview/filePage.ts) or file access of its own; byte routes go through src/runtime.
 */
import fs from 'node:fs'
import path from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const BANNED = 'sharedFileAccess'

/** True when `specifier`, written in the file at `rel`, names src/runtime/shared. */
function isShared(rel: string, specifier: string): boolean {
  const target = specifier.startsWith('@/') ? `src/${specifier.slice(2)}` : specifier.startsWith('.') ? path.posix.join(path.posix.dirname(rel), specifier) : specifier
  return target.replace(/\.(ts|js)$/, '') === 'src/runtime/shared'
}

const text = (node: ts.Node | undefined): string | null => (node && ts.isStringLiteralLike(node) ? node.text : null)
const names = (list: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>) => list.some((s) => (s.propertyName ?? s.name).text === BANNED)

/**
 * The ways `code`, as the file at `rel` (from the repository root), reaches sharedFileAccess: by
 * name, or by taking the whole module. A reach through another module that passes it on is not seen.
 */
function uses(rel: string, code: string): string[] {
  const found: string[] = []
  const walk = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isShared(rel, text(node.moduleSpecifier) ?? '')) {
      const bound = node.importClause?.namedBindings
      if (bound && (ts.isNamespaceImport(bound) || names(bound.elements))) found.push('import')
    } else if (ts.isExportDeclaration(node) && isShared(rel, text(node.moduleSpecifier) ?? '')) {
      const clause = node.exportClause
      if (!clause || ts.isNamespaceExport(clause) || names(clause.elements)) found.push('re-export')
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      if (isShared(rel, text(node.arguments[0]) ?? '')) found.push('dynamic import or require')
    }
    ts.forEachChild(node, walk)
  }
  walk(ts.createSourceFile(rel, code, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS))
  return found
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return sources(full)
    return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(e.name) ? [full] : []
  })
}

const PAGE = 'src/app/(frontend)/files/[id]/page.tsx'

describe('the check itself', () => {
  it.each([
    "import { sharedFileAccess } from '@/runtime/shared'",
    "import { sharedCache, sharedFileAccess as get } from '@/runtime/shared'",
    "import { sharedFileAccess } from '../../../../runtime/shared'",
    "import { sharedFileAccess } from '@/runtime/shared.ts'",
    "import * as shared from '@/runtime/shared'",
    "export { sharedFileAccess } from '@/runtime/shared'",
    "export * from '@/runtime/shared'",
    "export const a = async () => (await import('@/runtime/shared')).sharedFileAccess",
    "export const a = () => require('../../../../runtime/shared')",
  ])('catches %s', (code) => {
    expect(uses(PAGE, code)).toHaveLength(1)
  })

  it.each([
    "import { sharedCache } from '@/runtime/shared'",
    "import type { Payload } from 'payload'",
    "import { sharedFileAccess } from './shared'", // a file of the same name beside the page
    "// sharedFileAccess from '@/runtime/shared' must not be used here\nexport const a = 1",
  ])('leaves %s alone', (code) => {
    expect(uses(PAGE, code)).toEqual([])
  })
})

describe('src/app', () => {
  it('never reaches sharedFileAccess', () => {
    const files = sources(path.resolve('src/app'))
    expect(files.length).toBeGreaterThan(20)
    const found = files.flatMap((file) => {
      const rel = path.relative(process.cwd(), file).split(path.sep).join('/')
      return uses(rel, fs.readFileSync(file, 'utf8')).map((what) => `${rel}: ${what}`)
    })
    expect(found, 'use getFilePagePreview or file access of its own').toEqual([])
  })
})
