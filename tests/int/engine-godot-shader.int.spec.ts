import { describe, expect, it, vi } from 'vitest'

import { godotShaderAnalyzer } from '@/analysis/godotShader'
import type { FileDoc } from '@/analysis/types'
import { godotFacts } from '@/components/app/godotFactsView'
import { EngineParseError } from '@/engine/errors'
import { parseGodotShader, SHADER_LIMITS } from '@/engine/godot/shaderParse'
import { transpileGodotShader } from '@/engine/godot/shaderTranspile'
import { resolveRef, type FileAccess } from '@/storage/fileAccess'

function fakeAccess(files: Record<string, string>) {
  const ids = new Map(Object.keys(files).map((p, i) => [p, i + 1]))
  const docOf = (p: string) => ({ id: ids.get(p)!, relPath: p, name: p.split('/').pop()!, ext: p.split('.').pop()! }) as unknown as FileDoc
  const readBytes = vi.fn(async (id: string | number) => {
    const p = [...ids].find(([, v]) => v === id)![0]
    return new TextEncoder().encode(files[p])
  })
  const access = {
    readBytes,
    openRead: vi.fn(),
    resolveSibling: async (id: string | number, ref: string) => {
      const base = [...ids].find(([, v]) => v === id)![0]
      const rel = resolveRef(base, ref)
      return ids.has(rel) ? docOf(rel) : null
    },
  } as unknown as FileAccess
  return { access, readBytes, docOf, ids }
}

const CANVAS_SCROLL = `shader_type canvas_item;
render_mode blend_add, unshaded;

uniform vec4 tint : source_color = vec4(0.2, 0.8, 1.0, 1.0);
uniform float scroll_speed : hint_range(0.0, 2.0, 0.05) = 0.3;

void fragment() {
  vec2 uv = UV + vec2(TIME * scroll_speed, 0.0);
  COLOR = texture(TEXTURE, uv) * tint;
}
`

const SPATIAL_RIM = `shader_type spatial;
render_mode cull_disabled;

#include "res://shaders/common.gdshaderinc"

uniform vec4 base_color : source_color = vec4(0.2, 0.5, 1.0, 1.0);
uniform vec3 rim_color : source_color = vec3(0.6, 0.8, 1.0);
uniform float rim_power : hint_range(0.5, 8.0) = 3.0;
varying float v_height;

void vertex() {
  v_height = VERTEX.y;
}

void fragment() {
  ALBEDO = base_color.rgb;
  float rim = fresnel(NORMAL, VIEW, rim_power);
  EMISSION = rim_color * rim;
}
`

const COMMON_INC = `
float fresnel(vec3 n, vec3 v, float power) {
  return pow(1.0 - clamp(dot(n, v), 0.0, 1.0), power);
}
`

const SKY_SHADER = `shader_type sky;
uniform vec3 top_col : source_color = vec3(0.1, 0.2, 0.5);
void sky() {
  COLOR = mix(vec3(0.7, 0.8, 0.9), top_col, clamp(EYEDIR.y, 0.0, 1.0));
}
`

describe('parseGodotShader', () => {
  it('parses canvas_item shader type, render modes, uniforms, ranges, defaults and TIME usage', () => {
    const s = parseGodotShader(CANVAS_SCROLL)
    expect(s.shaderType).toBe('canvas_item')
    expect(s.renderModes).toEqual(['blend_add', 'unshaded'])
    expect(s.usesTime).toBe(true)
    expect(s.compatibility).toBe('full')
    expect(s.uniforms).toHaveLength(2)
    expect(s.uniforms[0]).toEqual({ name: 'tint', type: 'vec4', hints: ['source_color'], defaultValue: [0.2, 0.8, 1, 1] })
    expect(s.uniforms[1]).toEqual({ name: 'scroll_speed', type: 'float', hints: ['hint_range'], range: { min: 0, max: 2, step: 0.05 }, defaultValue: 0.3 })
  })

  it('extracts #include paths and marks unsupported shader types clearly', () => {
    const s = parseGodotShader(SPATIAL_RIM)
    expect(s.shaderType).toBe('spatial')
    expect(s.includes).toEqual(['res://shaders/common.gdshaderinc'])
    expect(s.entryPoints).toEqual(['vertex', 'fragment'])

    const particles = parseGodotShader('shader_type particles;\nvoid start() {}\n')
    expect(particles.shaderType).toBe('particles')
    expect(particles.compatibility).toBe('unsupported')

    const fog = parseGodotShader('shader_type fog;\nvoid fog() {}\n')
    expect(fog.shaderType).toBe('fog')
    expect(fog.compatibility).toBe('unsupported')

    const inc = parseGodotShader(COMMON_INC, { isInclude: true })
    expect(inc.isInclude).toBe(true)
    expect(inc.compatibility).toBe('unsupported')
  })

  it('detects screen/depth texture hints and marks partial compatibility', () => {
    const screen = parseGodotShader('shader_type canvas_item;\nuniform sampler2D st : hint_screen_texture;\nvoid fragment() { COLOR = texture(st, SCREEN_UV); }\n')
    expect(screen.usesScreenTexture).toBe(true)
    expect(screen.compatibility).toBe('partial')
  })
})

describe('transpileGodotShader', () => {
  it('transpiles canvas_item shaders to WebGL2 GLSL ES 3.00', () => {
    const r = transpileGodotShader(CANVAS_SCROLL)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.shaderType).toBe('canvas_item')
    expect(r.renderState.blend).toBe('add')
    expect(r.renderState.unshaded).toBe(true)
    expect(r.fragmentGlsl).toContain('uniform vec4 tint;')
    expect(r.fragmentGlsl).toContain('uniform float scroll_speed;')
    expect(r.fragmentGlsl).not.toContain('source_color')
    expect(r.fragmentGlsl).not.toContain('hint_range')
    expect(r.fragmentGlsl).toContain('out vec4 _ggFragColor;')
  })

  it('expands #include files, routes varyings, and builds spatial PBR harness', () => {
    const r = transpileGodotShader(SPATIAL_RIM, {
      includes: { 'res://shaders/common.gdshaderinc': COMMON_INC },
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.shaderType).toBe('spatial')
    expect(r.renderState.cull).toBe('disabled')
    expect(r.vertexGlsl).toContain('out float v_height;')
    expect(r.fragmentGlsl).toContain('in float v_height;')
    expect(r.fragmentGlsl).toContain('float fresnel(')
    expect(r.fragmentGlsl).toContain('ALBEDO')
    expect(r.fragmentGlsl).toContain('EMISSION')
  })

  it('transpiles sky shaders', () => {
    const r = transpileGodotShader(SKY_SHADER)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.shaderType).toBe('sky')
    expect(r.fragmentGlsl).toContain('vec3 EYEDIR')
  })

  it('guards while, for, and single-statement loops against GPU TDR hangs', () => {
    const loopy = `shader_type canvas_item;
void fragment() {
  float acc = 0.0;
  while (true) { acc += 0.01; }
  for (int i = 0; i < 999999; i++) acc += 0.01;
  do { acc += 0.01; } while (acc < 100.0);
  COLOR = vec4(acc);
}
`
    const r = transpileGodotShader(loopy, { maxLoopIterations: 256 })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.fragmentGlsl).toContain('int _gg_loop_guard = 0;')
    const guardMatches = r.fragmentGlsl.match(/if \(\+\+_gg_loop_guard > 256\) break;/g) ?? []
    expect(guardMatches.length).toBe(3)
  })

  it('handles cyclic #include safely without infinite recursion', () => {
    const a = 'shader_type canvas_item;\n#include "res://b.gdshaderinc"\nvoid fragment() { COLOR = vec4(1.0); }\n'
    const b = '#include "res://a.gdshaderinc"\n'
    const r = transpileGodotShader(a, { includes: { 'res://b.gdshaderinc': b, 'res://a.gdshaderinc': a } })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.warnings.some((w) => w.includes('cyclic'))).toBe(true)
  })

  it('expands transitive and diamond #includes once per shader without duplicating functions', () => {
    const main = `shader_type spatial;
#include "lib/a.gdshaderinc"
#include "lib/b.gdshaderinc"
void fragment() {
  ALBEDO = vec3(helper_a(UV.x) + helper_b(UV.y));
}
`
    const a = '#include "leaf.gdshaderinc"\nfloat helper_a(float x) { return leaf_fn(x) * 0.5; }\n'
    const b = '#include "leaf.gdshaderinc"\nfloat helper_b(float x) { return leaf_fn(x) * 0.25; }\n'
    const leaf = 'float leaf_fn(float x) { return x * x; }\n'
    const r = transpileGodotShader(main, {
      includes: {
        'lib/a.gdshaderinc': a,
        'lib/b.gdshaderinc': b,
        'leaf.gdshaderinc': leaf,
      },
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.warnings).toEqual([])
    expect(r.fragmentGlsl.match(/float leaf_fn\(/g)).toHaveLength(1)
    expect(r.fragmentGlsl).toContain('float helper_a(')
    expect(r.fragmentGlsl).toContain('float helper_b(')
  })

  it('declares spatial billboard, instance, and inverse projection built-ins and routes fragment-only helpers', () => {
    const spatial = `shader_type spatial;
uniform sampler2D depth_tex : hint_depth_texture;
void maybe_discard(float a) {
  if (a < 0.1) { discard; }
}
void vertex() {
  VERTEX.y += sin(TIME + float(INSTANCE_ID)) * 0.05;
  MODELVIEW_MATRIX = VIEW_MATRIX * mat4(
    MAIN_CAM_INV_VIEW_MATRIX[0],
    MAIN_CAM_INV_VIEW_MATRIX[1],
    MAIN_CAM_INV_VIEW_MATRIX[2],
    MODEL_MATRIX[3]);
  MODELVIEW_NORMAL_MATRIX = mat3(MODELVIEW_MATRIX);
}
void fragment() {
  float d = textureLod(depth_tex, SCREEN_UV, 0.0).r;
  vec4 view_pos = INV_PROJECTION_MATRIX * vec4(SCREEN_UV * 2.0 - 1.0, d, 1.0);
  view_pos.xyz /= view_pos.w;
  maybe_discard(abs(view_pos.z));
  ALBEDO = vec3(1.0);
}
`
    const r = transpileGodotShader(spatial)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.vertexGlsl).toContain('mat4 MAIN_CAM_INV_VIEW_MATRIX = INV_VIEW_MATRIX;')
    expect(r.vertexGlsl).toContain('mat3 MODELVIEW_NORMAL_MATRIX = normalMatrix;')
    expect(r.vertexGlsl).toContain('int INSTANCE_ID = 0;')
    expect(r.vertexGlsl).toContain('MODELVIEW_MATRIX * vec4(VERTEX, 1.0)')
    expect(r.vertexGlsl).toContain('MODELVIEW_NORMAL_MATRIX * NORMAL')
    expect(r.vertexGlsl).not.toContain('maybe_discard')
    expect(r.fragmentGlsl).toContain('mat4 INV_PROJECTION_MATRIX = inverse(projectionMatrix);')
    expect(r.fragmentGlsl).toContain('maybe_discard')
  })
})

describe('godotShaderAnalyzer', () => {
  it('analyzes .gdshader, emits include references, derived tags, and facts card without storing raw code', async () => {
    const { access, docOf } = fakeAccess({
      'project.godot': 'config_version=5\n',
      'shaders/rim.gdshader': SPATIAL_RIM,
      'shaders/common.gdshaderinc': COMMON_INC,
    })
    const res = await godotShaderAnalyzer.analyze({ file: docOf('shaders/rim.gdshader'), access })
    expect(res.tags).toEqual(['godot', 'godot-shader', 'shader:spatial'])
    expect(res.references).toEqual([{ kind: 'include', targetPath: 'shaders/common.gdshaderinc' }])
    expect(JSON.stringify(res.metadata)).not.toContain('void fragment()')

    const facts = godotFacts('godot-shader', res.metadata)
    expect(facts?.title).toBe('Godot shader')
    expect(facts?.rows.find((r) => r.label === 'Shader type')?.value).toBe('spatial')
    expect(facts?.subList?.heading).toBe('Uniforms')
    expect(facts?.subList?.items.find((u) => u.label === 'base_color')?.swatch).toBe('#3380ff')
  })

  it('drops path-traversal #include references safely', async () => {
    const hostile = 'shader_type spatial;\n#include "res://../../etc/passwd"\n#include "../../../secret.gdshaderinc"\nvoid fragment() {}\n'
    const { access, docOf } = fakeAccess({ 'project.godot': '', 'shaders/a.gdshader': hostile })
    const res = await godotShaderAnalyzer.analyze({ file: docOf('shaders/a.gdshader'), access })
    expect(res.references).toEqual([])
  })
})

describe('godot shader fuzz & limits', () => {
  it('enforces maxBytes and deep nesting caps cleanly', () => {
    expect(() => parseGodotShader('a'.repeat(SHADER_LIMITS.maxBytes + 1))).toThrow(EngineParseError)
    expect(() => parseGodotShader('shader_type spatial;\n' + '{'.repeat(200) + '}'.repeat(200))).toThrow(EngineParseError)
  })

  it('survives seeded truncation and random byte flips without throwing unhandled errors', () => {
    let seed = 1337
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
    const corpus = [CANVAS_SCROLL, SPATIAL_RIM, SKY_SHADER]
    for (const src of corpus) {
      for (let len = 0; len <= src.length; len += 5) {
        const res = transpileGodotShader(src.slice(0, len))
        expect(typeof res.ok).toBe('boolean')
      }
      for (let k = 0; k < 100; k++) {
        const chars = src.split('')
        for (let f = 0; f < 4; f++) chars[Math.floor(rnd() * chars.length)] = String.fromCharCode(Math.floor(rnd() * 128))
        const res = transpileGodotShader(chars.join(''))
        expect(typeof res.ok).toBe('boolean')
      }
    }
  })
})
