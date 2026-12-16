import { registerReferenceKind } from '@/model/references'

export const BLENDER_KINDS = {
  'linked-library': { uses: 'Linked .blend libraries', usedBy: 'Linked by .blend' },
  'external-texture': { uses: 'External textures', usedBy: 'Referenced by .blend' },
} as const

for (const [kind, labels] of Object.entries(BLENDER_KINDS)) registerReferenceKind(kind, labels)
