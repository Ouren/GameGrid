/**
 * Godot 4 text scene/resource parser (.tscn, .tres). Our own reader: no evaluation of values, and
 * embedded code (GDScript/Shader bodies) is skipped without being decoded or stored.
 * Contract: docs/contracts/step-6-engine.md §2.
 */
import { EngineParseError } from '../errors'
import { assertTextWithinLimits, LIMITS } from '../limits'

export type GodotValue =
  | string
  | number
  | boolean
  | null
  | GodotValue[]
  | { [key: string]: GodotValue }
  | { ref: 'ext' | 'sub'; id: string }
  | { ctor: string; args: number[] }
  | { opaque: string }

export interface GodotExtResource {
  id: string
  type: string
  path: string
  uid?: string
}
export interface GodotSubResource {
  id: string
  type: string
  skippedCode?: true
  /** Kept properties for material & procedural texture sub-resources (only when relevant). */
  props?: Record<string, GodotValue>
  /** Embedded Shader `code` body, only populated when `parseGodotText` is called with `keepEmbeddedShader: true`. */
  shaderCode?: string
}
export interface GodotNode {
  name: string
  type?: string
  parent?: string
  /** ExtResource id of the instanced scene. */
  instance?: string
  /** FuncGodot's map properties, when the node has any (docs/engines/quake.md §2.9). */
  mapFile?: GodotNodeMapFile
  /** Allowlisted 3D scene properties (transform, mesh, material, light, visible), populated for scenes. */
  props?: Record<string, GodotValue>
}
/**
 * One of the few property values that are kept: a string as written, or only why it was not kept
 * ('long': over LIMITS.storedString as written, never decoded; 'type': not a string, never built).
 * Nothing here says the string is a safe path: the analyzer decides that.
 */
export type GodotMapString = { value: string } | { rejected: 'long' | 'type' }
/** `map_settings`: only an ExtResource reference is accepted. */
export type GodotMapSettingsRef = { ext: string } | { rejected: 'long' | 'type' }
export interface GodotNodeMapFile {
  localMap?: GodotMapString
  globalMap?: GodotMapString
  settings?: GodotMapSettingsRef
}
export interface GodotFuncGodotDirs {
  baseTextureDir?: GodotMapString
  baseMaterialDir?: GodotMapString
}
export interface GodotDoc {
  kind: 'scene' | 'resource'
  format?: number
  uid?: string
  /** `type` of a gd_resource header. */
  resourceType?: string
  /** `script_class` of a gd_resource header, only when it is an identifier. */
  scriptClass?: string
  /** The folders of a FuncGodotMapSettings resource, from its `[resource]` section. */
  funcGodot?: GodotFuncGodotDirs
  /** Type of the `[resource]` section's resource (same as the header's for .tres). */
  resourceSectionType?: string
  /** Kept `[resource]` properties for supported material resource types. */
  resourceProps?: Record<string, GodotValue>
  /** True if the `[resource]` property cap was reached. */
  resourcePropsTruncated?: true
  /** Kept `animations` array from `[resource]` when `resourceType === 'SpriteFrames'`. */
  spriteFramesAnimations?: GodotValue[]
  extResources: GodotExtResource[]
  subResources: GodotSubResource[]
  nodes: GodotNode[]
  /** Code-bearing sub-resources and properties whose bodies were consumed and discarded. */
  embeddedCodeSkipped: number
}

export interface ParseGodotOptions {
  /**
   * When true, captures `code` inside `[sub_resource type="Shader"]` (up to `MAX_EMBEDDED_SHADER_BYTES`)
   * for `ShaderMaterial` previews. Default false: code bodies are consumed and discarded without decoding.
   * GDScript / CSharpScript / script/source are ALWAYS skipped regardless of this option.
   */
  keepEmbeddedShader?: boolean
  /**
   * When true, retains allowlisted scene node properties (transform, mesh, material_override,
   * lights, sprites, UI rects, TileMap, colliders, visible) and scene sub-resources on `.tscn`/`.escn`
   * files for 2D/3D scene composition. Default false: node sections keep only FuncGodot map properties.
   */
  keepScene?: boolean
  /** @deprecated Use `keepScene`. Retained as a backward-compatible alias. */
  keepScene3d?: boolean
}

export const MAX_EMBEDDED_SHADER_BYTES = 256 * 1024

export const MATERIAL_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'StandardMaterial3D',
  'SpatialMaterial',
  'ORMMaterial3D',
  'CanvasItemMaterial',
  'ShaderMaterial',
  'Sky',
  'ProceduralSkyMaterial',
  'PanoramaSkyMaterial',
  'PhysicalSkyMaterial',
  'VisualShader',
  'FogMaterial',
  'ParticleProcessMaterial',
])

const SCENE_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'Environment',
  'BoxMesh',
  'SphereMesh',
  'PlaneMesh',
  'QuadMesh',
  'CylinderMesh',
  'CapsuleMesh',
  'TorusMesh',
  'PrismMesh',
  'TextMesh',
  'TubeTrailMesh',
  'RibbonTrailMesh',
  'TileSet',
])

const PROCEDURAL_SUB_TYPES: ReadonlySet<string> = new Set([
  'Gradient',
  'GradientTexture1D',
  'GradientTexture2D',
  'FastNoiseLite',
  'NoiseTexture2D',
  'StandardMaterial3D',
  'SpatialMaterial',
  'ORMMaterial3D',
  'CanvasItemMaterial',
  'ShaderMaterial',
  'Sky',
  'ProceduralSkyMaterial',
  'PanoramaSkyMaterial',
  'PhysicalSkyMaterial',
  'TileSetAtlasSource',
  'AtlasTexture',
])

const NUMERIC_CTORS: ReadonlySet<string> = new Set([
  'Color',
  'Rect2',
  'Rect2i',
  'Vector2',
  'Vector2i',
  'Vector3',
  'Vector3i',
  'Vector4',
  'Vector4i',
  'Transform3D',
  'Transform',
  'Transform2D',
  'Basis',
  'Quaternion',
  'PackedFloat32Array',
  'PackedInt32Array',
  'PackedByteArray',
  'PackedColorArray',
  'PackedVector2Array',
  'PoolVector2Array',
  'PoolIntArray',
  'PoolRealArray',
])

const LARGE_ARRAY_CTORS: ReadonlySet<string> = new Set([
  'PackedFloat32Array',
  'PackedInt32Array',
  'PackedByteArray',
  'PackedVector2Array',
  'PoolVector2Array',
  'PoolIntArray',
  'PoolRealArray',
])

const MAX_CTOR_NUMS = 512
const MAX_LARGE_CTOR_NUMS = 4096
const MAX_PACKED_BYTES = 24576
const MAX_BASE64_BYTES_STR = 32768
const MAX_RESOURCE_PROPS = 256
const MAX_SUB_PROPS = 64
const MAX_KEPT_SUBS = 32
const MAX_ATLAS_SUBS = 256
const MAX_SCENE_SUBS = 128
const MAX_SCENE_NODE_PROPS = 48
const MAX_SCENE_PARSE_NODES = 1024

const SCENE_SUB_TYPES: ReadonlySet<string> = new Set([
  'BoxMesh',
  'SphereMesh',
  'PlaneMesh',
  'QuadMesh',
  'CylinderMesh',
  'CapsuleMesh',
  'TorusMesh',
  'PrismMesh',
  'TextMesh',
  'TubeTrailMesh',
  'RibbonTrailMesh',
  'MultiMesh',
  'StandardMaterial3D',
  'SpatialMaterial',
  'ORMMaterial3D',
  'ShaderMaterial',
  'Gradient',
  'GradientTexture1D',
  'GradientTexture2D',
  'FastNoiseLite',
  'NoiseTexture2D',
  'Environment',
  'Sky',
  'ProceduralSkyMaterial',
  'PanoramaSkyMaterial',
  'PhysicalSkyMaterial',
  'BoxShape3D',
  'SphereShape3D',
  'CapsuleShape3D',
  'CylinderShape3D',
  'BoxShape',
  'SphereShape',
  'CapsuleShape',
  'CylinderShape',
  'AtlasTexture',
  'SpriteFrames',
  'RectangleShape2D',
  'CircleShape2D',
  'CapsuleShape2D',
  'SegmentShape2D',
  'TileSet',
  'TileSetAtlasSource',
  'StyleBoxFlat',
])

const SURFACE_MAT_PROP = /^(?:surface_material_override|material)\/([0-9]|[12][0-9]|3[01])$/

const SCENE_NODE_PROPS: ReadonlySet<string> = new Set([
  'transform',
  'position',
  'rotation',
  'scale',
  'quaternion',
  'visible',
  'mesh',
  'material',
  'material_override',
  'surface_material_override/0',
  'material/0',
  'light_color',
  'light_energy',
  'omni_range',
  'spot_range',
  'spot_angle',
  'shadow_enabled',
  'size',
  'radius',
  'height',
  'cone',
  'inner_radius',
  'outer_radius',
  'polygon',
  'depth',
  'environment',
  'sky',
  // 3D sprite / text / decal / multimesh / gridmap / collider / csg
  'texture',
  'texture_albedo',
  'sprite_frames',
  'animation',
  'frame',
  'hframes',
  'vframes',
  'pixel_size',
  'centered',
  'offset',
  'flip_h',
  'flip_v',
  'billboard',
  'modulate',
  'self_modulate',
  'region_enabled',
  'region_rect',
  'text',
  'font_size',
  'multimesh',
  'mesh_library',
  'cell_size',
  'data',
  'shape',
  'operation',
  'color',
  // 2D / UI / TileMap
  'offset_left',
  'offset_top',
  'offset_right',
  'offset_bottom',
  'margin_left',
  'margin_top',
  'margin_right',
  'margin_bottom',
  'anchor_left',
  'anchor_top',
  'anchor_right',
  'anchor_bottom',
  'custom_minimum_size',
  'pivot_offset',
  'z_index',
  'points',
  'width',
  'default_color',
  'closed',
  'zoom',
  'tile_set',
  'tile_map_data',
  'layer',
  'theme_override_styles/panel',
  'expand_mode',
  'stretch_mode',
  'patch_margin_left',
  'patch_margin_top',
  'patch_margin_right',
  'patch_margin_bottom',
])

const CODE_TYPES = new Set(['GDScript', 'Shader', 'ShaderInclude', 'CSharpScript'])
const CODE_KEYS = new Set(['script/source', 'code', 'source_code', 'expression', 'custom_code'])
const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y
const IDENT = /[A-Za-z_][A-Za-z0-9_]*/y
const ATTR = /[A-Za-z0-9_/.:-]+/y
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/
const EXT_CALL = 'ExtResource('
const SETTINGS_CLASS = 'FuncGodotMapSettings'

type Attrs = Record<string, GodotValue>
/** The one section of a kind whose named properties are kept; null: every value is only consumed. */
type KeepTarget =
  | { node: GodotNode; sceneProps: boolean; propCount: number }
  | { settingsOf: GodotDoc }
  | { resourcePropsOf: GodotDoc; count: number }
  | { spriteFramesOf: GodotDoc }
  | { subPropsOf: GodotSubResource; count: number }
  | { embeddedShaderOf: GodotSubResource }
  | null

class Parser {
  i = 0
  sections = 0
  keptSubs = 0
  keptAtlasSubs = 0
  keptSceneNodes = 0
  readonly s: string
  readonly keepEmbeddedShader: boolean
  readonly keepScene3d: boolean
  constructor(s: string, opts: ParseGodotOptions = {}) {
    this.s = s
    this.keepEmbeddedShader = opts.keepEmbeddedShader === true
    this.keepScene3d = opts.keepScene === true || opts.keepScene3d === true
  }

  fail(msg: string): never {
    throw new EngineParseError('godot', msg, this.i)
  }

  ws(): void {
    const s = this.s
    for (;;) {
      const c = s.charCodeAt(this.i)
      if (c === 32 || c === 9 || c === 10 || c === 13) this.i++
      else if (c === 59) {
        while (this.i < s.length && s.charCodeAt(this.i) !== 10) this.i++
      } else break
    }
  }

  match(re: RegExp): string | null {
    re.lastIndex = this.i
    const m = re.exec(this.s)
    if (!m) return null
    this.i += m[0].length
    return m[0]
  }

  /** A quoted string. With keep=false the body is skipped and never decoded. */
  string(keep: boolean): string {
    const s = this.s
    this.i++ // opening quote
    let out = ''
    for (;;) {
      if (this.i >= s.length) this.fail('unterminated string')
      const c = s[this.i]
      if (c === '"') {
        this.i++
        return out
      }
      if (c === '\\') {
        const n = s[this.i + 1]
        if (n === undefined) this.fail('unterminated string')
        if (keep) {
          if (n === 'n') out += '\n'
          else if (n === 't') out += '\t'
          else if (n === 'r') out += '\r'
          else if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(this.i + 2, this.i + 6))) {
            out += String.fromCharCode(parseInt(s.slice(this.i + 2, this.i + 6), 16))
            this.i += 4
          } else out += n
        }
        this.i += 2
      } else {
        if (keep) out += c
        this.i++
      }
    }
  }

  /** Skips a balanced (...) group, string-aware, without evaluating it. */
  skipParens(): void {
    const s = this.s
    let depth = 0
    while (this.i < s.length) {
      const c = s[this.i]
      if (c === '"') {
        this.string(false)
        continue
      }
      if (c === '(' || c === '[' || c === '{') {
        if (++depth > LIMITS.depth) this.fail('nesting is too deep')
      } else if (c === ')' || c === ']' || c === '}') {
        depth--
        if (depth < 0) this.fail('unbalanced brackets')
        if (depth === 0) {
          this.i++
          return
        }
      }
      this.i++
    }
    this.fail('unterminated constructor')
  }

  /** With keep=false the value is validated and consumed, not built. */
  value(depth: number, keep: boolean): GodotValue {
    if (depth > LIMITS.depth) this.fail('nesting is too deep')
    this.ws()
    const s = this.s
    const c = s[this.i]
    if (c === undefined) this.fail('unexpected end of file')
    if (c === '"') return keep ? this.string(true) : (this.string(false), null)
    if ((c === '&' || c === '^') && s[this.i + 1] === '"') {
      this.i++
      return keep ? this.string(true) : (this.string(false), null)
    }
    if (c === '[') {
      this.i++
      const arr: GodotValue[] = []
      for (;;) {
        this.ws()
        if (s[this.i] === ']') {
          this.i++
          return arr
        }
        const v = this.value(depth + 1, keep)
        if (keep) arr.push(v)
        this.ws()
        if (s[this.i] === ',') this.i++
        else if (s[this.i] !== ']') this.fail('expected "," or "]"')
      }
    }
    if (c === '{') {
      this.i++
      const obj: { [key: string]: GodotValue } = Object.create(null) as { [key: string]: GodotValue }
      for (;;) {
        this.ws()
        if (s[this.i] === '}') {
          this.i++
          return obj
        }
        const k = this.value(depth + 1, keep)
        this.ws()
        if (s[this.i] !== ':') this.fail('expected ":" in dictionary')
        this.i++
        const v = this.value(depth + 1, keep)
        if (keep && typeof k === 'string') obj[k] = v
        this.ws()
        if (s[this.i] === ',') this.i++
        else if (s[this.i] !== '}') this.fail('expected "," or "}"')
      }
    }
    const num = this.match(NUMBER)
    if (num !== null) return Number(num)
    if (c === '-') {
      this.i++
      const word = this.match(IDENT)
      if (word === 'inf' || word === 'nan') return null
      this.fail('unexpected "-"')
    }
    const id = this.match(IDENT)
    if (id === null) this.fail(`unexpected ${charClass(c)} character`)
    if (id === 'true') return true
    if (id === 'false') return false
    if (id === 'null' || id === 'inf' || id === 'nan') return null
    // Typed containers: Array[int](...), Dictionary[String,int](...). Kept as an opaque token.
    const typed = s[this.i] === '['
    if (typed) this.skipParens()
    if (s[this.i] !== '(') this.fail('unexpected identifier')
    if (typed) {
      this.skipParens()
      return { opaque: id }
    }
    if (id === 'ExtResource' || id === 'SubResource') {
      this.i++
      const rid = this.refId(() => (keep ? this.string(true) : (this.string(false), '')))
      return { ref: id === 'ExtResource' ? 'ext' : 'sub', id: rid ?? '' }
    }
    if (keep && NUMERIC_CTORS.has(id)) {
      if (id === 'PackedByteArray') {
        const b64 = this.readPackedByteArrayBase64()
        if (b64 !== null) return { ctor: 'PackedByteArray', args: b64 }
      }
      const nums = this.readNumericCtorArgs(LARGE_ARRAY_CTORS.has(id) ? MAX_LARGE_CTOR_NUMS : MAX_CTOR_NUMS)
      if (nums !== null) return { ctor: id, args: nums }
      return { opaque: id }
    }
    this.skipParens()
    return { opaque: id }
  }

  /**
   * Decodes `PackedByteArray("base64...")` (Godot 4.3+ tile_map_data / compact byte arrays)
   * into an array of byte values (capped at MAX_LARGE_CTOR_NUMS). Returns null if not base64 form.
   */
  readPackedByteArrayBase64(): number[] | null {
    const start = this.i
    this.i++ // '('
    this.ws()
    if (this.s[this.i] !== '"') {
      this.i = start
      return null
    }
    const raw = this.cappedString(MAX_BASE64_BYTES_STR)
    this.ws()
    if (raw === null || this.s[this.i] !== ')') {
      this.i = start
      return null
    }
    this.i++ // ')'
    const bytes = decodeBase64Bounded(raw, MAX_PACKED_BYTES)
    if (bytes === null) {
      this.i = start
      return null
    }
    return bytes
  }

  /**
   * Reads a numeric constructor's `(...)` arguments (Color, Vector2/3/4, PackedFloat32Array, PackedColorArray, etc.).
   * Always consumes through the matching `)`. Returns null if any arg is non-numeric/non-finite or count > maxNums.
   */
  readNumericCtorArgs(maxNums: number = MAX_CTOR_NUMS): number[] | null {
    const start = this.i
    this.i++ // '('
    const args: number[] = []
    const s = this.s
    for (;;) {
      this.ws()
      if (s[this.i] === ')') {
        this.i++
        return args
      }
      const num = this.match(NUMBER)
      if (num === null) {
        this.i = start
        this.skipParens()
        return null
      }
      const v = Number(num)
      if (!Number.isFinite(v) || args.length >= maxNums) {
        this.i = start
        this.skipParens()
        return null
      }
      args.push(v)
      this.ws()
      if (s[this.i] === ',') this.i++
      else if (s[this.i] !== ')') {
        this.i = start
        this.skipParens()
        return null
      }
    }
  }

  /**
   * The inside of a resource reference, from just after "(" to past ")": a quoted id, read by
   * `readQuoted`, or a number, normalised. null: the id is not kept (a number written longer than
   * `maxNumber`).
   */
  refId(readQuoted: () => string | null, maxNumber = Infinity): string | null {
    this.ws()
    let rid: string | null
    if (this.s[this.i] === '"') rid = readQuoted()
    else {
      const n = this.match(NUMBER)
      if (n === null) this.fail('expected a resource id')
      rid = n.length > maxNumber ? null : String(Number(n))
    }
    this.ws()
    if (this.s[this.i] !== ')') this.fail('expected ")"')
    this.i++
    return rid
  }

  /** A string of at most `maxLen` characters as written: measured first, decoded only then. */
  cappedString(maxLen: number = LIMITS.storedString): string | null {
    const start = this.i
    this.string(false)
    if (this.i - start - 2 > maxLen) return null
    // Without an escape the value is the text as written: one slice. string(true) builds a character
    // at a time, which holds many times the string's size while the document is kept.
    const written = this.s.slice(start + 1, this.i - 1)
    if (!written.includes('\\')) return written
    this.i = start
    return this.string(true)
  }

  /** Reads a capped property value for material/procedural sections (never allocates giant strings/arrays). */
  materialValue(): GodotValue {
    this.ws()
    if (this.s[this.i] === '"') {
      const str = this.cappedString()
      return str === null ? { opaque: 'long-string' } : str
    }
    return this.value(0, true)
  }

  mapString(): GodotMapString {
    this.ws()
    if (this.s[this.i] !== '"') {
      this.value(0, false)
      return { rejected: 'type' }
    }
    const value = this.cappedString()
    return value === null ? { rejected: 'long' } : { value }
  }

  mapSettingsRef(): GodotMapSettingsRef {
    this.ws()
    if (!this.s.startsWith(EXT_CALL, this.i)) {
      this.value(0, false)
      return { rejected: 'type' }
    }
    this.i += EXT_CALL.length
    const ext = this.refId(() => this.cappedString(), LIMITS.storedString)
    return ext === null ? { rejected: 'long' } : { ext }
  }

  /** One property value. Only the named keys of `target` are kept; a later one replaces an earlier. */
  property(target: KeepTarget, key: string): void {
    if (target && 'node' in target) {
      if (key === 'local_map_file') return void ((target.node.mapFile ??= {}).localMap = this.mapString())
      if (key === 'global_map_file') return void ((target.node.mapFile ??= {}).globalMap = this.mapString())
      if (key === 'map_settings') return void ((target.node.mapFile ??= {}).settings = this.mapSettingsRef())
      if (target.sceneProps && !CODE_KEYS.has(key) && (SCENE_NODE_PROPS.has(key) || SURFACE_MAT_PROP.test(key)) && target.propCount < MAX_SCENE_NODE_PROPS) {
        if (!target.node.props) {
          if (this.keptSceneNodes >= MAX_SCENE_PARSE_NODES) {
            this.value(0, false)
            return
          }
          this.keptSceneNodes++
          target.node.props = Object.create(null) as Record<string, GodotValue>
        }
        if (!(key in target.node.props)) target.propCount++
        target.node.props[key] = this.materialValue()
        return
      }
    } else if (target && 'settingsOf' in target) {
      const doc = target.settingsOf
      if (key === 'base_texture_dir') return void ((doc.funcGodot ??= {}).baseTextureDir = this.mapString())
      if (key === 'base_material_dir') return void ((doc.funcGodot ??= {}).baseMaterialDir = this.mapString())
    } else if (target && 'embeddedShaderOf' in target) {
      if (key === 'code') {
        this.ws()
        if (this.s[this.i] === '"') {
          const code = this.cappedString(MAX_EMBEDDED_SHADER_BYTES)
          if (code !== null) target.embeddedShaderOf.shaderCode = code
          return
        }
      }
    } else if (target && 'resourcePropsOf' in target) {
      if (!CODE_KEYS.has(key) && key.length <= LIMITS.storedString) {
        if (target.count < MAX_RESOURCE_PROPS) {
          const props = (target.resourcePropsOf.resourceProps ??= Object.create(null) as Record<string, GodotValue>)
          if (!(key in props)) target.count++
          props[key] = this.materialValue()
          return
        }
        target.resourcePropsOf.resourcePropsTruncated = true
      }
    } else if (target && 'spriteFramesOf' in target) {
      if (key === 'animations') {
        const val = this.value(0, true)
        if (Array.isArray(val)) target.spriteFramesOf.spriteFramesAnimations = val
        return
      }
    } else if (target && 'subPropsOf' in target) {
      if (!CODE_KEYS.has(key) && key.length <= LIMITS.storedString && target.count < MAX_SUB_PROPS) {
        const props = (target.subPropsOf.props ??= Object.create(null) as Record<string, GodotValue>)
        if (!(key in props)) target.count++
        props[key] = this.materialValue()
        return
      }
    }
    this.value(0, false)
  }

  run(): GodotDoc {
    const doc: GodotDoc = { kind: 'scene', extResources: [], subResources: [], nodes: [], embeddedCodeSkipped: 0 }
    let first = true
    const s = this.s
    this.ws()
    while (this.i < s.length) {
      if (s[this.i] !== '[') this.fail('expected a section header')
      if (++this.sections > LIMITS.sections) this.fail('too many sections')
      this.i++
      this.ws()
      const tag = this.match(IDENT)
      if (tag === null) this.fail('expected a section name')
      const attrs = this.attrs()
      if (first) {
        if (tag !== 'gd_scene' && tag !== 'gd_resource') this.fail('not a Godot scene or resource file')
        doc.kind = tag === 'gd_scene' ? 'scene' : 'resource'
        if (typeof attrs.format === 'number') doc.format = attrs.format
        if (typeof attrs.uid === 'string') doc.uid = attrs.uid
        if (typeof attrs.type === 'string') doc.resourceType = attrs.type
        if (tag === 'gd_resource' && typeof attrs.script_class === 'string' && IDENTIFIER.test(attrs.script_class)) doc.scriptClass = attrs.script_class
        first = false
      } else if (tag === 'gd_scene' || tag === 'gd_resource') {
        this.fail('duplicate file header')
      }
      let codeSection = false
      let subIndex = -1
      let target: KeepTarget = null
      if (tag === 'ext_resource') {
        const path = text(attrs.path)
        const id = text(attrs.id)
        if (path === undefined || id === undefined) this.fail('ext_resource needs id and path')
        const e: GodotExtResource = { id, type: text(attrs.type) ?? '', path }
        if (typeof attrs.uid === 'string') e.uid = attrs.uid
        doc.extResources.push(e)
      } else if (tag === 'sub_resource') {
        const id = text(attrs.id)
        if (id === undefined) this.fail('sub_resource needs an id')
        const type = text(attrs.type) ?? ''
        subIndex = doc.subResources.push({ id, type }) - 1
        const sub = doc.subResources[subIndex]!
        if (this.keepEmbeddedShader && doc.kind === 'resource' && doc.resourceType === 'ShaderMaterial' && type === 'Shader') {
          target = { embeddedShaderOf: sub }
        } else if (CODE_TYPES.has(type)) {
          codeSection = true
          sub.skippedCode = true
          doc.embeddedCodeSkipped++
        } else if (
          doc.kind === 'resource' &&
          (MATERIAL_RESOURCE_TYPES.has(doc.resourceType ?? '') || SCENE_RESOURCE_TYPES.has(doc.resourceType ?? '')) &&
          PROCEDURAL_SUB_TYPES.has(type) &&
          this.keptSubs < MAX_KEPT_SUBS
        ) {
          this.keptSubs++
          target = { subPropsOf: sub, count: 0 }
        } else if (doc.kind === 'resource' && doc.resourceType === 'SpriteFrames' && type === 'AtlasTexture' && this.keptAtlasSubs < MAX_ATLAS_SUBS) {
          this.keptAtlasSubs++
          target = { subPropsOf: sub, count: 0 }
        } else if (this.keepScene3d && doc.kind === 'scene' && SCENE_SUB_TYPES.has(type) && this.keptSubs < MAX_SCENE_SUBS) {
          this.keptSubs++
          target = { subPropsOf: sub, count: 0 }
        }
      } else if (tag === 'node') {
        const name = text(attrs.name)
        if (name === undefined) this.fail('node needs a name')
        const n: GodotNode = { name }
        if (typeof attrs.type === 'string') n.type = attrs.type
        if (typeof attrs.parent === 'string') n.parent = attrs.parent
        const inst = attrs.instance
        if (inst && typeof inst === 'object' && !Array.isArray(inst) && 'ref' in inst && inst.ref === 'ext' && typeof inst.id === 'string') n.instance = inst.id
        doc.nodes.push(n)
        target = { node: n, sceneProps: this.keepScene3d && doc.kind === 'scene', propCount: 0 }
      } else if (tag === 'resource') {
        doc.resourceSectionType = doc.resourceType
        if (doc.kind === 'resource' && doc.scriptClass === SETTINGS_CLASS) target = { settingsOf: doc }
        else if (doc.kind === 'resource' && (MATERIAL_RESOURCE_TYPES.has(doc.resourceType ?? '') || SCENE_RESOURCE_TYPES.has(doc.resourceType ?? '')))
          target = { resourcePropsOf: doc, count: 0 }
        else if (doc.kind === 'resource' && doc.resourceType === 'SpriteFrames') target = { spriteFramesOf: doc }
      }
      this.body(doc, codeSection, subIndex, target)
    }
    if (first) this.fail('empty file')
    return doc
  }

  /** `key = value` lines up to the next section header. Values are consumed; see `property`. */
  body(doc: GodotDoc, codeSection: boolean, subIndex: number, target: KeepTarget): void {
    const s = this.s
    for (;;) {
      this.ws()
      if (this.i >= s.length || s[this.i] === '[') return
      let key: string
      if (s[this.i] === '"') key = this.string(true)
      else {
        const start = this.i
        while (this.i < s.length && s[this.i] !== '=' && s[this.i] !== '\n') this.i++
        key = s.slice(start, this.i).trim()
        if (key === '') this.fail('expected a property name')
      }
      this.ws()
      if (s[this.i] !== '=') this.fail('expected "=" after property name')
      this.i++
      this.property(codeSection ? null : target, key)
      const keptEmbeddedShader = target !== null && 'embeddedShaderOf' in target && key === 'code'
      if (!codeSection && !keptEmbeddedShader && CODE_KEYS.has(key)) {
        doc.embeddedCodeSkipped++
        if (subIndex >= 0) doc.subResources[subIndex].skippedCode = true
      }
    }
  }

  attrs(): Attrs {
    const out: Attrs = Object.create(null) as Attrs
    const s = this.s
    for (;;) {
      this.ws()
      if (s[this.i] === ']') {
        this.i++
        return out
      }
      const name = this.match(ATTR)
      if (name === null) this.fail('expected an attribute name or "]"')
      this.ws()
      if (s[this.i] !== '=') this.fail('expected "=" after attribute name')
      this.i++
      out[name] = this.value(0, true)
    }
  }
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_TABLE = new Int8Array(128).fill(-1)
for (let i = 0; i < B64_ALPHABET.length; i++) B64_TABLE[B64_ALPHABET.charCodeAt(i)] = i

/** Clean-room bounded base64 decoder returning byte values (0..255). Returns null on invalid chars or cap overflow. */
function decodeBase64Bounded(b64: string, maxBytes: number): number[] | null {
  const out: number[] = []
  let acc = 0
  let bits = 0
  for (let i = 0; i < b64.length; i++) {
    const ch = b64.charCodeAt(i)
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) continue
    if (ch === 61) break // '=' padding
    const val = ch < 128 ? B64_TABLE[ch]! : -1
    if (val < 0) return null
    acc = (acc << 6) | val
    bits += 6
    if (bits >= 8) {
      bits -= 8
      if (out.length >= maxBytes) return out
      out.push((acc >> bits) & 0xff)
    }
  }
  return out
}

/** A coarse class for an offending character, so error reasons never echo file content. */
function charClass(c: string): string {
  if (/[A-Za-z]/.test(c)) return 'letter'
  if (/[0-9]/.test(c)) return 'digit'
  if (c.charCodeAt(0) < 0x20) return 'control'
  if (c.charCodeAt(0) < 0x80) return 'punctuation'
  return 'non-ASCII'
}

function text(v: GodotValue | undefined): string | undefined {
  if (typeof v === 'string') return v
  if (typeof v === 'number') return String(v)
  return undefined
}

/** Parses a .tscn/.tres text. Throws EngineParseError and nothing else. */
export function parseGodotText(input: string, opts: ParseGodotOptions = {}): GodotDoc {
  try {
    const src = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
    assertTextWithinLimits('godot', src, false) // the reader is linear, so long lines (big packed arrays) are harmless
    return new Parser(src, opts).run()
  } catch (e) {
    if (e instanceof EngineParseError) throw e
    throw new EngineParseError('godot', 'could not be parsed')
  }
}
