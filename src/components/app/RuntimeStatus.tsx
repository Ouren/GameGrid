'use client'

import { Badge, Text } from '@mantine/core'
import React, { useEffect, useState } from 'react'

interface StatusResponse {
  sources: { id: string | number; state: string; pendingAnalysis: number }[]
}

/** Polls File IO's GET /runtime/status and shows one source's state. */
export function RuntimeStatus({ sourceId }: { sourceId: string }) {
  const [state, setState] = useState<string>('unknown')
  const [pending, setPending] = useState<number | null>(null)

  useEffect(() => {
    let stop = false
    const tick = async () => {
      try {
        const res = await fetch('/runtime/status', { cache: 'no-store' })
        if (!res.ok) throw new Error('status')
        const body = (await res.json()) as StatusResponse
        const mine = body.sources?.find((s) => String(s.id) === sourceId)
        if (!stop) {
          setState(mine?.state ?? 'not started')
          setPending(mine?.pendingAnalysis ?? null)
        }
      } catch {
        if (!stop) setState('unknown')
      }
    }
    void tick()
    const t = setInterval(tick, 3000)
    return () => {
      stop = true
      clearInterval(t)
    }
  }, [sourceId])

  const color = state === 'watching' ? 'green' : state === 'error' || state === 'offline' ? 'red' : 'gray'
  return (
    <span data-testid="runtime-status" data-state={state}>
      <Badge color={color} variant="light" aria-label={`Source status: ${state}`}>
        {state}
      </Badge>
      {pending ? (
        <Text span size="sm" ml="xs">
          {pending} waiting for analysis
        </Text>
      ) : null}
    </span>
  )
}
