/**
 * Hard limits for the Quake-family readers. Design: docs/engines/quake.md §6. Every file is untrusted.
 * "reject" throws EngineParseError; "skip" and "truncate" keep going and record a warning.
 */
export const QUAKE_LIMITS = {
  /** `.map` read cap (reject). */
  mapBytes: 64 * 1024 * 1024,
  /** How much of a file the `.map` sniff may look at. */
  sniffBytes: 64 * 1024,
  /** One unquoted word, entity key or texture name, in characters (reject). */
  tokenChars: 4 * 1024,
  /** One entity value, in characters (reject). */
  valueChars: 64 * 1024,
  keysPerEntity: 1024, // reject
  entities: 65_536, // reject
  /** Key/value pairs in the whole file, repeats included (reject). */
  totalPairs: 1_048_576,
  /**
   * Longest `_tb_id`, `_tb_layer` or `_tb_group` used for linking, in characters (a longer one is
   * ignored). V8 hashes very long strings poorly, so they must never become Map keys.
   */
  tbIdChars: 256,
  brushes: 262_144, // reject
  faces: 1_500_000, // reject
  /** A brush with more faces is dropped and counted (skip). */
  facesPerBrush: 256,
  /** Numbers accepted after a face's scales (Quake 2 has 3, Daikatana more) (reject beyond). */
  trailingNumbers: 8,
  /** Distinct texture names; later new names all map to TEXTURE_OVERFLOW_NAME (truncate). */
  textureNames: 8_192,
  /** Examples kept for each kind of warning. */
  warningExamples: 3,
  /** WAD directory entries (reject). */
  wadEntries: 65_536,
  /** Longest side and most pixels of one texture. */
  textureSide: 4096,
  texturePixels: 4 * 1024 * 1024,
  /** Decoded RGBA bytes of all textures of one preview (checker beyond). */
  textureDecodedBytes: 256 * 1024 * 1024,
} as const

export const TEXTURE_OVERFLOW_NAME = '__gg_overflow'
