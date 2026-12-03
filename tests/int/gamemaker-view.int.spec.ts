/** The plain-words side of the GameMaker file page: labels and project-path resolution. Pure, no database. */
import { describe, expect, it } from 'vitest'

import { gmEventText, gmOriginText, gmResolveProjectPath, gmSpeedText } from '@/lib/gamemakerView'

describe('gamemaker view labels', () => {
  it('names the origin and shows the stored pixel position', () => {
    expect(gmOriginText(4, 32, 16)).toBe('Centre (32, 16)')
    expect(gmOriginText(9, 3, 4)).toBe('Custom (3, 4)')
    expect(gmOriginText(undefined, 1, 2)).toBe('(1, 2)')
    expect(gmOriginText(99, undefined, undefined)).toBeNull()
  })

  it('says frames per second only for type 0 and claims no rate for frames per game step', () => {
    expect(gmSpeedText(30, 0)).toBe('30 frames per second')
    expect(gmSpeedText(1, 1)).toBe('One image per game step')
    expect(gmSpeedText(0.5, 1)).toBe('0.5 images per game step')
    expect(gmSpeedText(12, undefined)).toBe('12')
    expect(gmSpeedText('x', 0)).toBeNull()
  })

  it('names the events it is sure of and falls back for the rest', () => {
    expect(gmEventText({ type: 0, num: 0 })).toBe('Create')
    expect(gmEventText({ type: 3, num: 1 })).toBe('Begin step')
    expect(gmEventText({ type: 3, num: 0 })).toBe('Step')
    expect(gmEventText({ type: 2, num: 3 })).toBe('Alarm 3')
    expect(gmEventText({ type: 4, num: 0, collision: 'o_wall' })).toBe('Collision with o_wall')
    expect(gmEventText({ type: 12, num: 0 })).toBe('Event 12')
  })

  it('resolves a project path next to the resource, and refuses anything that leaves the project', () => {
    const own = 'games/bnb/Game.yyp/objects/o_a/o_a.yy'
    expect(gmResolveProjectPath(own, 'sprites/s_a/s_a.yy')).toBe('games/bnb/Game.yyp/sprites/s_a/s_a.yy')
    expect(gmResolveProjectPath('objects/o_a/o_a.yy', 'sprites/s/s.yy')).toBe('sprites/s/s.yy')
    for (const bad of ['../x.yy', 'a/../../x.yy', '/abs/x.yy', 'C:/x.yy', 'a\\b.yy', '', 'a//b.yy', 5, null]) expect(gmResolveProjectPath(own, bad), String(bad)).toBeNull()
    expect(gmResolveProjectPath('o.yy', 'sprites/s/s.yy')).toBeNull()
  })
})
