import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, mkAsset, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-cfstale-')
let payload: Payload
let model: typeof import('@/model')

beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
})
afterAll(async () => {
  await payload?.destroy?.()
})

let n = 0
const key = (base: string) => `${base}_${++n}`
const def = (entity: string, k: string, extra: Record<string, unknown> = {}) =>
  payload.create({ collection: 'field-definitions', data: { entity, key: k, label: k.toUpperCase(), type: 'text', ...extra } as never })
const newAsset = async (customFields: Record<string, unknown>) => {
  const asset = await mkAsset(payload, `stale-${++n}`)
  return payload.update({ collection: 'assets', id: asset.id, data: { customFields } })
}
const stored = async (id: number | string) => (await payload.findByID({ collection: 'assets', id, depth: 0 })).customFields
const update = (id: number | string, customFields: unknown) => payload.update({ collection: 'assets', id, data: { customFields } as never })
async function failure(fn: () => Promise<unknown>) {
  try {
    await fn()
  } catch (e) {
    return e as InstanceType<typeof model.CustomFieldsError>
  }
  return null
}

describe('a custom field whose definition was deleted', () => {
  it('does not lock the record: another custom field still saves, and the stale value is kept exactly', async () => {
    const [a, b] = [key('a'), key('b')]
    const defA = await def('assets', a)
    await def('assets', b)
    const asset = await newAsset({ [a]: 'keep me', [b]: 'one' })
    await payload.delete({ collection: 'field-definitions', id: defA.id }) // the definition is gone, the value is still stored
    expect(await stored(asset.id)).toEqual({ [a]: 'keep me', [b]: 'one' })

    const saved = await update(asset.id, { [b]: 'two' })
    expect(saved.customFields).toEqual({ [a]: 'keep me', [b]: 'two' }) // saved, and "a" untouched
    expect(await stored(asset.id)).toEqual({ [a]: 'keep me', [b]: 'two' })
    // clearing a defined field with null works too, and still leaves the stale one alone
    await update(asset.id, { [b]: null })
    expect(await stored(asset.id)).toEqual({ [a]: 'keep me', [b]: null })
  })

  it('the stale value comes back when the definition is added again', async () => {
    const [a, b] = [key('a'), key('b')]
    const defA = await def('assets', a)
    await def('assets', b)
    const asset = await newAsset({ [a]: 'remember', [b]: 'x' })
    await payload.delete({ collection: 'field-definitions', id: defA.id })
    await update(asset.id, { [b]: 'y' })
    expect(((await stored(asset.id)) as Record<string, unknown>)[a]).toBe('remember')
    await def('assets', a) // defined again
    const defs = await model.loadDefinitions(payload, 'assets')
    expect(defs.map((d) => d.key)).toContain(a)
    expect(((await stored(asset.id)) as Record<string, unknown>)[a]).toBe('remember') // visible again, as it was
    // and it is a normal field again: validated, editable
    await update(asset.id, { [a]: 'edited' })
    expect(await stored(asset.id)).toMatchObject({ [a]: 'edited', [b]: 'y' })
    const e = await failure(() => update(asset.id, { [a]: 5 }))
    expect(e).toBeInstanceOf(model.CustomFieldsError)
    expect(e!.issues[0]).toEqual({ path: a, message: 'Must be text.' })
  })

  it('sending the stale key explicitly is rejected, and nothing is saved', async () => {
    const [a, b] = [key('a'), key('b')]
    const defA = await def('assets', a)
    await def('assets', b)
    const asset = await newAsset({ [a]: 'old', [b]: 'x' })
    await payload.delete({ collection: 'field-definitions', id: defA.id })
    for (const value of ['new', null, 'old']) {
      const e = await failure(() => update(asset.id, { [a]: value, [b]: 'changed' }))
      expect(e, String(value)).toBeInstanceOf(model.CustomFieldsError)
      expect(e!.issues).toEqual([{ path: a, message: 'This field is not defined for this kind of item.' }])
    }
    expect(await stored(asset.id)).toEqual({ [a]: 'old', [b]: 'x' })
  })

  it('keys that never had a definition are still refused when sent (typos are not silently kept)', async () => {
    const b = key('b')
    await def('assets', b)
    const asset = await newAsset({ [b]: 'x' })
    const e = await failure(() => update(asset.id, { [b]: 'y', typo_key: 1 }))
    expect(e).toBeInstanceOf(model.CustomFieldsError)
    expect(e!.issues[0].path).toBe('typo_key')
    expect(await stored(asset.id)).toEqual({ [b]: 'x' })
    const created = await failure(async () => {
      const a2 = await mkAsset(payload, `typo-${++n}`)
      await update(a2.id, { never_defined: 1 })
    })
    expect(created!.issues[0].path).toBe('never_defined')
  })

  it('a stale value is not validated, even if it could never pass now', async () => {
    const [num, other] = [key('num'), key('other')]
    const defNum = await def('assets', num, { type: 'number' })
    await def('assets', other)
    const asset = await newAsset({ [num]: 12345, [other]: 'x' })
    await payload.delete({ collection: 'field-definitions', id: defNum.id })
    const required = await def('assets', key('unrelated'), { required: true }) // a required field that this record does not have yet
    const e = await failure(() => update(asset.id, { [other]: 'y' }))
    await payload.delete({ collection: 'field-definitions', id: required.id }) // so it does not affect the other tests
    // the new required field is enforced (the existing rule), but the stale number is not the problem
    expect(e!.issues.map((i) => i.path)).not.toContain(num)
  })

  it('records that never had the key are unaffected, and updates without customFields never look at them', async () => {
    const [a, b] = [key('a'), key('b')]
    const defA = await def('assets', a)
    await def('assets', b)
    const withStale = await newAsset({ [a]: 'stale soon', [b]: 'x' })
    const plain = await newAsset({ [b]: 'y' })
    await payload.delete({ collection: 'field-definitions', id: defA.id })
    await payload.update({ collection: 'assets', id: withStale.id, data: { name: 'renamed' } }) // no customFields in the update
    await update(plain.id, { [b]: 'z' })
    expect(await stored(plain.id)).toEqual({ [b]: 'z' })
    expect(await stored(withStale.id)).toEqual({ [a]: 'stale soon', [b]: 'x' })
  })

  it('other entities are not mixed up: a key defined for assets is still unknown on versions', async () => {
    const a = key('shared')
    await def('assets', a)
    const asset = await mkAsset(payload, `entity-${++n}`)
    const version = await payload.create({ collection: 'versions', data: { asset: asset.id } as never })
    const e = await failure(() => payload.update({ collection: 'versions', id: version.id, data: { customFields: { [a]: 'x' } } as never }))
    expect(e).toBeInstanceOf(model.CustomFieldsError)
    expect(e!.issues[0].path).toBe(a)
  })
})
