import React from 'react'

import { FactsCard, type GenericFactsView } from './FactsCard'

export function AudioMiddlewareCard({ facts }: { facts: GenericFactsView }) {
  return <FactsCard facts={facts} testId="audio-middleware-facts" />
}
