/**
 * Clean-room Godot 4 Shading Language (.gdshader / .gdshaderinc) lexer and structural parser.
 * Pure TypeScript, linear time, zero external dependencies, strict size/token/depth limits.
 * Extracts shader_type, render_mode, #include paths, uniforms (type, hints, range, default),
 * entry points, and static preview compatibility notes. Never echoes source text in errors.
 */
import { EngineParseError } from '../errors'
import { capText } from '../limits'

export const SHADER_LIMITS = {
  maxBytes: 256 * 1024,
  maxTotalIncludeBytes: 256 * 1024,
  maxIncludeDepth: 8,
  maxTokens: 50_000,
  maxDepth: 64,
  maxUniforms: 256,
  maxIncludes: 32,
  maxRenderModes: 64,
  maxLoopIterations: 1024,
} as const

export type GodotShaderType = 'spatial' | 'canvas_item' | 'sky' | 'particles' | 'fog' | 'unknown'

export interface GodotShaderUniform {
  name: string
  type: string
  qualifier?: 'global' | 'instance'
  hints: string[]
  range?: { min: number; max: number; step?: number }
  defaultValue?: boolean | number | number[]
}

export interface GodotShaderSummary {
  isInclude: boolean
  shaderType: GodotShaderType
  renderModes: string[]
  includes: string[]
  uniforms: GodotShaderUniform[]
  entryPoints: string[]
  usesTime: boolean
  usesScreenTexture: boolean
  compatibility: 'full' | 'partial' | 'unsupported'
  compatibilityNotes: string[]
  truncated?: true
}

export type ShaderTokenKind = 'ident' | 'number' | 'string' | 'punct' | 'preproc'

export interface ShaderToken {
  kind: ShaderTokenKind
  text: string
  start: number
  end: number
}

const KNOWN_SHADER_TYPES: ReadonlySet<string> = new Set(['spatial', 'canvas_item', 'sky', 'particles', 'fog'])
const ENTRY_POINTS: ReadonlySet<string> = new Set(['vertex', 'fragment', 'light', 'sky', 'start', 'process', 'fog'])
const UNIFORM_TYPES: ReadonlySet<string> = new Set([
  'bool', 'bvec2', 'bvec3', 'bvec4',
  'int', 'ivec2', 'ivec3', 'ivec4',
  'uint', 'uvec2', 'uvec3', 'uvec4',
  'float', 'vec2', 'vec3', 'vec4',
  'mat2', 'mat3', 'mat4',
  'sampler2D', 'isampler2D', 'usampler2D',
  'sampler2DArray', 'isampler2DArray', 'usampler2DArray',
  'sampler3D', 'isampler3D', 'usampler3D',
  'samplerCube', 'samplerCubeArray', 'samplerExternalOES',
])

const isIdentStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95
const isIdentPart = (c: number) => isIdentStart(c) || (c >= 48 && c <= 57)
const isDigit = (c: number) => c >= 48 && c <= 57

/** Linear-time tokenizer for Godot Shading Language (strips comments, keeps `#include` lines). */
export function tokenizeGodotShader(input: string): ShaderToken[] {
  const src = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  if (src.length > SHADER_LIMITS.maxBytes) throw new EngineParseError('godot', 'shader file is too large')
  const tokens: ShaderToken[] = []
  let i = 0
  const n = src.length

  const push = (kind: ShaderTokenKind, start: number, end: number) => {
    if (tokens.length >= SHADER_LIMITS.maxTokens) throw new EngineParseError('godot', 'shader has too many tokens', start)
    tokens.push({ kind, text: src.slice(start, end), start, end })
  }

  while (i < n) {
    const c = src.charCodeAt(i)
    // Whitespace
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      i++
      continue
    }
    // Line comment //
    if (c === 47 && src.charCodeAt(i + 1) === 47) {
      i += 2
      while (i < n && src.charCodeAt(i) !== 10) i++
      continue
    }
    // Block comment /* ... */
    if (c === 47 && src.charCodeAt(i + 1) === 42) {
      i += 2
      while (i < n && !(src.charCodeAt(i) === 42 && src.charCodeAt(i + 1) === 47)) i++
      if (i >= n) throw new EngineParseError('godot', 'unterminated block comment', i)
      i += 2
      continue
    }
    // Preprocessor directive (#include, #define, #if, ...)
    if (c === 35) {
      const start = i
      while (i < n && src.charCodeAt(i) !== 10 && src.charCodeAt(i) !== 13) {
        if (src.charCodeAt(i) === 92 && (src.charCodeAt(i + 1) === 10 || (src.charCodeAt(i + 1) === 13 && src.charCodeAt(i + 2) === 10))) {
          i += src.charCodeAt(i + 1) === 13 ? 3 : 2
        } else {
          i++
        }
      }
      push('preproc', start, i)
      continue
    }
    // String literal "..."
    if (c === 34) {
      const start = i++
      while (i < n && src.charCodeAt(i) !== 34) {
        if (src.charCodeAt(i) === 92) i += 2
        else i++
      }
      if (i >= n) throw new EngineParseError('godot', 'unterminated string', start)
      i++
      push('string', start, i)
      continue
    }
    // Identifier
    if (isIdentStart(c)) {
      const start = i++
      while (i < n && isIdentPart(src.charCodeAt(i))) i++
      push('ident', start, i)
      continue
    }
    // Number (int, hex, float with optional scientific notation and f/u suffix)
    if (isDigit(c) || (c === 46 && isDigit(src.charCodeAt(i + 1)))) {
      const start = i
      if (c === 48 && (src.charCodeAt(i + 1) === 120 || src.charCodeAt(i + 1) === 88)) {
        i += 2
        while (i < n && /[0-9a-fA-F]/.test(src[i]!)) i++
      } else {
        while (i < n && isDigit(src.charCodeAt(i))) i++
        if (src.charCodeAt(i) === 46) {
          i++
          while (i < n && isDigit(src.charCodeAt(i))) i++
        }
        if (src.charCodeAt(i) === 101 || src.charCodeAt(i) === 69) {
          i++
          if (src.charCodeAt(i) === 43 || src.charCodeAt(i) === 45) i++
          while (i < n && isDigit(src.charCodeAt(i))) i++
        }
      }
      if (src.charCodeAt(i) === 102 || src.charCodeAt(i) === 70 || src.charCodeAt(i) === 117 || src.charCodeAt(i) === 85) i++
      push('number', start, i)
      continue
    }
    // Multi-char operators or single punct
    const two = src.slice(i, i + 2)
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||' || two === '++' || two === '--' || two === '+=' || two === '-=' || two === '*=' || two === '/=' || two === '<<' || two === '>>') {
      push('punct', i, i + 2)
      i += 2
    } else {
      push('punct', i, i + 1)
      i++
    }
  }

  return tokens
}

function parseNumberLiteral(tokens: ShaderToken[], idx: number): { value: number; next: number } | null {
  let sign = 1
  let k = idx
  if (tokens[k]?.text === '-') {
    sign = -1
    k++
  } else if (tokens[k]?.text === '+') {
    k++
  }
  const t = tokens[k]
  if (!t || t.kind !== 'number') return null
  const cleaned = t.text.replace(/[fFuU]$/, '')
  const v = Number(cleaned)
  if (!Number.isFinite(v)) return null
  return { value: sign * v, next: k + 1 }
}

function parseUniformDefault(tokens: ShaderToken[], start: number, end: number): boolean | number | number[] | undefined {
  if (start >= end) return undefined
  const first = tokens[start]!
  if (first.kind === 'ident' && (first.text === 'true' || first.text === 'false')) {
    return first.text === 'true'
  }
  const scalar = parseNumberLiteral(tokens, start)
  if (scalar && scalar.next === end) return scalar.value
  // Vector/color constructor: vec4(1.0, 0.5, 0.2, 1.0) or vec4(1.0)
  if (first.kind === 'ident' && /^(?:vec|ivec|uvec|bvec)[234]$/.test(first.text) && tokens[start + 1]?.text === '(') {
    const dim = Number(first.text.slice(-1))
    const vals: number[] = []
    let k = start + 2
    while (k < end && tokens[k]?.text !== ')') {
      const n = parseNumberLiteral(tokens, k)
      if (n) {
        vals.push(n.value)
        k = n.next
      } else if (tokens[k]?.text === 'true' || tokens[k]?.text === 'false') {
        vals.push(tokens[k]!.text === 'true' ? 1 : 0)
        k++
      } else {
        return undefined
      }
      if (tokens[k]?.text === ',') k++
    }
    if (vals.length === 1) return Array.from({ length: dim }, () => vals[0]!)
    if (vals.length === dim) return vals
  }
  return undefined
}

const INCLUDE_RE = /^#\s*include\s+"([^"\r\n]+)"/

/** Parses a Godot 4 `.gdshader` or `.gdshaderinc` file into a structured summary. Throws EngineParseError on bad input. */
export function parseGodotShader(input: string, opts: { isInclude?: boolean } = {}): GodotShaderSummary {
  const isInclude = opts.isInclude === true
  const tokens = tokenizeGodotShader(input)

  let shaderType: GodotShaderType = 'unknown'
  const renderModes: string[] = []
  const renderModeSet = new Set<string>()
  const includes: string[] = []
  const uniforms: GodotShaderUniform[] = []
  const entryPoints = new Set<string>()
  let usesTime = false
  let usesScreenTexture = false
  let usesDepthTexture = false
  let usesNormalRoughnessTexture = false
  let usesSampler3D = false
  let usesGlobalUniform = false
  let truncated = false

  let depth = 0
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!
    if (t.kind === 'punct') {
      if (t.text === '{' || t.text === '(' || t.text === '[') {
        if (++depth > SHADER_LIMITS.maxDepth) throw new EngineParseError('godot', 'shader nesting is too deep', t.start)
      } else if (t.text === '}' || t.text === ')' || t.text === ']') {
        depth = Math.max(0, depth - 1)
      }
      continue
    }

    if (t.kind === 'preproc') {
      const m = INCLUDE_RE.exec(t.text.trim())
      if (m) {
        if (includes.length < SHADER_LIMITS.maxIncludes) includes.push(capText(m[1]!))
        else truncated = true
      }
      continue
    }

    if (t.kind === 'ident' && t.text === 'TIME') usesTime = true

    if (depth !== 0 || t.kind !== 'ident') continue

    // shader_type <kind>;
    if (t.text === 'shader_type' && tokens[i + 1]?.kind === 'ident') {
      const st = tokens[i + 1]!.text
      shaderType = KNOWN_SHADER_TYPES.has(st) ? (st as GodotShaderType) : 'unknown'
      while (i < tokens.length && tokens[i]!.text !== ';') i++
      continue
    }

    // render_mode a, b, c;
    if (t.text === 'render_mode') {
      i++
      while (i < tokens.length && tokens[i]!.text !== ';') {
        const mt = tokens[i]!
        if (mt.kind === 'ident' && !renderModeSet.has(mt.text)) {
          if (renderModes.length < SHADER_LIMITS.maxRenderModes) {
            renderModeSet.add(mt.text)
            renderModes.push(capText(mt.text))
          } else {
            truncated = true
          }
        }
        i++
      }
      continue
    }

    // [global | instance] uniform [lowp|mediump|highp] <type> <name> [: hints] [= default];
    if (t.text === 'uniform' || ((t.text === 'global' || t.text === 'instance') && tokens[i + 1]?.text === 'uniform')) {
      let qualifier: 'global' | 'instance' | undefined
      if (t.text === 'global' || t.text === 'instance') {
        qualifier = t.text
        if (qualifier === 'global') usesGlobalUniform = true
        i++
      }
      i++ // skip 'uniform'
      // Optional precision qualifier
      if (tokens[i]?.kind === 'ident' && (tokens[i]!.text === 'lowp' || tokens[i]!.text === 'mediump' || tokens[i]!.text === 'highp')) {
        i++
      }
      const typeTok = tokens[i]
      const nameTok = tokens[i + 1]
      if (!typeTok || typeTok.kind !== 'ident' || !nameTok || nameTok.kind !== 'ident') continue
      const uType = UNIFORM_TYPES.has(typeTok.text) ? typeTok.text : capText(typeTok.text)
      if (uType.includes('3D') || uType.includes('Array')) usesSampler3D = true
      const uName = capText(nameTok.text)
      i += 2
      // Skip optional array size `[N]`
      if (tokens[i]?.text === '[') {
        while (i < tokens.length && tokens[i]!.text !== ']') i++
        i++
      }

      const hints: string[] = []
      let range: GodotShaderUniform['range']
      if (tokens[i]?.text === ':') {
        i++
        while (i < tokens.length && tokens[i]!.text !== '=' && tokens[i]!.text !== ';') {
          const h = tokens[i]!
          if (h.kind === 'ident') {
            if (h.text === 'hint_screen_texture') usesScreenTexture = true
            else if (h.text === 'hint_depth_texture') usesDepthTexture = true
            else if (h.text === 'hint_normal_roughness_texture') usesNormalRoughnessTexture = true
            hints.push(capText(h.text))
            if (h.text === 'hint_range' && tokens[i + 1]?.text === '(') {
              let k = i + 2
              const nums: number[] = []
              while (k < tokens.length && tokens[k]!.text !== ')') {
                const n = parseNumberLiteral(tokens, k)
                if (n) {
                  nums.push(n.value)
                  k = n.next
                } else {
                  k++
                }
                if (tokens[k]?.text === ',') k++
              }
              if (nums.length >= 2) {
                range = { min: nums[0]!, max: nums[1]!, ...(nums.length >= 3 && nums[2]! > 0 ? { step: nums[2]! } : {}) }
              }
              i = k
            } else if (tokens[i + 1]?.text === '(') {
              // Skip arguments of other hints
              let p = 0
              i++
              while (i < tokens.length) {
                if (tokens[i]!.text === '(') p++
                else if (tokens[i]!.text === ')') {
                  if (--p <= 0) break
                }
                i++
              }
            }
          }
          i++
        }
      }

      let defaultValue: GodotShaderUniform['defaultValue']
      if (tokens[i]?.text === '=') {
        const valStart = ++i
        let p = 0
        while (i < tokens.length && !(p === 0 && tokens[i]!.text === ';')) {
          if (tokens[i]!.text === '(' || tokens[i]!.text === '[' || tokens[i]!.text === '{') p++
          else if (tokens[i]!.text === ')' || tokens[i]!.text === ']' || tokens[i]!.text === '}') p = Math.max(0, p - 1)
          i++
        }
        defaultValue = parseUniformDefault(tokens, valStart, i)
      }

      if (uniforms.length < SHADER_LIMITS.maxUniforms) {
        uniforms.push({
          name: uName,
          type: uType,
          ...(qualifier ? { qualifier } : {}),
          hints,
          ...(range ? { range } : {}),
          ...(defaultValue !== undefined ? { defaultValue } : {}),
        })
      } else {
        truncated = true
      }
      continue
    }

    // Entry point: `void vertex() {` / `void fragment() {` / `void light() {` / `void sky() {`
    if (t.text === 'void' && tokens[i + 1]?.kind === 'ident' && ENTRY_POINTS.has(tokens[i + 1]!.text) && tokens[i + 2]?.text === '(') {
      entryPoints.add(tokens[i + 1]!.text)
    }
  }

  // Determine static preview compatibility
  const notes: string[] = []
  let compatibility: 'full' | 'partial' | 'unsupported' = 'full'

  if (isInclude) {
    compatibility = 'unsupported'
    notes.push('Shader include files (.gdshaderinc) are previewed through the shaders that include them.')
  } else if (shaderType === 'particles' || shaderType === 'fog' || shaderType === 'unknown') {
    compatibility = 'unsupported'
    notes.push(
      shaderType === 'unknown'
        ? 'Missing or unrecognised shader_type declaration.'
        : `Preview is not supported for ${shaderType} shaders.`,
    )
  } else {
    if (usesSampler3D) {
      compatibility = 'unsupported'
      notes.push('Uses 3D or array texture samplers not supported in the preview harness.')
    }
    if (usesDepthTexture) {
      if (compatibility === 'full') compatibility = 'partial'
      notes.push('Uses hint_depth_texture (approximated with a flat depth buffer in preview).')
    }
    if (usesNormalRoughnessTexture) {
      if (compatibility === 'full') compatibility = 'partial'
      notes.push('Uses hint_normal_roughness_texture (approximated in preview).')
    }
    if (usesScreenTexture) {
      if (compatibility === 'full') compatibility = 'partial'
      notes.push('Uses hint_screen_texture (bound to a synthetic backdrop in preview).')
    }
    if (entryPoints.has('light')) {
      if (compatibility === 'full') compatibility = 'partial'
      notes.push('Custom light() function is approximated with standard preview lighting.')
    }
    if (usesGlobalUniform) {
      if (compatibility === 'full') compatibility = 'partial'
      notes.push('Uses global uniform(s); project-wide globals default to zero in preview.')
    }
  }

  return {
    isInclude,
    shaderType,
    renderModes,
    includes,
    uniforms,
    entryPoints: [...entryPoints],
    usesTime,
    usesScreenTexture,
    compatibility,
    compatibilityNotes: notes,
    ...(truncated ? { truncated: true } : {}),
  }
}
