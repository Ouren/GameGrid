/** The naming engine (docs/contracts/naming-and-audits.md §1-§3): pure, no database. */
import { describe, expect, it } from 'vitest'

import { compilePattern, NamingError } from '@/naming/compile'
import { classesOf } from '@/naming/classes'
import { evaluateName } from '@/naming/evaluate'
import { NAMING_VERSION } from '@/naming/pass'
import { proposeRule } from '@/naming/propose'
import { MAX_RULES, parseNamingSchema, type NamingSchema } from '@/naming/schema'

const match = (pattern: string, name: string) => compilePattern(pattern).match(name)
const columnOf = (pattern: string): number => {
  try {
    compilePattern(pattern)
  } catch (e) {
    expect(e, pattern).toBeInstanceOf(NamingError)
    return (e as NamingError).column
  }
  throw new Error(`${pattern} compiled`)
}

describe('matchWithStats (the test-only step counter)', () => {
  it('matches like match, with a step count that repeats exactly and doubles with the name', () => {
    const compiled = compilePattern('{a:any}_{n:###}.png')
    const name = (length: number) => `${'a'.repeat(length)}_001.png`
    const short = compiled.matchWithStats(name(200))
    expect(short.result).toEqual(compiled.match(name(200)))
    expect(compiled.matchWithStats(name(200)).steps).toBe(short.steps)
    const ratio = compiled.matchWithStats(name(400)).steps / short.steps
    expect(ratio).toBeGreaterThan(1.7)
    expect(ratio).toBeLessThan(2.1)
    expect(compiled.matchWithStats('nope')).toMatchObject({ result: null })
    expect(compiled.matchWithStats('a'.repeat(2000))).toEqual({ result: null, steps: 0 })
  })
})

describe('compilePattern', () => {
  it('matches each word style', () => {
    const cases: [string, string[], string[]][] = [
      ['snake', ['a', 'hero_rock2'], ['Hero', '_a', 'a_', 'a__b', 'a-b']],
      ['kebab', ['hero-rock'], ['hero_rock', '-a', 'a--b']],
      ['pascal', ['HeroRock2'], ['heroRock', 'Hero_Rock', '2Hero']],
      ['camel', ['heroRock'], ['HeroRock', 'hero_rock']],
      ['lower', ['rock2'], ['Rock', 'ro_ck']],
      ['upper', ['AO2'], ['Ao', 'A_O']],
      ['any', ['anything at all.v2 é'], ['']],
    ]
    for (const [style, good, bad] of cases) {
      for (const n of good) expect(match(`{x:${style}}`, n), `${style} ${n}`).toEqual({ x: n })
      for (const n of bad) expect(match(`{x:${style}}`, n), `${style} "${n}"`).toBeNull()
    }
  })

  it('matches numbers with padding, prefixes and suffixes', () => {
    expect(match('a_{n:###}', 'a_007')).toEqual({ n: '007' })
    expect(match('a_{n:###}', 'a_1234')).toEqual({ n: '1234' })
    expect(match('a_{n:###}', 'a_07')).toBeNull()
    expect(match('{lod:LOD#}', 'LOD0')).toEqual({ lod: 'LOD0' })
    expect(match('{lod:LOD#}', 'lod0')).toBeNull()
    expect(match('{f:#px}', '16px')).toEqual({ f: '16px' })
  })

  it('matches choices exactly, preferring the longest, and the extension in any case', () => {
    const p = 'T_{asset:pascal}_{map:D|N|A|AO}.{ext:png|tga}'
    expect(match(p, 'T_Rock_AO.png')).toEqual({ asset: 'Rock', map: 'AO', ext: 'png' })
    expect(match(p, 'T_Rock_A.TGA')).toEqual({ asset: 'Rock', map: 'A', ext: 'TGA' })
    expect(match(p, 'T_Rock_d.png')).toBeNull()
    expect(match(p, 't_Rock_D.png')).toBeNull()
    expect(match('{n:lower}.png', 'a.PNG')).toEqual({ n: 'a' })
  })

  it('drops an optional token together with the separator before it', () => {
    const p = '{asset:pascal}_{variant?:lower}_{lod:LOD#}.{ext:fbx|glb}'
    expect(match(p, 'Crate_broken_LOD1.fbx')).toEqual({ asset: 'Crate', variant: 'broken', lod: 'LOD1', ext: 'fbx' })
    expect(match(p, 'Crate_LOD1.glb')).toEqual({ asset: 'Crate', lod: 'LOD1', ext: 'glb' })
    expect(match(p, 'Crate__LOD1.glb')).toBeNull()
    expect(match('v{n?:#}', 'v')).toEqual({})
  })

  it('reads an absent token as undefined, even one named like something every object inherits', () => {
    for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf']) {
      const pattern = `{a:pascal}_{${name}?:snake}.png`
      expect(match(pattern, 'Rock.png')![name], name).toBeUndefined()
      expect(match(pattern, 'Rock_big.png')![name], name).toBe('big')
      const schema = schemaOf({ id: 'r', pattern })
      expect(() => evaluateName('rock.png', 'asset', schema), name).not.toThrow()
      expect(evaluateName('rock.png', 'asset', schema).suggestion, name).toBe('Rock.png')
      expect(evaluateName('???', 'asset', schema).parsed[name], name).toBeUndefined()
    }
  })

  it('handles the strip example, where a literal repeats inside a word', () => {
    const p = 'spr_{name:snake}_strip{frames:#}.png'
    expect(match(p, 'spr_hero_run_strip8.png')).toEqual({ name: 'hero_run', frames: '8' })
    expect(match(p, 'spr_a_strip_strip4.png')).toEqual({ name: 'a_strip', frames: '4' })
    expect(match(p, 'spr_hero.png')).toBeNull()
  })

  it('treats escapes and other characters as plain text, regex characters included', () => {
    expect(match('\\{a\\}_{n:#}', '{a}_1')).toEqual({ n: '1' })
    expect(match('a.b+(c)*[d]^$|?', 'a.b+(c)*[d]^$|?')).toEqual({})
    expect(match('a.b', 'aXb')).toBeNull()
  })

  it('matches in NFC', () => {
    const decomposed = 'café'
    expect(match('café_{n:#}', `${decomposed}_1`)).toEqual({ n: '1' })
    expect(match(`${decomposed}_{n:#}`, 'café_1')).toEqual({ n: '1' })
  })

  it('rejects tokens that could split a name two ways, with a column', () => {
    for (const p of ['{a:any}{b:any}', '{a:lower}{n:#}', '{a:pascal}{lod:LOD#}', '{a:any}_{b:any}', '{a:snake}_{b:snake}', '{a:kebab}-{b:kebab}', '{a:lower}{o?:pascal}{c:lower}', '{a:ab|a}{b:b|c}', '{n:#}{m:#}']) {
      expect(columnOf(p), p).toBeGreaterThan(1)
    }
    for (const p of ['{a:pascal}_{b:snake}', '{a:snake}_{n:##}', '{a:lower}{b:A|B}', '{a:#}{b:pascal}', '{lod:LOD#x}{n:#}', '{a:any}.{ext:png}', '{a:kebab}-{b:pascal}']) {
      expect(() => compilePattern(p), p).not.toThrow()
    }
  })

  it('reports where a malformed pattern goes wrong', () => {
    const bad: [string, number?][] = [
      ['', 1], ['abc{', 4], ['abc}', 4], ['{a}', 1], ['{:snake}'], ['{1a:snake}'], ['{a:}'], ['{a:pascel}', 4], ['{a:x||y}'], ['{a:#_#}'], ['{a:{b}}'],
      ['a/b', 2], ['\\n'], ['{a:lower}_{a:lower}'], ['x'.repeat(257)], [Array.from({ length: 41 }, (_, i) => `{t${i}?:#}`).join('').slice(0, 256)],
    ]
    for (const [p, column] of bad) {
      const got = columnOf(p)
      if (column) expect(got, p).toBe(column)
    }
  })

  it('stays fast on a worst-case pattern and name', () => {
    const p = compilePattern(`{head:any}_x${Array.from({ length: 20 }, (_, i) => `_{n${i}?:#}`).join('')}`)
    const names = (n: number) => [`${'_x'.repeat(n)}!`, `${'_x'.repeat(n)}_1_2_3`] as const
    const t0 = performance.now()
    expect(p.match(names(120)[0])).toBeNull()
    expect(p.match(names(120)[1])).not.toBeNull()
    const ms = performance.now() - t0
    // The clock proves something only on a quiet machine (a shared macOS runner took 65 ms).
    if (process.env.GG_PERF === '1') expect(ms).toBeLessThan(50)
    // Everywhere: counted matcher steps. Backtracking would explode here; ours at most doubles with the name.
    for (const i of [0, 1]) {
      const short = p.matchWithStats(names(120)[i]!).steps
      const long = p.matchWithStats(names(240)[i]!).steps
      expect(short, 'the whole name is read').toBeGreaterThanOrEqual(names(120)[i]!.length)
      expect(long / short, `${short} steps -> ${long}`).toBeLessThanOrEqual(2.2)
    }
  })
})

const schemaOf = (...rules: Record<string, unknown>[]): NamingSchema => {
  const r = parseNamingSchema({ schema: 1, rules })
  if (!r.ok) throw new Error(JSON.stringify(r.issues))
  return r.schema
}
const textures = { id: 'textures', scope: { folders: ['Art/**'], classes: ['texture'] }, pattern: 'T_{asset:pascal}_{map:D|N|R|M|AO}.{ext:png|tga}', maxLength: 24 }
const frames = { id: 'frames', scope: { extensions: ['.PNG'] }, pattern: 'spr_{name:snake}_{n:###}.{ext:png}', severity: 'error' }

describe('namingSchema', () => {
  it('fills defaults and normalizes extensions', () => {
    const s = schemaOf(textures, frames)
    expect(s.rules[0]).toMatchObject({ chars: 'ascii-safe', severity: 'warning', scope: { extensions: [] } })
    expect(s.rules[1].scope).toEqual({ folders: [], classes: [], extensions: ['png'] })
  })

  it('refuses wrong versions, unknown keys, duplicate ids, bad patterns and too many rules', () => {
    for (const input of [null, [], {}, { schema: 2, rules: [] }, { schema: 1, rules: [], extra: 1 }, { schema: 1, rules: [textures, textures] }]) {
      expect(parseNamingSchema(input).ok, JSON.stringify(input)).toBe(false)
    }
    const bad = parseNamingSchema({ schema: 1, rules: [{ id: 'a', pattern: 'ab{' }] })
    expect(bad).toMatchObject({ ok: false, issues: [{ path: 'rules.0.pattern', column: 3 }] })
    const many = Array.from({ length: MAX_RULES + 1 }, (_, i) => ({ id: `r${i}`, pattern: 'a' }))
    expect(parseNamingSchema({ schema: 1, rules: many }).ok).toBe(false)
  })
})

describe('evaluateName', () => {
  const schema = schemaOf(textures, frames)
  const check = (path: string, cls = 'asset') => evaluateName(path, cls, schema)

  it('uses the first rule whose folder and class or extension cover the file', () => {
    expect(check('Art/Props/T_Rock_D.png')).toEqual({ ruleId: 'textures', severity: 'warning', status: 'pass', problems: [], parsed: { asset: 'Rock', map: 'D', ext: 'png' } })
    expect(check('Sprites/spr_hero_001.png').ruleId).toBe('frames')
    expect(check('Art/model.fbx')).toEqual({ status: 'not-covered', problems: [], parsed: {} })
    expect(check('art/T_Rock_D.png').ruleId, 'folders are case-sensitive').toBe('frames')
    expect(check('Art/T_Rock_D.png', 'code').ruleId, 'a code file is not a texture, so only the extension rule can cover it').toBe('frames')
  })

  it('names the kind of problem and suggests a mechanical fix', () => {
    const cases: [string, string, string | undefined][] = [
      ['Art/t_Rock_d.png', 'case', 'T_Rock_D.png'],
      ['Art/T_rock_D.png', 'case', 'T_Rock_D.png'],
      ['Art/T-Rock-D.png', 'separator', 'T_Rock_D.png'],
      ['Art/T hero rock D.png', 'separator', 'T_HeroRock_D.png'],
      ['Sprites/spr_hero_7.png', 'padding', 'spr_hero_007.png'],
      ['Sprites/spr_HeroRun_001.png', 'case', 'spr_hero_run_001.png'],
      ['Sprites/spr hero-run 12.PNG', 'separator', 'spr_hero_run_012.PNG'],
      ['Art/T_Rock_Q.png', 'choice', undefined],
      ['Art/Rock.png', 'pattern', undefined],
    ]
    for (const [path, code, suggestion] of cases) {
      const r = check(path)
      expect(r.status, path).toBe('fail')
      expect(r.problems.map((p) => p.code), path).toContain(code)
      expect(r.suggestion, path).toBe(suggestion)
      if (suggestion) expect(evaluateName(path.replace(/[^/]+$/, suggestion), 'asset', schema).status, suggestion).toBe('pass')
    }
  })

  it('reports characters and length, and gives no suggestion it cannot stand behind', () => {
    const long = check('Art/T_AVeryLongAssetNameIndeed_D.png')
    expect(long.problems.map((p) => p.code)).toEqual(['length'])
    expect(long.suggestion).toBeUndefined()
    const odd = check('Art/T_Rock_D (1).png')
    expect(odd.problems.map((p) => p.code)).toContain('chars')
    expect(odd.suggestion).toBeUndefined()
  })
})

describe('proposeRule', () => {
  it('proposes one rule from the common style, separator, padding and extensions', () => {
    const names = ['hero_run_001.png', 'hero_run_002.png', 'rock_001.png', 'tree_big_010.png', 'notes.txt', ...Array.from({ length: 30 }, (_, i) => `bush_${String(i).padStart(3, '0')}.png`)]
    const got = proposeRule(names, 'Art/Sprites')!
    expect(got.rule.pattern).toBe('{name:snake}_{number:###}.{ext:png}')
    expect(got.rule.scope).toEqual({ folders: ['Art/Sprites/**'], classes: [], extensions: ['png'] })
    expect(got).toMatchObject({ sampled: 35, matching: 34 })
  })

  it('proposes pascal without a number, and nothing from too little', () => {
    expect(proposeRule(['HeroRock.fbx', 'Tree.fbx', 'BigCrate.fbx'])!.rule.pattern).toBe('{name:pascal}.{ext:fbx}')
    expect(proposeRule(['one.png'])).toBeNull()
    expect(proposeRule(['a', 'b'])).toBeNull()
  })
})

describe('audio class (1.1.1)', () => {
  const sfx = { id: 'sfx', scope: { classes: ['audio'] }, pattern: 'sfx_{name:snake}.{ext:wav|ogg|opus|mp3|flac|aif|aiff|aifc|m4a|wave}' }
  const others = { id: 'others', scope: { classes: ['other'] }, pattern: 'x_{name:snake}.{ext:bin}' }

  it('puts every audio extension in the audio class, and none of them in other', () => {
    for (const ext of ['wav', 'wave', 'ogg', 'opus', 'mp3', 'flac', 'aif', 'aiff', 'aifc', 'm4a']) {
      const c = classesOf(`Audio/Hit.${ext}`, 'asset')
      expect(c.has('audio'), ext).toBe(true)
      expect(c.has('other'), ext).toBe(false)
    }
  })

  it('an audio rule covers the new extensions, and an "other" rule no longer does', () => {
    const schema = schemaOf(sfx, others)
    expect(evaluateName('Audio/sfx_hit.opus', 'asset', schema)).toMatchObject({ ruleId: 'sfx', status: 'pass' })
    expect(evaluateName('Audio/Hit.m4a', 'asset', schema).ruleId).toBe('sfx')
  })

  it('bumped the naming version, so results stored before the class change are checked again', () => {
    expect(NAMING_VERSION).toBeGreaterThanOrEqual(2)
  })
})
