/**
 * Setup helpers for the review / filters / views / publish e2e (docs/contracts/review-filters-views-publishes.md).
 * The UI does not create projects, assets or versions in this wave, so the tests do it through REST. Writes go
 * through the page's own fetch (the server resets connections that carry no browser Origin); reads use the request context.
 */
import type { Page } from '@playwright/test'

import { STALE_SOCKET_RETRY } from './e2eCi'

export interface FileRow {
  id: number | string
  relPath: string
  name: string
  assetType: string
  class: string
  status: string
  checksum: string | null
}

/** All files of the app, from REST. */
export async function listFiles(page: Page, base: string): Promise<FileRow[]> {
  const res = await page.request.get(`${base}/api/files?limit=0&depth=0&pagination=false`, STALE_SOCKET_RETRY)
  return ((await res.json()) as { docs: FileRow[] }).docs
}

export async function fileByPath(page: Page, base: string, relPath: string): Promise<FileRow> {
  const found = (await listFiles(page, base)).find((f) => f.relPath === relPath)
  if (!found) throw new Error(`no files record for ${relPath}`)
  return found
}

/** POST JSON from inside the page and return { status, body }. */
export async function postJson(page: Page, url: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  return page.evaluate(
    async ([u, b]) => {
      const r = await fetch(u as string, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
      let parsed: Record<string, unknown> = {}
      try {
        parsed = (await r.json()) as Record<string, unknown>
      } catch {
        /* not JSON */
      }
      return { status: r.status, body: parsed }
    },
    [url, body] as const,
  )
}

/** Creates a project, an asset holding the files, and a version holding the files. */
export async function createVersion(
  page: Page,
  fileIds: (number | string)[],
  label = 'e2e',
): Promise<{ projectId: number | string; assetId: number | string; versionId: number | string }> {
  const project = await postJson(page, '/api/projects', { name: `${label}-project` })
  const projectId = (project.body.doc as { id: number | string }).id
  const asset = await postJson(page, '/api/assets', { project: projectId, name: `${label}-asset`, files: fileIds })
  const assetId = (asset.body.doc as { id: number | string }).id
  const version = await postJson(page, '/api/versions', { asset: assetId, files: fileIds })
  if (version.status !== 201) throw new Error(`creating a version failed: ${version.status} ${JSON.stringify(version.body).slice(0, 200)}`)
  return { projectId, assetId, versionId: (version.body.doc as { id: number | string }).id }
}

// ------------------------------------------------------------------ an independent filter evaluator

export interface Clause {
  field: 'name' | 'path' | 'type'
  op: 'is' | 'is-not' | 'contains' | 'not-contains'
  value: string
}

/**
 * The contract's semantics, re-implemented here for the three simple fields (name, path, type) so the browser's
 * result can be checked against a second opinion: `is` is case-insensitive equality, `contains` a case-insensitive
 * substring, the negated ops negate; `all` ANDs the clauses, `any` ORs them; an empty group matches everything.
 */
export function matches(file: FileRow, mode: 'all' | 'any', clauses: Clause[]): boolean {
  if (clauses.length === 0) return true
  const test = (c: Clause) => {
    const subject = (c.field === 'name' ? file.name : c.field === 'path' ? file.relPath : file.assetType).toLowerCase()
    const value = c.value.toLowerCase()
    const positive = c.op === 'is' || c.op === 'is-not' ? subject === value : subject.includes(value)
    return c.op === 'is-not' || c.op === 'not-contains' ? !positive : positive
  }
  return mode === 'all' ? clauses.every(test) : clauses.some(test)
}
