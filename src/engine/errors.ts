/** The only error engine parsers throw on bad input. Contract: docs/contracts/step-6-engine.md §1. */
export type EngineFormat = 'godot' | 'gamemaker' | 'unreal' | 'unity' | 'fbx' | 'quake'

export class EngineParseError extends Error {
  readonly format: EngineFormat
  readonly reason: string
  readonly offset?: number

  constructor(format: EngineFormat, reason: string, offset?: number) {
    super(`${format}: ${reason}${offset === undefined ? '' : ` (at offset ${offset})`}`)
    this.name = 'EngineParseError'
    this.format = format
    this.reason = reason
    this.offset = offset
  }
}
