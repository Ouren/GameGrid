'use client'

import { Button } from '@mantine/core'
import { useRouter } from 'next/navigation'
import React, { useState } from 'react'

import { usePrefs } from '@/prefs/PrefsProvider'

import { announceProjectsChange, syncProjectSelection } from './projectView'

export interface DemoProjectResponse {
  ok: true
  projectId: number
  projectName: string
  sourceId: string
  created: boolean
  fileCount: number
}

export interface LoadDemoButtonProps {
  label?: string
  size?: 'xs' | 'sm' | 'md' | 'compact-xs' | 'compact-sm' | 'compact-md'
  variant?: 'default' | 'filled' | 'light' | 'subtle' | 'outline'
  className?: string
  unstyled?: boolean
  testId?: string
  /** Optional hook executed before loading (for example, marking first-run setup complete). Return false to abort. */
  beforeLoad?: () => Promise<boolean>
  onLoaded?: (result: DemoProjectResponse) => void | Promise<void>
  /** Path to navigate to after loading. Defaults to '/'. Pass null to stay on the current route and refresh. */
  redirectTo?: string | null
  disabled?: boolean
  onBusyChange?: (busy: boolean) => void
}

export function LoadDemoButton({
  label = 'Load demo project',
  size = 'compact-sm',
  variant = 'default',
  className,
  unstyled = false,
  testId = 'load-demo-project',
  beforeLoad,
  onLoaded,
  redirectTo = '/',
  disabled = false,
  onBusyChange,
}: LoadDemoButtonProps) {
  const router = useRouter()
  const { syncCurrentProject, set } = usePrefs()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleClick = async () => {
    if (loading || disabled) return
    setLoading(true)
    onBusyChange?.(true)
    setError(null)
    try {
      if (beforeLoad) {
        const proceed = await beforeLoad()
        if (!proceed) return
      }
      const res = await fetch('/runtime/demo-project', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })
      const body = (await res.json().catch(() => null)) as (DemoProjectResponse & { error?: string }) | null
      if (!res.ok || !body || !body.ok) {
        setError(body?.error ?? 'Could not load the demo project.')
        return
      }
      syncProjectSelection(body.projectId, { syncCurrentProject, set })
      announceProjectsChange('settings')
      if (onLoaded) await onLoaded(body)
      if (redirectTo !== null) router.push(redirectTo)
      router.refresh()
    } catch {
      setError('Could not load the demo project.')
    } finally {
      setLoading(false)
      onBusyChange?.(false)
    }
  }

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      {unstyled ? (
        <button
          type="button"
          className={className}
          disabled={disabled || loading}
          onClick={() => void handleClick()}
          data-testid={testId}
        >
          {loading ? 'Loading…' : label}
        </button>
      ) : (
        <Button
          type="button"
          size={size}
          variant={variant}
          className={className}
          loading={loading}
          disabled={disabled}
          onClick={() => void handleClick()}
          data-testid={testId}
        >
          {label}
        </Button>
      )}
      {error ? (
        <span role="alert" style={{ color: 'var(--mantine-color-red-6, #c92a2a)', fontSize: 12 }}>
          {error}
        </span>
      ) : null}
    </span>
  )
}
