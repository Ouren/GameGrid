'use client'

import { TextInput } from '@mantine/core'
import { usePathname, useSearchParams } from 'next/navigation'
import React, { useEffect, useRef, useState } from 'react'

import { readTaskState, taskSearchText, withTaskSearch, writeTaskState } from './TaskBrowser'

/**
 * The task search box in the filter row. Updates the `q` URL parameter (via parent `onChange` when
 * mounted in `TaskBrowser`, or directly on the URL when mounted standalone).
 */
export function TaskSearch({ value: controlledValue, onChange }: { value?: string; onChange?: (text: string) => void }) {
  const pathname = usePathname()
  const params = useSearchParams()
  const isControlled = onChange !== undefined
  const inUrl = isControlled ? (controlledValue ?? '') : taskSearchText(readTaskState(new URLSearchParams(params.toString())).filter)
  const [value, setValue] = useState(inUrl)
  const [seen, setSeen] = useState(inUrl)
  if (inUrl !== seen) {
    setSeen(inUrl)
    if (inUrl !== value.trim()) setValue(inUrl)
  }

  const latest = useRef({ params, pathname, onChange })
  useEffect(() => {
    latest.current = { params, pathname, onChange }
  })

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  const commit = (text: string) => {
    const { params: p, pathname: path, onChange: cb } = latest.current
    if (cb) {
      cb(text)
      return
    }
    const cur = readTaskState(new URLSearchParams(p.toString()))
    const written = writeTaskState({ ...cur, filter: withTaskSearch(cur.filter, text) })
    window.history.replaceState(null, '', written ? `${path}?${written}` : path)
  }

  const send = (text: string) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => commit(text), 250)
  }

  return (
    <TextInput
      size="sm"
      type="search"
      label="Search"
      placeholder="Search tasks"
      aria-label="Search tasks"
      data-testid="task-search"
      style={{ width: 220, maxWidth: '100%' }}
      maxLength={200}
      value={value}
      onChange={(e) => {
        const next = e.currentTarget.value
        setValue(next)
        send(next)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          if (timer.current) clearTimeout(timer.current)
          commit(value)
        }
      }}
    />
  )
}
