/**
 * The three.js objects of one map preview (docs/engines/quake.md §2.3, §2.7): one geometry with a
 * group per batch, unlit materials, instanced point-entity markers and the ceiling cut. Toggles
 * rewrite the buffers made here; they never make new ones. Plain three.js, no React.
 */
import * as THREE from 'three'

import { SURFACE, type GeometryBatch } from '@/engine/quake/geometryTypes'
import { PICK_MARKER_RADIUS } from '@/engine/quake/pick'
import { MARKER_FAMILY, paintColors, writeVisibleIndices, writeVisibleMarkers, type Box3, type ViewerScene, type ViewerView } from '@/engine/quake/viewerScene'

import { normalizeDegrees, type Pose } from './flyController'
import type { DecodedImage } from './loadTextures'
import { isPixelImage } from './wadImages'

export const MARKER_COLOURS: { family: keyof typeof MARKER_FAMILY; colour: string; label: string }[] = [
  { family: 'light', colour: '#ffd43b', label: 'Light' },
  { family: 'monster', colour: '#fa5252', label: 'Monster' },
  { family: 'item', colour: '#51cf66', label: 'Item, weapon or ammo' },
  { family: 'info', colour: '#339af0', label: 'Info (a player start has an arrow)' },
  { family: 'other', colour: '#ced4da', label: 'Other' },
]
const ARROW_COLOUR = '#ffffff'
const TOOL_COLOUR = '#ff8c1a'
const SKY_COLOUR = '#7fb4e6'
const UNTEXTURED_COLOUR = '#9a9a9a'
/** A ceiling height that cuts nothing. */
const NO_CUT = 1e9

export interface LevelView extends ViewerView {
  highlight: boolean
  showMarkers: boolean
  /** Everything above this height is cut away; null cuts nothing; left out, the cut stays as it is. */
  ceiling?: number | null
}

export type RenderMode = 'textured' | 'flat' | 'wireframe'
export const HIGHLIGHT_COLOUR = '#ff3df2'

export interface Look {
  mode: RenderMode
  /** The texture (an index of `ViewerScene.textures`) whose faces are painted in one bright colour. */
  highlight: number | null
}

/** What the view modes tell apart. */
type Style = 'solid' | 'tool' | 'sky' | 'liquid'

/** The materials of the other view modes: made once with the level, shared by its batches. */
interface LookMaterials {
  flat: Record<Style, THREE.MeshBasicMaterial>
  wireframe: Record<Style, THREE.MeshBasicMaterial>
  highlight: THREE.MeshBasicMaterial
}

export interface Level {
  looks: LookMaterials
  geometry: THREE.BufferGeometry
  index: THREE.BufferAttribute
  color: THREE.BufferAttribute
  /** One per batch, in batch order. */
  materials: THREE.MeshBasicMaterial[]
  mesh: THREE.Mesh | null
  markers: THREE.InstancedMesh | null
  arrows: THREE.InstancedMesh | null
  plane: THREE.Plane
  /** What to add to the three.js scene. */
  root: THREE.Group
  dispose(): void
}

function checkerTexture(): THREE.DataTexture {
  const data = new Uint8Array(64 * 64 * 4)
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const magenta = (Math.floor(x / 16) + Math.floor(y / 16)) % 2 === 0
      data.set(magenta ? [255, 0, 255, 255] : [128, 128, 128, 255], (y * 64 + x) * 4)
    }
  }
  return new THREE.DataTexture(data, 64, 64)
}

/** Repeating, sharp up close, smooth far away. Row 0 of the picture is v = 0, so nothing is flipped. */
function settle<T extends THREE.Texture>(texture: T): T {
  texture.flipY = false
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.NearestFilter
  texture.minFilter = THREE.NearestMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
}

function materialOf(batch: GeometryBatch, picture: () => THREE.Texture, planes: THREE.Plane[]): THREE.MeshBasicMaterial {
  const common = { clippingPlanes: planes, vertexColors: true }
  const see = { transparent: true, depthWrite: false }
  switch (batch.surface) {
    case SURFACE.tool:
    case SURFACE.trigger:
      return new THREE.MeshBasicMaterial({ ...common, ...see, vertexColors: false, color: TOOL_COLOUR, opacity: 0.35 })
    case SURFACE.sky:
      return new THREE.MeshBasicMaterial({ ...common, vertexColors: false, color: SKY_COLOUR })
    case SURFACE.untextured:
      return new THREE.MeshBasicMaterial({ ...common, color: UNTEXTURED_COLOUR })
    case SURFACE.liquid:
      return new THREE.MeshBasicMaterial({ ...common, ...see, map: picture(), opacity: 0.65 })
    case SURFACE.cutout:
      return new THREE.MeshBasicMaterial({ ...common, map: picture(), alphaTest: 0.5 })
    default:
      return new THREE.MeshBasicMaterial({ ...common, map: picture() })
  }
}

function lookMaterials(planes: THREE.Plane[]): LookMaterials {
  const make = (more: THREE.MeshBasicMaterialParameters) => new THREE.MeshBasicMaterial({ clippingPlanes: planes, ...more })
  const see = { transparent: true, depthWrite: false }
  const lines = { wireframe: true }
  const solidLines = make({ ...lines, color: '#dcdcdc', vertexColors: true })
  return {
    flat: {
      solid: make({ color: '#b4b4b4', vertexColors: true }),
      tool: make({ ...see, color: TOOL_COLOUR, opacity: 0.35 }),
      sky: make({ color: SKY_COLOUR }),
      liquid: make({ ...see, color: '#4f8fb0', vertexColors: true, opacity: 0.65 }),
    },
    wireframe: { solid: solidLines, tool: make({ ...lines, color: TOOL_COLOUR }), sky: make({ ...lines, color: SKY_COLOUR }), liquid: solidLines },
    highlight: make({ color: HIGHLIGHT_COLOUR, vertexColors: true }),
  }
}

function styleOf(batch: GeometryBatch): Style {
  if (batch.surface === SURFACE.tool || batch.surface === SURFACE.trigger) return 'tool'
  if (batch.surface === SURFACE.sky) return 'sky'
  return batch.surface === SURFACE.liquid ? 'liquid' : 'solid'
}

/**
 * The view mode and the highlighted texture: only which material each batch is drawn with changes.
 * Nothing is made, changed or rewritten, so every mode comes back exactly as it was. (For wireframe
 * three.js itself makes one line index buffer for the geometry, keeps it and frees it with it.)
 * True when some batch is now drawn otherwise.
 */
export function applyLook(level: Level, scene: ViewerScene, look: Look): boolean {
  if (!level.mesh) return false
  const shown = level.mesh.material as THREE.Material[]
  let changed = false
  scene.batches.forEach((batch, i) => {
    const lit = look.highlight !== null && look.highlight >= 0 && batch.texture === look.highlight
    const wanted = lit ? level.looks.highlight : look.mode === 'textured' ? level.materials[i]! : level.looks[look.mode][styleOf(batch)]
    if (shown[i] === wanted) return
    shown[i] = wanted
    changed = true
  })
  return changed
}

function instanced(geometry: THREE.BufferGeometry, capacity: number, planes: THREE.Plane[]): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial({ clippingPlanes: planes }), capacity)
  // The colour buffer is made once, here.
  for (let i = 0; i < capacity; i++) mesh.setColorAt(i, new THREE.Color('#ffffff'))
  // Which instances there are changes with the toggles; a bounding sphere kept from before would be wrong.
  mesh.frustumCulled = false
  mesh.count = 0
  return mesh
}

/**
 * A loose image is a bitmap; a WAD texture is its own pixels, uploaded as they are (straight alpha,
 * not premultiplied), so the colour put under its see-through texels reaches the mip levels.
 */
function textureOf(image: DecodedImage): THREE.Texture {
  if (!isPixelImage(image)) return new THREE.Texture(image as unknown as HTMLImageElement)
  return new THREE.DataTexture(new Uint8Array(image.pixels.buffer, image.pixels.byteOffset, image.pixels.byteLength), image.width, image.height)
}

/** `images` are the loaded textures by source name. The caller keeps them and closes them. */
export function buildLevel(scene: ViewerScene, images: ReadonlyMap<string, DecodedImage>): Level {
  const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), NO_CUT)
  const planes = [plane]

  // By picture, not by name: every spelling that shows one picture shares one texture. Each texture is
  // an upload of its own, and the decoded budget counted the picture once.
  const textures = new Map<DecodedImage | null, THREE.Texture>()
  const pictureFor = (batch: GeometryBatch): THREE.Texture => {
    const source = scene.textures[batch.texture]?.source ?? null
    const image = source === null ? undefined : images.get(source)
    const key = image ?? null
    let texture = textures.get(key)
    if (!texture) {
      texture = settle(image ? textureOf(image) : checkerTexture())
      textures.set(key, texture)
    }
    return texture
  }
  const materials = scene.batches.map((batch) => materialOf(batch, () => pictureFor(batch), planes))
  const looks = lookMaterials(planes)

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(scene.positions, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(scene.uvs, 2))
  const color = new THREE.BufferAttribute(new Float32Array(scene.shade.length * 3), 3).setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute('color', color)
  const index = new THREE.BufferAttribute(new Uint32Array(scene.indices.length), 1).setUsage(THREE.DynamicDrawUsage)
  geometry.setIndex(index)
  // A list of its own: a view mode swaps what is in it.
  const mesh = scene.indices.length ? new THREE.Mesh(geometry, [...materials]) : null
  if (mesh) {
    geometry.computeBoundingSphere()
    mesh.frustumCulled = false
  }

  const count = scene.markers.entity.length
  let starts = 0
  for (const yaw of scene.markers.yaw) if (!Number.isNaN(yaw)) starts++
  const markers = count ? instanced(new THREE.OctahedronGeometry(PICK_MARKER_RADIUS), count, planes) : null
  // A cone that points along +x (east, yaw 0), starting just outside its marker.
  const arrows = starts ? instanced(new THREE.ConeGeometry(0.22, 0.7, 10).rotateZ(-Math.PI / 2).translate(0.7, 0, 0), starts, planes) : null

  const root = new THREE.Group()
  for (const object of [mesh, markers, arrows]) if (object) root.add(object)

  return {
    geometry,
    index,
    color,
    materials,
    looks,
    mesh,
    markers,
    arrows,
    plane,
    root,
    dispose() {
      geometry.dispose()
      for (const material of materials) material.dispose()
      for (const material of new Set([...Object.values(looks.flat), ...Object.values(looks.wireframe), looks.highlight])) material.dispose()
      for (const texture of textures.values()) texture.dispose()
      for (const each of [markers, arrows]) {
        if (!each) continue
        each.geometry.dispose()
        ;(each.material as THREE.Material).dispose()
        each.dispose()
      }
    },
  }
}

const familyColours = MARKER_COLOURS.reduce<THREE.Color[]>((out, { family, colour }) => {
  out[MARKER_FAMILY[family]] = new THREE.Color(colour)
  return out
}, [])

function applyMarkers(level: Level, scene: ViewerScene, view: LevelView): void {
  const { markers, arrows } = level
  if (!markers) return
  const visible = new Uint32Array(scene.markers.entity.length)
  const count = view.showMarkers ? writeVisibleMarkers(scene, view, visible) : 0
  const place = new THREE.Object3D()
  const arrowColour = new THREE.Color(ARROW_COLOUR)
  let starts = 0
  for (let k = 0; k < count; k++) {
    const i = visible[k]!
    place.position.fromArray(scene.markers.positions, i * 3)
    const yaw = scene.markers.yaw[i]!
    // Degrees from east toward north is a turn about +y.
    place.rotation.set(0, Number.isNaN(yaw) ? 0 : THREE.MathUtils.degToRad(yaw), 0)
    place.updateMatrix()
    markers.setMatrixAt(k, place.matrix)
    markers.setColorAt(k, familyColours[scene.markers.family[i]!]!)
    if (arrows && !Number.isNaN(yaw)) {
      arrows.setMatrixAt(starts, place.matrix)
      arrows.setColorAt(starts, arrowColour)
      starts++
    }
  }
  for (const [each, shown] of [
    [markers, count],
    [arrows, starts],
  ] as const) {
    if (!each) continue
    each.count = shown
    each.instanceMatrix.needsUpdate = true
    if (each.instanceColor) each.instanceColor.needsUpdate = true
  }
}

/** Moves the ceiling cut. Only the clipping plane changes, so a slider drag uploads nothing. */
export function applyCeiling(level: Level, ceiling: number | null): void {
  level.plane.constant = ceiling ?? NO_CUT
}

/** With no geometry there is no roof to cut, and a cut through the markers would hide or halve them. */
export function startsCut(scene: ViewerScene): boolean {
  return scene.indices.length > 0
}

/** Applies every toggle by rewriting the index, colour and instance buffers in place. */
export function applyView(level: Level, scene: ViewerScene, view: LevelView): void {
  const groups = writeVisibleIndices(scene, view, level.index.array as Uint32Array)
  level.geometry.clearGroups()
  groups.forEach((group, batch) => {
    if (group.count) level.geometry.addGroup(group.start, group.count, batch)
  })
  level.index.needsUpdate = true
  paintColors(scene, view.highlight, level.color.array as Float32Array)
  level.color.needsUpdate = true
  applyMarkers(level, scene, view)
  if (view.ceiling !== undefined) applyCeiling(level, view.ceiling)
}

export interface Framing {
  position: [number, number, number]
  target: [number, number, number]
  near: number
  far: number
}

/** From the south and well above, so north is up on screen, far enough to see all of `box`. */
export function framing(box: Box3, all: Box3 | null, fovDeg: number, aspect: number): Framing {
  const target = [0, 1, 2].map((a) => (box.min[a]! + box.max[a]!) / 2) as [number, number, number]
  const radius = Math.max(Math.hypot(...[0, 1, 2].map((a) => box.max[a]! - box.min[a]!)) / 2, 1)
  const half = (fovDeg * Math.PI) / 360
  // A narrow canvas sees less to the sides than up and down.
  const tightest = Math.min(half, Math.atan(Math.tan(half) * Math.max(aspect, 0.1)))
  const distance = (radius / Math.sin(tightest)) * 1.05
  const direction = new THREE.Vector3(0, 1.4, 1).normalize()
  const position = direction.multiplyScalar(distance).add(new THREE.Vector3(...target))
  const near = Math.max(radius / 500, 0.05)
  // Far enough for the whole level, but a stray brush miles away must not cost all depth precision.
  const reach = all ? Math.max(...[0, 1, 2].map((a) => Math.max(Math.abs(all.min[a]! - target[a]!), Math.abs(all.max[a]! - target[a]!)))) * 2 : 0
  const far = Math.min(Math.max(distance + radius * 20, distance + reach), near * 100_000)
  return { position: position.toArray(), target, near, far: Math.max(far, distance + radius * 2) }
}

/** Puts the camera at a fly pose: yaw and pitch only. A camera looks along -z, which is north, the map's yaw 90. */
export function applyPose(camera: THREE.Camera, pose: Pose): void {
  camera.position.fromArray(pose.position)
  camera.rotation.set(THREE.MathUtils.degToRad(pose.pitch), THREE.MathUtils.degToRad(pose.yaw - 90), 0, 'YXZ')
}

/** The map yaw (degrees from east toward north) of a viewer-space direction. */
export function yawOfDirection(direction: { x: number; z: number }): number {
  return normalizeDegrees(THREE.MathUtils.radToDeg(Math.atan2(0 - direction.z, direction.x)))
}

const KEY_TURN = Math.PI / 24

/** Where the camera goes for a key pressed on the view: arrows turn around the target, + and - zoom. */
export function keyedPosition(position: readonly number[], target: readonly number[], key: string): [number, number, number] | null {
  const offset = new THREE.Vector3(...(position as [number, number, number])).sub(new THREE.Vector3(...(target as [number, number, number])))
  const spherical = new THREE.Spherical().setFromVector3(offset)
  if (key === 'ArrowLeft') spherical.theta -= KEY_TURN
  else if (key === 'ArrowRight') spherical.theta += KEY_TURN
  else if (key === 'ArrowUp') spherical.phi -= KEY_TURN
  else if (key === 'ArrowDown') spherical.phi += KEY_TURN
  else if (key === '+' || key === '=') spherical.radius /= 1.2
  else if (key === '-') spherical.radius *= 1.2
  else return null
  // Never straight above or below, where left and right lose their meaning.
  spherical.phi = THREE.MathUtils.clamp(spherical.phi, 0.05, Math.PI - 0.05)
  return offset.setFromSpherical(spherical).add(new THREE.Vector3(...(target as [number, number, number]))).toArray()
}
