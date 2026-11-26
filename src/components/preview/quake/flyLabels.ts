/**
 * What to call the fly keys (docs/engines/quake.md §4.2). The keys are matched by their place, so
 * their names depend on the keyboard layout: ZQSD on AZERTY.
 */
export interface FlyKeyLabels {
  move: string
  up: string
  down: string
  spawn: string
  next: string
  slower: string
  faster: string
  identify: string
  /** False when the layout is not known: the names are then those of a US keyboard. */
  named: boolean
}

const US: Record<string, string> = { KeyE: 'E', KeyC: 'C', KeyQ: 'Q', KeyR: 'R', KeyN: 'N', KeyI: 'I', Minus: '-', Equal: '=' }

/** `layout` is navigator.keyboard's layout map (code to character), or null where there is none. */
export function flyKeyLabels(layout: ReadonlyMap<string, string> | null): FlyKeyLabels {
  const name = (code: string) => layout?.get(code)?.toUpperCase() || US[code]!
  const letters = ['KeyW', 'KeyA', 'KeyS', 'KeyD'].map((code) => layout?.get(code)?.toUpperCase() ?? '')
  const named = letters.every(Boolean)
  return {
    move: named ? letters.join('') : 'WASD positions',
    up: `Space or ${name('KeyE')}`,
    down: `${name('KeyC')} or ${name('KeyQ')}`,
    spawn: name('KeyR'),
    next: name('KeyN'),
    slower: name('Minus'),
    faster: name('Equal'),
    identify: name('KeyI'),
    named,
  }
}
