import { registerReferenceKind } from '@/model/references'

export const USD_KINDS = {
  sublayer: { uses: 'Sublayers', usedBy: 'Sublayered by USD' },
  payload: { uses: 'Payloads', usedBy: 'Payload of USD' },
  'usd-reference': { uses: 'USD references', usedBy: 'Referenced by USD' },
  'usd-texture': { uses: 'Textures', usedBy: 'Used by USD' },
} as const

for (const [kind, labels] of Object.entries(USD_KINDS)) registerReferenceKind(kind, labels)
