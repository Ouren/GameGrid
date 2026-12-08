'use client'

import { Button, Group, Stack, Text } from '@mantine/core'
import type { ButtonProps } from '@mantine/core'
import React, { useCallback, useEffect, useRef, useState } from 'react'

export interface ConfirmActionProps {
  /** Trigger button label (e.g. "Delete", "Remove"). */
  label: React.ReactNode
  /** Accessible name for the trigger button when the visible label is brief. */
  ariaLabel?: string
  /** Prompt shown once armed explaining what the action does. */
  prompt: React.ReactNode
  /** Confirm button label (default: "Yes, delete"). */
  confirmLabel?: React.ReactNode
  /** Cancel button label (default: "Keep"). */
  cancelLabel?: React.ReactNode
  /**
   * Called when the user confirms. May be async.
   * Return `false` to keep the confirmation open (e.g. when the server rejected the action and updated facts are shown).
   */
  onConfirm: () => void | boolean | Promise<void | boolean>
  /** Optional preflight hook run before arming (e.g. fetching deletion facts). Return `false` to stay closed. */
  onRequestOpen?: () => boolean | Promise<boolean>
  /** Called when cancelled via the cancel button or Escape. */
  onCancel?: () => void
  /** Controlled open state. Omit for uncontrolled mode. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** External pending/loading state. */
  loading?: boolean
  /** Disable the trigger button. */
  disabled?: boolean
  /** Error message shown inside the armed panel, or beside the trigger when closed. */
  error?: React.ReactNode
  /** Optional extra note rendered inside the armed panel. */
  extra?: React.ReactNode
  /** Visual layout when armed: compact inline row or stacked block. */
  layout?: 'inline' | 'stack'
  /** ARIA role for the armed container ('group' for inline, 'alert' for prominent destructive panels). */
  role?: 'group' | 'alert'
  /** Accessible label for the armed container when role="group". */
  groupLabel?: string
  /** Mantine Button size for trigger and confirm/cancel controls. */
  size?: ButtonProps['size']
  /** Mantine Button variant for the trigger button (default: 'subtle'). */
  triggerVariant?: ButtonProps['variant']
  /** Mantine Button color for trigger and confirm buttons (default: 'red'). */
  color?: ButtonProps['color']
  /** Mantine Button variant for the cancel button. */
  cancelVariant?: ButtonProps['variant']
  /** Optional wrapper around the trigger button (such as <Tip>). Must accept a single ref-forwarding element. */
  wrapTrigger?: (button: React.ReactElement) => React.ReactNode
  /** Which element takes focus when armed ('panel' for stack alerts, 'cancel' as safe default for inline). */
  initialFocus?: 'panel' | 'cancel'
  /** data-testid on the trigger button. */
  triggerTestId?: string
  /** data-testid on the armed confirmation container. */
  panelTestId?: string
  /** data-testid on the confirm button. */
  confirmTestId?: string
  /** data-testid on the cancel button. */
  cancelTestId?: string
}

/**
 * Shared two-step inline confirmation for destructive or hard-to-undo actions.
 * Handles focus entry (panel or safe cancel button), Escape to cancel, and focus restoration to the trigger.
 */
export function ConfirmAction({
  label,
  ariaLabel,
  prompt,
  confirmLabel = 'Yes, delete',
  cancelLabel = 'Keep',
  onConfirm,
  onRequestOpen,
  onCancel,
  open,
  onOpenChange,
  loading = false,
  disabled = false,
  error,
  extra,
  layout = 'inline',
  role = layout === 'stack' ? 'alert' : 'group',
  groupLabel,
  size = 'compact-sm',
  triggerVariant = 'subtle',
  color = 'red',
  cancelVariant = layout === 'stack' ? 'default' : 'subtle',
  wrapTrigger,
  initialFocus = layout === 'stack' ? 'panel' : 'cancel',
  triggerTestId,
  panelTestId,
  confirmTestId,
  cancelTestId,
}: ConfirmActionProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const mounted = useRef(true)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const isControlled = open !== undefined
  const armed = isControlled ? open : internalOpen
  const busy = loading || preparing || confirming

  const setArmed = useCallback(
    (next: boolean) => {
      if (!isControlled && mounted.current) setInternalOpen(next)
      onOpenChange?.(next)
    },
    [isControlled, onOpenChange],
  )

  useEffect(() => {
    if (!armed) return
    if (initialFocus === 'panel') panelRef.current?.focus()
    else cancelRef.current?.focus()
  }, [armed, initialFocus])

  const restoreFocus = () => {
    setTimeout(() => {
      if (mounted.current) triggerRef.current?.focus()
    }, 0)
  }

  const handleCancel = () => {
    if (busy) return
    setArmed(false)
    onCancel?.()
    restoreFocus()
  }

  const handleOpen = async () => {
    if (disabled || busy) return
    if (onRequestOpen) {
      setPreparing(true)
      try {
        const proceed = await onRequestOpen()
        if (!mounted.current) return
        if (!proceed) return
      } finally {
        if (mounted.current) setPreparing(false)
      }
    }
    setArmed(true)
  }

  const handleConfirm = async () => {
    if (busy) return
    setConfirming(true)
    try {
      const result = await onConfirm()
      if (!mounted.current) return
      if (result !== false) setArmed(false)
    } finally {
      if (mounted.current) setConfirming(false)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      handleCancel()
    }
  }

  if (armed) {
    const confirmBtn = (
      <Button type="button" color={color} size={size} loading={busy} data-testid={confirmTestId} onClick={() => void handleConfirm()}>
        {confirmLabel}
      </Button>
    )
    const cancelBtn = (
      <Button ref={cancelRef} type="button" variant={cancelVariant} size={size} disabled={busy} data-testid={cancelTestId} onClick={handleCancel}>
        {cancelLabel}
      </Button>
    )

    if (layout === 'stack') {
      return (
        <Stack
          gap="xs"
          role={role}
          aria-label={role === 'group' ? groupLabel : undefined}
          tabIndex={-1}
          ref={panelRef}
          data-testid={panelTestId}
          onKeyDown={handleKeyDown}
          style={{ maxWidth: 560, outline: 'none' }}
        >
          <Text size="sm">{prompt}</Text>
          <Group gap="xs">
            {confirmBtn}
            {cancelBtn}
          </Group>
          {extra}
          {error ? (
            <Text size="sm" c="red" role="alert">
              {error}
            </Text>
          ) : null}
        </Stack>
      )
    }

    return (
      <Group
        gap={6}
        wrap="wrap"
        align="center"
        role={role}
        aria-label={role === 'group' ? (groupLabel ?? (typeof prompt === 'string' ? prompt : 'Confirm action')) : undefined}
        tabIndex={initialFocus === 'panel' ? -1 : undefined}
        ref={panelRef}
        data-testid={panelTestId}
        onKeyDown={handleKeyDown}
        style={initialFocus === 'panel' ? { outline: 'none' } : undefined}
      >
        <Text span size="sm">
          {prompt}
        </Text>
        {confirmBtn}
        {cancelBtn}
        {extra}
        {error ? (
          <Text span size="sm" c="red" role="alert">
            {error}
          </Text>
        ) : null}
      </Group>
    )
  }

  const triggerButton = (
    <Button
      ref={triggerRef}
      type="button"
      variant={triggerVariant}
      color={color}
      size={size}
      loading={preparing || loading}
      disabled={disabled}
      data-testid={triggerTestId}
      aria-label={ariaLabel}
      onClick={() => void handleOpen()}
    >
      {label}
    </Button>
  )

  return (
    <>
      {wrapTrigger ? wrapTrigger(triggerButton) : triggerButton}
      {error ? (
        <Text size="sm" c="red" role="alert">
          {error}
        </Text>
      ) : null}
    </>
  )
}
