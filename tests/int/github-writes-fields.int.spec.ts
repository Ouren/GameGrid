/**
 * Issue Field values in main's writes (src/desktop/githubWrites.ts, src/github/issueFields.ts) against
 * the mock GitHub: the complete set in one PUT, a DELETE only to clear, a create's second step, the
 * window's field lines, and every refusal before the window. The mock is a guess at the real API
 * (unverified until the owner's real run).
 */
import { afterEach, describe, expect, it } from 'vitest'

import { writeModel } from '@/desktop/confirmModel'
import type { IssueSnapshot, WriteRequest } from '@/github/writeOps'

import { createWriteGithub, createWriteHarness, FULL, ID, REPO_ID, type HarnessOptions, type WriteHarness } from '../helpers/githubWriteMock'
import { json } from '../helpers/fixturesGit'

const made: { cleanup(): void }[] = []
afterEach(() => made.splice(0).forEach((m) => m.cleanup()))

async function ready(opts: HarnessOptions = {}): Promise<WriteHarness> {
  const h = createWriteHarness(createWriteGithub(), { ...opts, writer: { sleep: async () => undefined, ...opts.writer } })
  made.push(h)
  await h.setup()
  return h
}

type Sets = { fieldId: number; value: string | number | null }[]
const ASSET = 11
const PRIORITY = 12
const DUE = 13
const EFFORT = 14

function update(h: WriteHarness, number: number, fields: Sets, extra: Record<string, unknown> = {}): WriteRequest {
  const i = h.gh.issue(number)
  const args = { repoId: REPO_ID, number, labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [], fields, ...extra }
  const expected: IssueSnapshot = { fields: Object.fromEntries(fields.map((f) => [String(f.fieldId), i.fields?.[String(f.fieldId)] ?? null])) }
  if (extra.title !== undefined) expected.title = i.title
  return { accountId: ID, op: 'issue.update', args, expected: { snapshot: expected } } as WriteRequest
}

const fieldCalls = (h: WriteHarness) => h.gh.seen.filter((r) => r.path.includes('/issue-field-values') && r.method !== 'GET')

describe('an update that sets Issue Fields', () => {
  it('sends the complete set in one PUT, with the field API version only on the field routes', async () => {
    const h = await ready()
    h.gh.issue(1).fields = { [ASSET]: 'rock.glb', [EFFORT]: 3 }
    const out = await h.writer.write(update(h, 1, [{ fieldId: PRIORITY, value: 'High' }], { title: 'New title' }))
    expect(out).toMatchObject({ kind: 'sent', applied: { title: 'New title', fields: { [PRIORITY]: 'High' } } })
    // The other values the issue holds go too: a PUT replaces the whole set.
    const [put, ...rest] = fieldCalls(h)
    expect(rest).toHaveLength(0)
    expect(put).toMatchObject({ method: 'PUT', path: `/repos/${FULL}/issues/1/issue-field-values`, headers: { 'x-github-api-version': '2026-03-10' } })
    const body = JSON.parse(put!.body!) as { issue_field_values: { field_id: number; value: unknown }[] }
    expect(body.issue_field_values.slice().sort((a, b) => a.field_id - b.field_id)).toEqual([
      { field_id: ASSET, value: 'rock.glb' },
      { field_id: PRIORITY, value: 'High' },
      { field_id: EFFORT, value: 3 },
    ])
    expect(h.gh.issue(1).fields).toEqual({ [ASSET]: 'rock.glb', [PRIORITY]: 'High', [EFFORT]: 3 })
    // The ordinary calls keep the usual version; the fields go last.
    expect(h.gh.writes().map((w) => [w.method, w.headers['x-github-api-version']])).toEqual([
      ['PATCH', '2022-11-28'],
      ['PUT', '2026-03-10'],
    ])
  })

  it('clears a field with a DELETE and never sends a PUT for it', async () => {
    const h = await ready()
    h.gh.issue(1).fields = { [ASSET]: 'rock.glb', [PRIORITY]: 'Low' }
    const out = await h.writer.write(update(h, 1, [{ fieldId: PRIORITY, value: null }]))
    expect(out.kind).toBe('sent')
    expect(fieldCalls(h).map((r) => [r.method, r.path.slice(`/repos/${FULL}`.length)])).toEqual([['DELETE', `/issues/1/issue-field-values/${PRIORITY}`]])
    expect(h.gh.issue(1).fields).toEqual({ [ASSET]: 'rock.glb' })
  })

  it('sets one and clears another: the PUT holds everything that stays, then the DELETE', async () => {
    const h = await ready()
    h.gh.issue(1).fields = { [ASSET]: 'rock.glb', [PRIORITY]: 'Low' }
    const out = await h.writer.write(
      update(h, 1, [
        { fieldId: DUE, value: '2026-12-31' },
        { fieldId: PRIORITY, value: null },
      ]),
    )
    expect(out.kind).toBe('sent')
    const calls = fieldCalls(h)
    expect(calls.map((r) => r.method)).toEqual(['PUT', 'DELETE'])
    const sent = (JSON.parse(calls[0]!.body!) as { issue_field_values: { field_id: number }[] }).issue_field_values.map((x) => x.field_id).sort()
    // The cleared field is not in the set: the DELETE takes it away.
    expect(sent).toEqual([ASSET, DUE].sort())
    expect(h.gh.issue(1).fields).toEqual({ [ASSET]: 'rock.glb', [DUE]: '2026-12-31' })
  })

  it('shows each field by its name: what it holds now, and the new value', async () => {
    const h = await ready()
    h.gh.issue(1).fields = { [PRIORITY]: 'Low' }
    h.ui.state.click = 'cancel'
    await h.writer.write(update(h, 1, [{ fieldId: PRIORITY, value: 'High' }, { fieldId: ASSET, value: 'rock.glb' }, { fieldId: EFFORT, value: null }]))
    const model = writeModel(h.ui.writes[0]!)
    expect(model.blocks.find((b) => b.label === 'Fields')?.text.split('\n')).toEqual(['Priority: Low → High', 'Asset: (not set) → rock.glb', 'Effort: (not set) → (clear)'])
  })

  it.each([
    ['an option the field does not have', [{ fieldId: PRIORITY, value: 'Urgent' }]],
    ['an option in another case', [{ fieldId: PRIORITY, value: 'high' }]],
    ['text for a number field', [{ fieldId: EFFORT, value: 'big' }]],
    ['a number for a text field', [{ fieldId: ASSET, value: 5 }]],
    ['a date that does not exist', [{ fieldId: DUE, value: '2026-02-30' }]],
    ['a date with a time', [{ fieldId: DUE, value: '2026-02-01T10:00:00Z' }]],
    ['a field the owner does not have', [{ fieldId: 99, value: 'x' }]],
  ])('refuses %s before the window', async (_name, fields) => {
    const h = await ready()
    expect(await h.writer.write(update(h, 1, fields))).toEqual({ kind: 'not_sent', reason: 'invalid' })
    expect(h.ui.writes).toHaveLength(0)
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('sends nothing for a set that changes nothing, and says so', async () => {
    const h = await ready()
    h.gh.issue(1).fields = { [PRIORITY]: 'Low' }
    expect(await h.writer.write(update(h, 1, [{ fieldId: PRIORITY, value: 'Low' }]))).toEqual({ kind: 'not_sent', reason: 'nothing' })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('refuses a text value the content check refuses', async () => {
    const h = await ready({ allowText: false })
    expect(await h.writer.write(update(h, 1, [{ fieldId: ASSET, value: 'rock.glb' }]))).toEqual({ kind: 'not_sent', reason: 'invalid' })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('is a conflict when a field changed on GitHub since the person read it', async () => {
    const h = await ready()
    h.gh.issue(1).fields = { [PRIORITY]: 'Low' }
    const req = update(h, 1, [{ fieldId: PRIORITY, value: 'High' }])
    h.gh.issue(1).fields = { [PRIORITY]: 'High' }
    expect(await h.writer.write(req)).toMatchObject({ kind: 'conflict', current: { fields: { [PRIORITY]: 'High' } } })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('does not send when the definitions cannot be read', async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.path === '/user/issue-fields' ? json({ message: 'Not Found' }, { status: 404 }) : undefined))
    expect(await h.writer.write(update(h, 1, [{ fieldId: PRIORITY, value: 'High' }]))).toEqual({ kind: 'not_sent', reason: 'invalid' })
    expect(h.gh.writes()).toHaveLength(0)
  })

  it('is unknown, with main’s read, when the field call fails after the others landed', async () => {
    const h = await ready()
    h.gh.intercepts.push((r) => (r.method === 'PUT' ? json({ message: 'boom' }, { status: 500 }) : undefined))
    const out = await h.writer.write(update(h, 1, [{ fieldId: PRIORITY, value: 'High' }], { title: 'New title' }))
    expect(out).toMatchObject({ kind: 'unknown', current: { title: 'New title', fields: { [PRIORITY]: null } } })
    expect(h.gh.issue(1).title).toBe('New title')
  })
})

describe('a create that sets Issue Fields', () => {
  const create = (h: WriteHarness, fields: Sets) => h.req('issue.create', { title: 'T', body: 'B', labels: [], assignees: [], fields })

  it('carries the field values in the create itself, and reads them back', async () => {
    const h = await ready()
    const out = await h.writer.write(create(h, [{ fieldId: PRIORITY, value: 'High' }, { fieldId: ASSET, value: 'rock.glb' }]))
    expect(out).toMatchObject({ kind: 'sent', applied: { number: 10, title: 'T', fields: { [PRIORITY]: 'High', [ASSET]: 'rock.glb' } } })
    expect(out.kind === 'sent' && out.applied.fieldsUnsent).toBeFalsy()
    expect(h.gh.writes().map((w) => [w.method, w.path.slice(`/repos/${FULL}`.length), w.headers['x-github-api-version']])).toEqual([['POST', '/issues', '2026-03-10']])
    expect(JSON.parse(h.gh.writes()[0]!.body!).issue_field_values).toEqual([
      { field_id: ASSET, value: 'rock.glb' },
      { field_id: PRIORITY, value: 'High' },
    ])
    expect(h.gh.issue(10).fields).toEqual({ [PRIORITY]: 'High', [ASSET]: 'rock.glb' })
  })

  it('shows the new issue’s fields as name: value', async () => {
    const h = await ready()
    h.ui.state.click = 'cancel'
    await h.writer.write(create(h, [{ fieldId: PRIORITY, value: 'High' }]))
    expect(writeModel(h.ui.writes[0]!).blocks.find((b) => b.label === 'Fields')?.text).toBe('Priority: High')
  })

  it('is sent with the fields unsent when GitHub silently drops them: the issue exists', async () => {
    const h = await ready()
    h.gh.repo.fieldsEnabled = false
    const out = await h.writer.write(create(h, [{ fieldId: PRIORITY, value: 'High' }]))
    expect(out).toMatchObject({ kind: 'sent', applied: { number: 10, title: 'T', fieldsUnsent: true } })
    expect(h.gh.issue(10)).toBeDefined()
    expect(h.gh.issue(10).fields ?? {}).toEqual({})
  })

  it('refuses a bad value before anything is created', async () => {
    const h = await ready()
    expect(await h.writer.write(create(h, [{ fieldId: PRIORITY, value: 'Urgent' }]))).toEqual({ kind: 'not_sent', reason: 'invalid' })
    expect(h.gh.writes()).toHaveLength(0)
  })
})

describe('values main cannot read, text as the server holds it, and a clear that did not land', () => {
  it.each([
    ['a multi-select', { issue_field_id: 99, data_type: 'multi_select', value: null, multi_select_options: [{ name: 'a' }] }],
    ['another owner’s field', { issue_field_id: 55, data_type: 'text', value: 'theirs' }],
    ['a value of a kind main does not know', { issue_field_id: 98, data_type: 'text', value: ['x', 'y'] }],
  ])('refuses a set that would clear %s, and sends nothing', async (_name, item) => {
    const h = await ready()
    h.gh.issue(1).rawFieldItems = [item]
    expect(await h.writer.write(update(h, 1, [{ fieldId: PRIORITY, value: 'High' }]))).toEqual({ kind: 'not_sent', reason: 'invalid' })
    expect(h.ui.writes).toHaveLength(0)
    expect(h.gh.writes()).toHaveLength(0)
    expect(h.gh.issue(1).rawFieldItems).toHaveLength(1)
  })

  it('still clears one field by its own DELETE when the issue holds a value main cannot read', async () => {
    const h = await ready()
    h.gh.issue(1).fields = { [PRIORITY]: 'Low' }
    h.gh.issue(1).rawFieldItems = [{ issue_field_id: 99, data_type: 'multi_select', value: null, multi_select_options: [{ name: 'a' }] }]
    expect((await h.writer.write(update(h, 1, [{ fieldId: PRIORITY, value: null }]))).kind).toBe('sent')
    expect(fieldCalls(h).map((r) => r.method)).toEqual(['DELETE'])
    expect(h.gh.issue(1).rawFieldItems).toHaveLength(1)
  })

  it('compares a text field as the server holds it, cleaned to one line', async () => {
    const h = await ready()
    h.gh.issue(1).fields = { [ASSET]: ' rock\tglb\u0007 ' }
    const base = update(h, 1, [{ fieldId: ASSET, value: 'new' }])
    expect((await h.writer.write({ ...base, expected: { snapshot: { fields: { [ASSET]: 'rock glb' } } } } as WriteRequest)).kind).toBe('sent')
    // A real difference is still a conflict.
    h.gh.issue(1).fields = { [ASSET]: ' rock\tglb\u0007 ' }
    expect(await h.writer.write({ ...base, expected: { snapshot: { fields: { [ASSET]: 'other' } } } } as WriteRequest)).toMatchObject({ kind: 'conflict', current: { fields: { [ASSET]: 'rock glb' } } })
  })

  it('a 404 on a clear is believed only if the field then holds no value', async () => {
    const h = await ready()
    h.gh.issue(1).fields = { [PRIORITY]: 'Low' }
    h.gh.intercepts.push((r) => (r.method === 'DELETE' ? json({ message: 'Not Found' }, { status: 404 }) : undefined))
    expect(await h.writer.write(update(h, 1, [{ fieldId: PRIORITY, value: null }]))).toMatchObject({ kind: 'unknown', current: { fields: { [PRIORITY]: 'Low' } } })
  })

  it('and is done when someone else had already cleared it', async () => {
    const h = await ready()
    h.gh.issue(1).fields = { [PRIORITY]: 'Low' }
    h.gh.intercepts.push((r) => {
      if (r.method !== 'DELETE') return undefined
      delete h.gh.issue(1).fields![String(PRIORITY)]
      return json({ message: 'Not Found' }, { status: 404 })
    })
    expect((await h.writer.write(update(h, 1, [{ fieldId: PRIORITY, value: null }]))).kind).toBe('sent')
  })
})

describe('the read broker’s Issue Field routes', () => {
  it('reads definitions and values, GET only, with the field API version', async () => {
    const h = await ready()
    h.gh.issue(1).fields = { [PRIORITY]: 'Low' }
    const defs = await h.broker.request({ accountId: ID, method: 'GET', path: '/user/issue-fields' })
    expect(defs.status).toBe(200)
    const vals = await h.broker.request({ accountId: ID, method: 'GET', path: `/repos/${FULL}/issues/1/issue-field-values` })
    expect(vals.status).toBe(200)
    const seen = h.gh.seen.filter((r) => r.path.includes('issue-field'))
    expect(seen.map((r) => r.headers['x-github-api-version'])).toEqual(['2026-03-10', '2026-03-10'])
    await expect(h.broker.request({ accountId: ID, method: 'PUT', path: `/repos/${FULL}/issues/1/issue-field-values` } as never)).rejects.toMatchObject({ kind: 'refused' })
  })
})
