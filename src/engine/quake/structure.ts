/**
 * TrenchBroom layers and groups and what each entity is (docs/engines/quake.md §1.1, §6). The parent
 * links are untrusted and may form long chains or loops: they are resolved iteratively, each entity
 * once.
 */
import { QUAKE_LIMITS } from './limits'
import { DUPLICATE_ID_LIMIT, type DuplicateTbId, type EntityRole, type MapStructure, type QuakeEntity, type QuakeMap, type TbLayerOrGroup } from './types'

const NO_PARENT = -1

function roleOf(entity: QuakeEntity): EntityRole {
  const classname = entity.properties.get('classname')
  if (classname === 'worldspawn') return 'worldspawn'
  const type = entity.properties.get('_tb_type')
  if (type !== undefined) return type === '_tb_layer' ? 'tb-layer' : 'tb-group'
  return entity.brushCount > 0 || entity.droppedBrushCount > 0 || entity.patchCount > 0 || entity.primitiveCount > 0 ? 'brush' : 'point'
}

/**
 * Gives every entity each flag its parents have, in place. `parents` holds one entity index per entity,
 * or -1. The links may form long chains or loops: each entity is resolved once, without recursion, and
 * everything in a loop shares the flags of all of it. Returns the number of loops.
 */
export function inheritFlags(parents: Int32Array, flags: readonly Uint8Array[]): number {
  const count = parents.length
  // 0: not visited. 1: on the chain being walked. 2: resolved.
  const state = new Uint8Array(count)
  const chain: number[] = []
  let cycles = 0
  for (let start = 0; start < count; start++) {
    let node = start
    chain.length = 0
    while (node !== NO_PARENT && state[node] === 0) {
      state[node] = 1
      chain.push(node)
      node = parents[node]!
    }
    if (node !== NO_PARENT && state[node] === 1) {
      // The chain came back to itself. Everything in the loop inherits from everything else in it.
      cycles++
      const from = chain.lastIndexOf(node)
      for (const flag of flags) {
        let any = 0
        for (let i = from; i < chain.length; i++) any |= flag[chain[i]!]!
        for (let i = from; i < chain.length; i++) flag[chain[i]!] = any
      }
      for (let i = from; i < chain.length; i++) state[chain[i]!] = 2
      chain.length = from
    }
    // Parents first, so each child sees a finished parent.
    for (let i = chain.length - 1; i >= 0; i--) {
      const child = chain[i]!
      const parent = parents[child]!
      if (parent !== NO_PARENT) for (const flag of flags) flag[child]! |= flag[parent]!
      state[child] = 2
    }
  }
  return cycles
}

export function mapStructure(map: QuakeMap): MapStructure {
  const count = map.entities.length
  const roles: EntityRole[] = []
  const layersAndGroups: TbLayerOrGroup[] = []
  const byId = new Map<string, number>()
  const declared = new Map<string, number>()
  const hidden = new Uint8Array(count)
  const omitted = new Uint8Array(count)
  const playerStarts: number[] = []

  map.entities.forEach((entity, index) => {
    const role = roleOf(entity)
    roles.push(role)
    if (entity.properties.get('classname')?.startsWith('info_player')) playerStarts.push(index)
    if (role !== 'tb-layer' && role !== 'tb-group') return
    const raw = entity.properties.get('_tb_id') ?? ''
    // An over-long id is ignored, not shortened: shortening could merge two different ids.
    const id = raw.length > QUAKE_LIMITS.tbIdChars ? '' : raw
    const item: TbLayerOrGroup = {
      id,
      name: entity.properties.get('_tb_name') ?? '',
      kind: role === 'tb-layer' ? 'layer' : 'group',
      entity: index,
      hidden: entity.properties.get('_tb_layer_hidden') === '1',
      omitFromExport: entity.properties.get('_tb_layer_omit_from_export') === '1',
    }
    layersAndGroups.push(item)
    if (item.hidden) hidden[index] = 1
    if (item.omitFromExport) omitted[index] = 1
    if (id === '') return
    declared.set(id, (declared.get(id) ?? 0) + 1)
    if (!byId.has(id)) byId.set(id, index)
  })

  const duplicateIds: DuplicateTbId[] = []
  for (const [id, times] of declared) {
    if (times > 1 && duplicateIds.length < DUPLICATE_ID_LIMIT) duplicateIds.push({ id, count: times })
  }

  // One parent each: the group when its id exists, else the layer.
  let danglingParents = 0
  const parents = new Int32Array(count).fill(NO_PARENT)
  map.entities.forEach((entity, index) => {
    for (const key of ['_tb_group', '_tb_layer']) {
      const id = entity.properties.get(key)
      if (id === undefined) continue
      // Too long to be a declared id: dangling, and never hashed.
      const parent = id.length > QUAKE_LIMITS.tbIdChars ? undefined : byId.get(id)
      if (parent === undefined) danglingParents++
      else if (parents[index] === NO_PARENT) parents[index] = parent
    }
  })

  const cycles = inheritFlags(parents, [hidden, omitted])

  return { roles, layersAndGroups, parents, hidden, omitted, playerStarts, duplicateIds, danglingParents, cycles }
}
