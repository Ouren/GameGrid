/**
 * What the viewer can say about a level that the stored analysis does not (docs/engines/quake.md
 * §2.7): its name, its entities by class, its layers and groups, its size and how many textures show
 * a picture. Pure. Every string comes from the viewer scene, where paths are already hidden.
 */
import { VIEWER_UNIT, type ViewerScene } from '@/engine/quake/viewerScene'

import { classnameOf } from './entityList'
import { sheetTextures } from './textureSheet'
import type { DecodedImage } from './loadTextures'

export const FACTS = {
  /** Classes listed, the most common first. */
  classes: 100,
} as const

export interface LevelFacts {
  name: string
  nameFrom: 'title' | 'file'
  /** Point and brush entities: never the world, a layer or a group. */
  entities: number
  classes: { name: string; count: number }[]
  moreClasses: number
  /** Entities of the classes that are not listed. */
  moreEntities: number
  layers: number
  groups: number
  /** In map units: west to east, south to north, bottom to top. */
  size: { east: number; north: number; up: number } | null
  /** What the size is of: with nothing drawn but markers, of the point entities. */
  sizeOf: 'brushes' | 'markers'
  texturesFound: number
  texturesMissing: number
}

/** `images` are the loaded pictures; left out, every texture the scene names a picture for counts. */
export function levelFacts(scene: ViewerScene, fileName: string, images?: ReadonlyMap<string, DecodedImage>): LevelFacts {
  const table = scene.entities
  const byName = new Map<string, number>()
  for (let row = 0; row < table.entity.length; row++) {
    const name = classnameOf(table, row)
    byName.set(name, (byName.get(name) ?? 0) + 1)
  }
  const classes = [...byName].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const listed = classes.slice(0, FACTS.classes)

  const box = scene.bounds
  const units = (axis: number) => Math.round((box!.max[axis]! - box!.min[axis]!) * VIEWER_UNIT)

  const pictured = images ?? new Map(scene.textures.flatMap((t) => (t.source === null ? [] : [[t.source, { width: 1, height: 1, close() {} }] as const])))
  const found = new Set(sheetTextures(scene, pictured).flatMap((t) => (t.state === 'picture' ? [t.name] : [])))

  return {
    name: scene.title ?? fileName,
    nameFrom: scene.title === null ? 'file' : 'title',
    entities: table.entity.length,
    classes: listed,
    moreClasses: classes.length - listed.length,
    moreEntities: table.entity.length - listed.reduce((sum, c) => sum + c.count, 0),
    layers: scene.layerCount,
    groups: scene.groupCount,
    size: box ? { east: units(0), north: units(2), up: units(1) } : null,
    sizeOf: scene.counts.brushesDrawn > 0 ? 'brushes' : 'markers',
    texturesFound: found.size,
    texturesMissing: scene.missingTotal,
  }
}
