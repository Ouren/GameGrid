import { registerReferenceKind } from '@/model/references'

export const AUDIO_MIDDLEWARE_KINDS = {
  'audio-source': { uses: 'Audio sources', usedBy: 'Referenced by audio bank' },
} as const

for (const [kind, labels] of Object.entries(AUDIO_MIDDLEWARE_KINDS)) registerReferenceKind(kind, labels)
