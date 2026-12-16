import React from 'react'

import { FactsCard, type GenericFactsView } from './FactsCard'

export function UsdFactsCard({ facts }: { facts: GenericFactsView }) {
  return <FactsCard facts={facts} testId="usd-facts" />
}
