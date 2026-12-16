import React from 'react'

import { FactsCard, type GenericFactsView } from './FactsCard'

export function BlenderFactsCard({ facts }: { facts: GenericFactsView }) {
  return <FactsCard facts={facts} testId="blender-facts" />
}
