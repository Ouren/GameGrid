/**
 * Clean-room Godot 4 Shading Language -> WebGL2 (GLSL ES 3.00) transpiler.
 * Pure TypeScript, zero external dependencies, deterministic, bounded, and safe in Node or browsers.
 * Supports `spatial`, `canvas_item`, and `sky` shaders with `#include` expansion, varying routing,
 * render_mode extraction, and automatic GPU loop iteration guarding (TDR protection).
 */
import { EngineParseError } from '../errors'
import {
  parseGodotShader,
  SHADER_LIMITS,
  tokenizeGodotShader,
  type GodotShaderSummary,
  type GodotShaderType,
  type GodotShaderUniform,
  type ShaderToken,
} from './shaderParse'

export interface RenderState {
  unshaded: boolean
  cull: 'back' | 'front' | 'disabled'
  blend: 'mix' | 'add' | 'sub' | 'mul'
  depthDrawNever: boolean
  depthTestDisabled: boolean
  worldVertexCoords: boolean
  diffuseToon: boolean
  specularToon: boolean
  transparent: boolean
}

export interface TranspiledShader {
  ok: true
  shaderType: 'spatial' | 'canvas_item' | 'sky'
  vertexGlsl: string
  fragmentGlsl: string
  uniforms: GodotShaderUniform[]
  /** Uniform names annotated with `hint_screen_texture`. */
  screenTextureUniforms: string[]
  /** Uniform names annotated with `hint_depth_texture` or `hint_normal_roughness_texture`. */
  depthTextureUniforms: string[]
  renderState: RenderState
  usesTime: boolean
  warnings: string[]
}

export interface TranspileFailure {
  ok: false
  reason: string
  shaderType: GodotShaderType
  uniforms: GodotShaderUniform[]
  warnings: string[]
}

export type TranspileResult = TranspiledShader | TranspileFailure

export interface TranspileOptions {
  /** Pre-resolved `#include` raw paths -> UTF-8 source text. */
  includes?: Record<string, string>
  /** Max total loop iterations per function call (GPU TDR protection). Default 4096. */
  maxLoopIterations?: number
}

const INCLUDE_LINE_RE = /^#\s*include\s+"([^"\r\n]+)"/
const FRAG_ONLY_IDENTS = new Set([
  'discard', 'dFdx', 'dFdy', 'fwidth', 'dFdxCoarse', 'dFdxFine', 'dFdyCoarse', 'dFdyFine',
  'ALBEDO', 'ALPHA', 'ALPHA_SCISSOR_THRESHOLD', 'ALPHA_HASH_SCALE', 'ALPHA_ANTIALIASING_EDGE',
  'ALPHA_TEXTURE_COORDINATE', 'METALLIC', 'ROUGHNESS', 'SPECULAR',
  'EMISSION', 'AO', 'AO_LIGHT_AFFECT', 'RIM', 'RIM_TINT', 'CLEARCOAT', 'CLEARCOAT_ROUGHNESS',
  'BACKLIGHT', 'SSS_STRENGTH', 'SSS_TRANSMITTANCE_COLOR', 'SSS_TRANSMITTANCE_DEPTH', 'SSS_TRANSMITTANCE_BOOST',
  'ANISOTROPY', 'ANISOTROPY_FLOW', 'FOG', 'RADIANCE', 'IRRADIANCE', 'DEPTH',
  'NORMAL_MAP', 'NORMAL_MAP_DEPTH', 'FRAGCOORD', 'SCREEN_UV', 'SCREEN_PIXEL_SIZE',
  'TEXTURE', 'TEXTURE_PIXEL_SIZE', 'VIEW', 'FRONT_FACING', 'EYEDIR', 'SKY_COORDS', 'POINT_COORD',
])
const BUILTIN_PREDECLARED = new Set(['PI', 'TAU', 'E'])

/** Expands `#include "..."` directives with strict depth, cycle, once-per-shader, and total-byte caps. */
function expandIncludes(
  src: string,
  includes: Record<string, string>,
  warnings: string[],
  depth = 0,
  visiting: Set<string> = new Set(),
  expanded: Set<string> = new Set(),
  budget: { bytes: number } = { bytes: src.length },
): string {
  if (depth > SHADER_LIMITS.maxIncludeDepth) {
    throw new EngineParseError('godot', 'shader #include nesting is too deep')
  }
  const lines = src.replace(/^\uFEFF/, '').split(/\r?\n/)
  const out: string[] = []
  for (const line of lines) {
    const m = INCLUDE_LINE_RE.exec(line.trim())
    if (!m) {
      out.push(line)
      continue
    }
    const rawPath = m[1]!
    if (visiting.has(rawPath)) {
      warnings.push(`Skipped cyclic #include "${rawPath}".`)
      continue
    }
    if (expanded.has(rawPath)) {
      continue
    }
    const body = includes[rawPath]
    if (body === undefined) {
      warnings.push(`Missing #include "${rawPath}".`)
      continue
    }
    budget.bytes += body.length
    if (budget.bytes > SHADER_LIMITS.maxTotalIncludeBytes + SHADER_LIMITS.maxBytes) {
      throw new EngineParseError('godot', 'expanded shader exceeds size limit')
    }
    visiting.add(rawPath)
    expanded.add(rawPath)
    out.push(expandIncludes(body, includes, warnings, depth + 1, visiting, expanded, budget))
    visiting.delete(rawPath)
  }
  return out.join('\n')
}

/** Joins tokens back into GLSL text with minimal safe spacing. */
function joinTokens(tokens: ShaderToken[]): string {
  let out = ''
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i]!
    const prev = tokens[i - 1]
    if (prev) {
      const needSpace =
        (prev.kind === 'ident' || prev.kind === 'number') &&
        (cur.kind === 'ident' || cur.kind === 'number')
      const afterCommaOrKeyword = prev.text === ',' || prev.text === ';'
      if (needSpace || afterCommaOrKeyword) out += ' '
    }
    out += cur.text
    if (cur.text === ';' || cur.text === '{' || cur.text === '}') out += '\n'
  }
  return out
}

/** Finds matching closing delimiter `)` or `}` starting from the opening token at `openIdx`. */
function findMatching(tokens: ShaderToken[], openIdx: number): number {
  const open = tokens[openIdx]!.text
  const close = open === '(' ? ')' : open === '{' ? '}' : ']'
  let depth = 0
  for (let i = openIdx; i < tokens.length; i++) {
    if (tokens[i]!.text === open) depth++
    else if (tokens[i]!.text === close) {
      if (--depth === 0) return i
    }
  }
  throw new EngineParseError('godot', 'unterminated block in shader', tokens[openIdx]!.start)
}

/** Injects a GPU loop-iteration guard inside every `for`, `while`, and `do` loop body. */
function guardLoops(tokens: ShaderToken[], maxIter: number): { code: string; hadLoops: boolean } {
  let hadLoops = false
  const out: string[] = []
  let i = 0

  const emitRaw = (tok: ShaderToken, prev?: ShaderToken) => {
    if (prev) {
      const needSpace =
        (prev.kind === 'ident' || prev.kind === 'number') &&
        (tok.kind === 'ident' || tok.kind === 'number')
      if (needSpace || prev.text === ',') out.push(' ')
    }
    out.push(tok.text)
    if (tok.text === ';' || tok.text === '{' || tok.text === '}') out.push('\n')
  }

  while (i < tokens.length) {
    const t = tokens[i]!
    if (t.kind === 'ident' && (t.text === 'for' || t.text === 'while') && tokens[i + 1]?.text === '(') {
      const closeParen = findMatching(tokens, i + 1)
      const bodyStart = closeParen + 1
      // Tail of a `do { ... } while (cond);` statement: already guarded inside `do {`, never wrap `;`.
      if (t.text === 'while' && tokens[bodyStart]?.text === ';') {
        for (let k = i; k <= bodyStart; k++) emitRaw(tokens[k]!, k > i ? tokens[k - 1] : undefined)
        i = bodyStart + 1
        continue
      }
      hadLoops = true
      for (let k = i; k <= closeParen; k++) emitRaw(tokens[k]!, k > i ? tokens[k - 1] : undefined)
      if (tokens[bodyStart]?.text === '{') {
        out.push(` {\nif (++_gg_loop_guard > ${maxIter}) break;\n`)
        i = bodyStart + 1
      } else {
        // Single-statement loop body: wrap in guarded braces up to the terminating `;`
        out.push(` {\nif (++_gg_loop_guard > ${maxIter}) break;\n`)
        let k = bodyStart
        let p = 0
        while (k < tokens.length) {
          const bt = tokens[k]!
          if (bt.text === '(' || bt.text === '[' || bt.text === '{') p++
          else if (bt.text === ')' || bt.text === ']' || bt.text === '}') p = Math.max(0, p - 1)
          emitRaw(bt, k > bodyStart ? tokens[k - 1] : undefined)
          k++
          if (p === 0 && bt.text === ';') break
        }
        out.push('}\n')
        i = k
      }
      continue
    }
    if (t.kind === 'ident' && t.text === 'do' && tokens[i + 1]?.text === '{') {
      hadLoops = true
      out.push(`do {\nif (++_gg_loop_guard > ${maxIter}) break;\n`)
      i += 2
      continue
    }
    emitRaw(t, i > 0 ? tokens[i - 1] : undefined)
    i++
  }

  return { code: out.join(''), hadLoops }
}

interface ParsedStages {
  uniformDecls: string[]
  varyingVert: string[]
  varyingFrag: string[]
  sharedDecls: string[]
  fragOnlyDecls: string[]
  vertexBody: string | null
  fragmentBody: string | null
  skyBody: string | null
  writesAlpha: boolean
  writesNormalMap: boolean
  writesVertex: boolean
}

function parseShaderStages(tokens: ShaderToken[], maxIter: number): ParsedStages {
  const uniformDecls: string[] = []
  const varyingVert: string[] = []
  const varyingFrag: string[] = []
  const sharedDecls: string[] = []
  const fragOnlyDecls: string[] = []
  let vertexBody: string | null = null
  let fragmentBody: string | null = null
  let skyBody: string | null = null
  let writesAlpha = false
  let writesNormalMap = false
  let writesVertex = false

  let i = 0
  while (i < tokens.length) {
    const t = tokens[i]!
    if (t.kind === 'preproc') {
      // Drop preprocessor lines (includes already expanded; skip unsupported macros cleanly)
      i++
      continue
    }

    // shader_type ... ; | render_mode ... ; | group_uniforms ... ;
    if (t.kind === 'ident' && (t.text === 'shader_type' || t.text === 'render_mode' || t.text === 'group_uniforms')) {
      while (i < tokens.length && tokens[i]!.text !== ';') i++
      i++
      continue
    }

    // [global|instance] uniform ... ;
    if (t.kind === 'ident' && (t.text === 'uniform' || ((t.text === 'global' || t.text === 'instance') && tokens[i + 1]?.text === 'uniform'))) {
      if (t.text !== 'uniform') i++
      i++ // skip 'uniform'
      let prec = ''
      if (tokens[i]?.kind === 'ident' && (tokens[i]!.text === 'lowp' || tokens[i]!.text === 'mediump' || tokens[i]!.text === 'highp')) {
        prec = `${tokens[i]!.text} `
        i++
      }
      const typeTok = tokens[i]
      const nameTok = tokens[i + 1]
      let arrayPart = ''
      i += 2
      if (tokens[i]?.text === '[') {
        const close = findMatching(tokens, i)
        arrayPart = joinTokens(tokens.slice(i, close + 1)).trim()
        i = close + 1
      }
      while (i < tokens.length && tokens[i]!.text !== ';') i++
      i++ // skip ';'
      if (typeTok && nameTok) {
        uniformDecls.push(`uniform ${prec}${typeTok.text} ${nameTok.text}${arrayPart};`)
      }
      continue
    }

    // varying [flat|smooth] <type> <name> ;
    if (t.kind === 'ident' && t.text === 'varying') {
      i++
      let interp = ''
      if (tokens[i]?.kind === 'ident' && (tokens[i]!.text === 'flat' || tokens[i]!.text === 'smooth')) {
        interp = `${tokens[i]!.text} `
        i++
      }
      const restStart = i
      while (i < tokens.length && tokens[i]!.text !== ';') i++
      const decl = joinTokens(tokens.slice(restStart, i)).trim()
      i++ // ';'
      if (decl) {
        varyingVert.push(`${interp}out ${decl};`)
        varyingFrag.push(`${interp}in ${decl};`)
      }
      continue
    }

    // struct Name { ... } ;
    if (t.kind === 'ident' && t.text === 'struct') {
      const start = i
      while (i < tokens.length && tokens[i]!.text !== '{') i++
      if (i < tokens.length) {
        const close = findMatching(tokens, i)
        i = close + 1
        if (tokens[i]?.text === ';') i++
        sharedDecls.push(joinTokens(tokens.slice(start, i)))
      }
      continue
    }

    // Function or global const/variable declaration
    const start = i
    let sawBrace = false
    while (i < tokens.length && tokens[i]!.text !== ';' && tokens[i]!.text !== '{') i++
    if (i < tokens.length && tokens[i]!.text === '{') {
      sawBrace = true
      const close = findMatching(tokens, i)
      const header = tokens.slice(start, i)
      const bodyTokens = tokens.slice(i + 1, close)
      i = close + 1

      // Entry point?
      if (header.length >= 4 && header[0]!.text === 'void' && header[2]!.text === '(' && header[header.length - 1]!.text === ')') {
        const fnName = header[1]!.text
        if (fnName === 'vertex' || fnName === 'fragment' || fnName === 'sky' || fnName === 'light') {
          if (fnName === 'light') continue // approximated by harness
          const guarded = guardLoops(bodyTokens, maxIter)
          const bodyCode = `${guarded.hadLoops ? 'int _gg_loop_guard = 0;\n' : ''}${guarded.code}`
          if (fnName === 'vertex') {
            vertexBody = bodyCode
            if (bodyTokens.some((bt) => bt.kind === 'ident' && bt.text === 'VERTEX')) writesVertex = true
          } else if (fnName === 'fragment') {
            fragmentBody = bodyCode
            for (let k = 0; k < bodyTokens.length; k++) {
              const bt = bodyTokens[k]!
              if (bt.kind === 'ident' && bt.text === 'ALPHA' && bodyTokens[k + 1]?.text?.includes('=')) writesAlpha = true
              if (bt.kind === 'ident' && bt.text === 'NORMAL_MAP' && bodyTokens[k + 1]?.text === '=') writesNormalMap = true
            }
          } else if (fnName === 'sky') {
            skyBody = bodyCode
          }
          continue
        }
      }

      // Helper function
      const guarded = guardLoops(bodyTokens, maxIter)
      const fnText = `${joinTokens(header).trim()} {\n${guarded.hadLoops ? 'int _gg_loop_guard = 0;\n' : ''}${guarded.code}\n}`
      const usesFragOnly = bodyTokens.some((bt) => bt.kind === 'ident' && FRAG_ONLY_IDENTS.has(bt.text))
      if (usesFragOnly) fragOnlyDecls.push(fnText)
      else sharedDecls.push(fnText)
      continue
    }

    if (!sawBrace) {
      const end = i < tokens.length ? i + 1 : i
      const stmt = tokens.slice(start, end)
      i = end
      // Skip re-declarations of PI/TAU/E that we already define as constants
      if (stmt.some((st) => st.kind === 'ident' && BUILTIN_PREDECLARED.has(st.text) && stmt[0]?.text === 'const')) continue
      if (stmt.length > 0) sharedDecls.push(joinTokens(stmt))
    }
  }

  return {
    uniformDecls,
    varyingVert,
    varyingFrag,
    sharedDecls,
    fragOnlyDecls,
    vertexBody,
    fragmentBody,
    skyBody,
    writesAlpha,
    writesNormalMap,
    writesVertex,
  }
}

function renderStateOf(summary: GodotShaderSummary, writesAlpha: boolean): RenderState {
  const m = new Set(summary.renderModes)
  const blend: RenderState['blend'] = m.has('blend_add')
    ? 'add'
    : m.has('blend_sub')
      ? 'sub'
      : m.has('blend_mul')
        ? 'mul'
        : 'mix'
  const cull: RenderState['cull'] = m.has('cull_disabled') ? 'disabled' : m.has('cull_front') ? 'front' : 'back'
  return {
    unshaded: m.has('unshaded'),
    cull,
    blend,
    depthDrawNever: m.has('depth_draw_never'),
    depthTestDisabled: m.has('depth_test_disabled'),
    worldVertexCoords: m.has('world_vertex_coords'),
    diffuseToon: m.has('diffuse_toon'),
    specularToon: m.has('specular_toon'),
    transparent: writesAlpha || blend !== 'mix' || summary.shaderType === 'canvas_item',
  }
}

const COMMON_CONSTS = `
#define PI 3.14159265359
#define TAU 6.28318530718
#define E 2.71828182846
`

function buildCanvasItemShaders(stages: ParsedStages): { vertexGlsl: string; fragmentGlsl: string } {
  const uBlock = stages.uniformDecls.join('\n')
  const shared = stages.sharedDecls.join('\n')
  const fragHelpers = stages.fragOnlyDecls.join('\n')
  const vOut = stages.varyingVert.join('\n')
  const vIn = stages.varyingFrag.join('\n')

  const vertexGlsl = `
precision highp float;
precision highp int;
${COMMON_CONSTS}
in vec3 position;
in vec2 uv;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float TIME;
uniform vec2 _ggResolution;
uniform vec2 TEXTURE_PIXEL_SIZE;
uniform vec2 SCREEN_PIXEL_SIZE;
${uBlock}
out vec2 _ggUv;
out vec4 _ggColor;
${vOut}
${shared}
void main() {
  vec2 VERTEX = position.xy * 128.0;
  vec2 UV = uv;
  vec4 COLOR = vec4(1.0);
  int INSTANCE_ID = 0;
  int VERTEX_ID = gl_VertexID;
  vec4 INSTANCE_CUSTOM = vec4(0.0);
  float POINT_SIZE = 1.0;
  vec2 VIEWPORT_SIZE = max(_ggResolution, vec2(1.0));
  bool AT_LIGHT_PASS = false;
  mat4 MODEL_MATRIX = modelMatrix;
  mat4 CANVAS_MATRIX = viewMatrix;
  mat4 SCREEN_MATRIX = projectionMatrix;
  ${stages.vertexBody ?? ''}
  _ggUv = UV;
  _ggColor = COLOR;
  gl_PointSize = POINT_SIZE;
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(VERTEX / 128.0, position.z, 1.0);
}
`

  const fragmentGlsl = `
precision highp float;
precision highp int;
${COMMON_CONSTS}
uniform float TIME;
uniform sampler2D TEXTURE;
uniform vec2 TEXTURE_PIXEL_SIZE;
uniform vec2 SCREEN_PIXEL_SIZE;
uniform vec2 _ggResolution;
${uBlock}
in vec2 _ggUv;
in vec4 _ggColor;
${vIn}
out vec4 _ggFragColor;
${shared}
${fragHelpers}
void main() {
  vec2 UV = _ggUv;
  vec4 FRAGCOORD = gl_FragCoord;
  vec2 SCREEN_UV = clamp(gl_FragCoord.xy / max(_ggResolution, vec2(1.0)), 0.0, 1.0);
  vec2 POINT_COORD = vec2(0.5);
  bool AT_LIGHT_PASS = false;
  vec4 COLOR = texture(TEXTURE, UV) * _ggColor;
  ${stages.fragmentBody ?? ''}
  _ggFragColor = COLOR;
}
`
  return { vertexGlsl, fragmentGlsl }
}

function buildSpatialShaders(stages: ParsedStages, state: RenderState): { vertexGlsl: string; fragmentGlsl: string } {
  const uBlock = stages.uniformDecls.join('\n')
  const shared = stages.sharedDecls.join('\n')
  const fragHelpers = stages.fragOnlyDecls.join('\n')
  const vOut = stages.varyingVert.join('\n')
  const vIn = stages.varyingFrag.join('\n')

  const vertexGlsl = `
precision highp float;
precision highp int;
${COMMON_CONSTS}
in vec3 position;
in vec3 normal;
in vec2 uv;
in vec4 tangent;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform mat3 normalMatrix;
uniform vec3 cameraPosition;
uniform float TIME;
uniform vec2 _ggResolution;
${uBlock}
out vec2 _ggUv;
out vec2 _ggUv2;
out vec4 _ggColor;
out vec3 _ggNormalView;
out vec3 _ggTangentView;
out vec3 _ggBinormalView;
out vec3 _ggViewPos;
out vec3 _ggWorldPos;
${vOut}
${shared}
void main() {
  vec3 VERTEX = position;
  vec3 NORMAL = normal;
  vec3 TANGENT = length(tangent.xyz) > 0.001 ? tangent.xyz : normalize(cross(abs(normal.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), normal));
  vec3 BINORMAL = normalize(cross(NORMAL, TANGENT)) * (tangent.w == 0.0 ? 1.0 : tangent.w);
  vec2 UV = uv;
  vec2 UV2 = uv;
  vec4 COLOR = vec4(1.0);
  int INSTANCE_ID = 0;
  int VERTEX_ID = gl_VertexID;
  vec4 INSTANCE_CUSTOM = vec4(0.0);
  float POINT_SIZE = 1.0;
  float ROUGHNESS = 1.0;
  vec3 EYE_OFFSET = vec3(0.0);
  int VIEW_INDEX = 0;
  const int VIEW_MONO_LEFT = 0;
  const int VIEW_RIGHT = 1;
  mat4 MODEL_MATRIX = modelMatrix;
  mat4 VIEW_MATRIX = viewMatrix;
  mat4 INV_VIEW_MATRIX = inverse(viewMatrix);
  mat4 MAIN_CAM_INV_VIEW_MATRIX = INV_VIEW_MATRIX;
  mat4 PROJECTION_MATRIX = projectionMatrix;
  mat4 INV_PROJECTION_MATRIX = inverse(projectionMatrix);
  mat4 MODELVIEW_MATRIX = modelViewMatrix;
  mat3 MODELVIEW_NORMAL_MATRIX = normalMatrix;
  vec3 CAMERA_POSITION_WORLD = cameraPosition;
  vec3 CAMERA_DIRECTION_WORLD = -INV_VIEW_MATRIX[2].xyz;
  vec3 NODE_POSITION_WORLD = modelMatrix[3].xyz;
  vec3 NODE_POSITION_VIEW = (VIEW_MATRIX * MODEL_MATRIX[3]).xyz;
  vec2 VIEWPORT_SIZE = max(_ggResolution, vec2(1.0));
  ${stages.vertexBody ?? ''}
  _ggUv = UV;
  _ggUv2 = UV2;
  _ggColor = COLOR;
  vec4 wp = ${state.worldVertexCoords ? 'vec4(VERTEX, 1.0)' : 'MODEL_MATRIX * vec4(VERTEX, 1.0)'};
  vec4 vp = ${state.worldVertexCoords ? 'VIEW_MATRIX * wp' : 'MODELVIEW_MATRIX * vec4(VERTEX, 1.0)'};
  _ggWorldPos = ${state.worldVertexCoords ? 'wp.xyz' : '(INV_VIEW_MATRIX * vp).xyz'};
  _ggViewPos = vp.xyz;
  _ggNormalView = normalize(MODELVIEW_NORMAL_MATRIX * NORMAL);
  _ggTangentView = normalize(MODELVIEW_NORMAL_MATRIX * TANGENT);
  _ggBinormalView = normalize(MODELVIEW_NORMAL_MATRIX * BINORMAL);
  gl_PointSize = POINT_SIZE;
  gl_Position = PROJECTION_MATRIX * vp;
}
`

  const shadingBlock = state.unshaded
    ? `
  vec3 finalRgb = ALBEDO + EMISSION;
`
    : `
  vec3 N = normalize(NORMAL);
  vec3 V = normalize(VIEW);
  vec3 L = normalize(_ggLightDirView);
  vec3 H = normalize(L + V);
  float NdotL = max(dot(N, L), 0.0);
  float NdotV = max(dot(N, V), 0.001);
  float NdotH = max(dot(N, H), 0.0);
  float VdotH = max(dot(V, H), 0.0);

  float rough = clamp(ROUGHNESS, 0.045, 1.0);
  float metal = clamp(METALLIC, 0.0, 1.0);
  vec3 F0 = mix(vec3(0.04 * SPECULAR * 2.0), ALBEDO, metal);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - VdotH, 5.0);

  float a = rough * rough;
  float a2 = a * a;
  float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
  float D = a2 / max(PI * denom * denom, 0.0001);
  float k = (rough + 1.0) * (rough + 1.0) / 8.0;
  float G = (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));
  vec3 specTerm = (D * G * F) / max(4.0 * NdotV * NdotL, 0.001);
  ${state.specularToon ? 'specTerm = smoothstep(0.15, 0.25, length(specTerm)) * F0;' : ''}

  vec3 kD = (1.0 - F) * (1.0 - metal);
  float diffFactor = ${state.diffuseToon ? 'smoothstep(0.05, 0.12, NdotL)' : 'NdotL'};
  vec3 direct = (kD * ALBEDO / PI + specTerm) * _ggLightColor * _ggLightIntensity * diffFactor;

  // Hemisphere ambient + procedural studio reflection approximation
  vec3 worldN = normalize((INV_VIEW_MATRIX * vec4(N, 0.0)).xyz);
  float hemi = worldN.y * 0.5 + 0.5;
  vec3 envDiff = mix(_ggAmbientGround, _ggAmbientSky, hemi) * _ggEnvIntensity;
  vec3 R = reflect(-V, N);
  vec3 worldR = normalize((INV_VIEW_MATRIX * vec4(R, 0.0)).xyz);
  float envSpecBand = smoothstep(-0.2, 0.85, worldR.y);
  vec3 envSpec = mix(_ggAmbientGround, _ggAmbientSky * 1.6, envSpecBand) * _ggEnvIntensity * (1.0 - rough * 0.75);
  vec3 Fenv = F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(1.0 - NdotV, 5.0);
  vec3 ambient = (kD * ALBEDO * envDiff + envSpec * Fenv) * clamp(AO, 0.0, 1.0);

  // Optional clearcoat and rim terms
  vec3 extra = vec3(0.0);
  if (CLEARCOAT > 0.001) {
    float ccRough = clamp(CLEARCOAT_ROUGHNESS, 0.04, 1.0);
    float ccA = ccRough * ccRough;
    float ccA2 = ccA * ccA;
    float ccDen = NdotH * NdotH * (ccA2 - 1.0) + 1.0;
    float ccSpec = (ccA2 / max(PI * ccDen * ccDen, 0.0001)) * 0.25 * NdotL;
    extra += vec3(ccSpec) * CLEARCOAT * _ggLightColor * _ggLightIntensity;
  }
  if (RIM > 0.001) {
    float rimAmt = pow(1.0 - NdotV, 3.0) * RIM;
    extra += mix(vec3(1.0), ALBEDO, clamp(RIM_TINT, 0.0, 1.0)) * rimAmt * _ggLightColor * 0.5;
  }

  vec3 finalRgb = direct + ambient + extra + EMISSION;
`

  const fragmentGlsl = `
precision highp float;
precision highp int;
${COMMON_CONSTS}
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 cameraPosition;
uniform float TIME;
uniform vec2 _ggResolution;
uniform vec3 _ggLightDirView;
uniform vec3 _ggLightColor;
uniform float _ggLightIntensity;
uniform vec3 _ggAmbientSky;
uniform vec3 _ggAmbientGround;
uniform float _ggEnvIntensity;
uniform float _ggExposure;
${uBlock}
in vec2 _ggUv;
in vec2 _ggUv2;
in vec4 _ggColor;
in vec3 _ggNormalView;
in vec3 _ggTangentView;
in vec3 _ggBinormalView;
in vec3 _ggViewPos;
in vec3 _ggWorldPos;
${vIn}
out vec4 _ggFragColor;
${shared}
${fragHelpers}
void main() {
  mat4 MODEL_MATRIX = modelMatrix;
  mat4 VIEW_MATRIX = viewMatrix;
  mat4 INV_VIEW_MATRIX = inverse(viewMatrix);
  mat4 MAIN_CAM_INV_VIEW_MATRIX = INV_VIEW_MATRIX;
  mat4 PROJECTION_MATRIX = projectionMatrix;
  mat4 INV_PROJECTION_MATRIX = inverse(projectionMatrix);
  vec3 CAMERA_POSITION_WORLD = cameraPosition;
  vec3 CAMERA_DIRECTION_WORLD = -INV_VIEW_MATRIX[2].xyz;
  vec3 NODE_POSITION_WORLD = modelMatrix[3].xyz;
  vec3 NODE_POSITION_VIEW = (VIEW_MATRIX * MODEL_MATRIX[3]).xyz;
  vec3 EYE_OFFSET = vec3(0.0);
  int VIEW_INDEX = 0;
  const int VIEW_MONO_LEFT = 0;
  const int VIEW_RIGHT = 1;
  vec2 UV = _ggUv;
  vec2 UV2 = _ggUv2;
  vec4 COLOR = _ggColor;
  vec4 FRAGCOORD = gl_FragCoord;
  vec2 POINT_COORD = gl_PointCoord;
  vec2 SCREEN_UV = clamp(gl_FragCoord.xy / max(_ggResolution, vec2(1.0)), 0.0, 1.0);
  vec2 VIEWPORT_SIZE = max(_ggResolution, vec2(1.0));
  bool FRONT_FACING = gl_FrontFacing;
  vec3 NORMAL = normalize(_ggNormalView) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 TANGENT = normalize(_ggTangentView);
  vec3 BINORMAL = normalize(_ggBinormalView);
  vec3 VIEW = normalize(-_ggViewPos);
  vec3 VERTEX = _ggViewPos;

  vec3 ALBEDO = vec3(1.0);
  float ALPHA = 1.0;
  float ALPHA_SCISSOR_THRESHOLD = -1.0;
  float ALPHA_HASH_SCALE = 1.0;
  float ALPHA_ANTIALIASING_EDGE = 0.0;
  vec2 ALPHA_TEXTURE_COORDINATE = vec2(0.0);
  float METALLIC = 0.0;
  float ROUGHNESS = 1.0;
  float SPECULAR = 0.5;
  vec3 EMISSION = vec3(0.0);
  float AO = 1.0;
  float AO_LIGHT_AFFECT = 0.0;
  float RIM = 0.0;
  float RIM_TINT = 0.5;
  float CLEARCOAT = 0.0;
  float CLEARCOAT_ROUGHNESS = 0.5;
  vec3 BACKLIGHT = vec3(0.0);
  float SSS_STRENGTH = 0.0;
  vec4 SSS_TRANSMITTANCE_COLOR = vec4(0.0);
  float SSS_TRANSMITTANCE_DEPTH = 0.1;
  float SSS_TRANSMITTANCE_BOOST = 0.0;
  float ANISOTROPY = 0.0;
  vec2 ANISOTROPY_FLOW = vec2(1.0, 0.0);
  vec4 FOG = vec4(0.0);
  vec4 RADIANCE = vec4(0.0);
  vec4 IRRADIANCE = vec4(0.0);
  float DEPTH = gl_FragCoord.z;
  bool OUTPUT_IS_SRGB = false;
  float EXPOSURE = _ggExposure;
  vec3 NORMAL_MAP = vec3(0.5, 0.5, 1.0);
  float NORMAL_MAP_DEPTH = 1.0;

  ${stages.fragmentBody ?? ''}

  if (ALPHA_SCISSOR_THRESHOLD >= 0.0 && ALPHA < ALPHA_SCISSOR_THRESHOLD) {
    discard;
  }
  ${
    stages.writesNormalMap
      ? `
  vec3 _ggNm = NORMAL_MAP * 2.0 - 1.0;
  _ggNm.xy *= NORMAL_MAP_DEPTH;
  mat3 _ggTbn = mat3(normalize(TANGENT), normalize(BINORMAL), normalize(NORMAL));
  NORMAL = normalize(_ggTbn * normalize(_ggNm));
`
      : ''
  }
  ${shadingBlock}
  // ACES-like filmic curve + linear-to-sRGB encoding for RawShaderMaterial output
  vec3 exposed = max(finalRgb * _ggExposure, vec3(0.0));
  vec3 mapped = (exposed * (2.51 * exposed + 0.03)) / (exposed * (2.43 * exposed + 0.59) + 0.14);
  vec3 srgb = pow(clamp(mapped, 0.0, 1.0), vec3(1.0 / 2.2));
  _ggFragColor = vec4(srgb, clamp(ALPHA, 0.0, 1.0));
}
`
  return { vertexGlsl, fragmentGlsl }
}

function buildSkyShaders(stages: ParsedStages): { vertexGlsl: string; fragmentGlsl: string } {
  const uBlock = stages.uniformDecls.join('\n')
  const shared = stages.sharedDecls.join('\n')
  const fragHelpers = stages.fragOnlyDecls.join('\n')

  const vertexGlsl = `
precision highp float;
precision highp int;
in vec3 position;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
out vec3 _ggEyeDir;
void main() {
  _ggEyeDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`
  const fragmentGlsl = `
precision highp float;
precision highp int;
${COMMON_CONSTS}
uniform float TIME;
uniform vec3 LIGHT0_DIRECTION;
uniform vec3 LIGHT0_COLOR;
uniform float LIGHT0_ENERGY;
${uBlock}
in vec3 _ggEyeDir;
out vec4 _ggFragColor;
${shared}
${fragHelpers}
void main() {
  vec3 EYEDIR = normalize(_ggEyeDir);
  vec2 SKY_COORDS = vec2(atan(EYEDIR.x, -EYEDIR.z) / TAU + 0.5, acos(clamp(EYEDIR.y, -1.0, 1.0)) / PI);
  vec2 SCREEN_UV = SKY_COORDS;
  bool AT_CUBEMAP_PASS = false;
  bool AT_HALF_RES_PASS = false;
  bool AT_QUARTER_RES_PASS = false;
  vec3 COLOR = vec3(0.2, 0.3, 0.45);
  float ALPHA = 1.0;
  ${stages.skyBody ?? ''}
  vec3 srgb = pow(clamp(COLOR, 0.0, 1.0), vec3(1.0 / 2.2));
  _ggFragColor = vec4(srgb, clamp(ALPHA, 0.0, 1.0));
}
`
  return { vertexGlsl, fragmentGlsl }
}

/** Transpiles a Godot 4 `.gdshader` string (with optional pre-resolved `#include`s) into WebGL2 GLSL ES 3.00. */
export function transpileGodotShader(source: string, opts: TranspileOptions = {}): TranspileResult {
  const warnings: string[] = []
  let summary: GodotShaderSummary
  try {
    summary = parseGodotShader(source)
  } catch (e) {
    const reason = e instanceof EngineParseError ? e.reason : 'could not parse shader'
    return { ok: false, reason, shaderType: 'unknown', uniforms: [], warnings }
  }

  warnings.push(...summary.compatibilityNotes)
  if (summary.compatibility === 'unsupported') {
    return {
      ok: false,
      reason: summary.compatibilityNotes[0] ?? `Preview is not supported for ${summary.shaderType} shaders.`,
      shaderType: summary.shaderType,
      uniforms: summary.uniforms,
      warnings,
    }
  }

  const shaderType = summary.shaderType
  if (shaderType !== 'spatial' && shaderType !== 'canvas_item' && shaderType !== 'sky') {
    return {
      ok: false,
      reason: `Preview is not supported for ${shaderType} shaders.`,
      shaderType,
      uniforms: summary.uniforms,
      warnings,
    }
  }

  let expanded: string
  let tokens: ShaderToken[]
  try {
    expanded = expandIncludes(source, opts.includes ?? {}, warnings)
    tokens = tokenizeGodotShader(expanded)
  } catch (e) {
    const reason = e instanceof EngineParseError ? e.reason : 'could not expand shader'
    return { ok: false, reason, shaderType, uniforms: summary.uniforms, warnings }
  }

  // Re-parse expanded summary so uniforms/TIME declared inside `#include` files are picked up too!
  let fullSummary = summary
  try {
    fullSummary = parseGodotShader(expanded)
  } catch {
    // Keep original summary if expanded parse fails
  }

  let stages: ParsedStages
  try {
    stages = parseShaderStages(tokens, opts.maxLoopIterations ?? SHADER_LIMITS.maxLoopIterations * 4)
  } catch (e) {
    const reason = e instanceof EngineParseError ? e.reason : 'could not translate shader'
    return { ok: false, reason, shaderType, uniforms: fullSummary.uniforms, warnings }
  }

  const renderState = renderStateOf(fullSummary, stages.writesAlpha)
  const screenTextureUniforms = fullSummary.uniforms.filter((u) => u.hints.includes('hint_screen_texture')).map((u) => u.name)
  const depthTextureUniforms = fullSummary.uniforms
    .filter((u) => u.hints.includes('hint_depth_texture') || u.hints.includes('hint_normal_roughness_texture'))
    .map((u) => u.name)

  const glsl =
    shaderType === 'canvas_item'
      ? buildCanvasItemShaders(stages)
      : shaderType === 'sky'
        ? buildSkyShaders(stages)
        : buildSpatialShaders(stages, renderState)

  return {
    ok: true,
    shaderType,
    vertexGlsl: glsl.vertexGlsl,
    fragmentGlsl: glsl.fragmentGlsl,
    uniforms: fullSummary.uniforms,
    screenTextureUniforms,
    depthTextureUniforms,
    renderState,
    usesTime: fullSummary.usesTime,
    warnings: [...new Set(warnings)],
  }
}
