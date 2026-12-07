export const ASSET_TYPES = ['character', 'environment', 'prop', 'vfx', 'ui', 'audio', 'animation', 'other'] as const
export type AssetType = (typeof ASSET_TYPES)[number]
