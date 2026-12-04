'use client'

import { TextInput } from '@mantine/core'
import { useSearchParams } from 'next/navigation'
import React, { useEffect, useRef, useState } from 'react'

import { TASK_SEARCH_EVENT, readTaskState, taskSearchText } from './TaskBrowser'

/**
 * The search box beside the new-task title. It searches the titles and descriptions of the tasks in the list below
 * (the same "text contains" filter as Add filter): the list keeps it in the page address, so it can be shared and
 * saved with a view. The box follows the address, so removing the filter clears it.
 */
export function TaskSearch() {
  const params = useSearchParams()
  const inUrl = taskSearchText(readTaskState(new URLSearchParams(params.toString())).filter)
  const [value, setValue] = useState(inUrl)
  const [seen, setSeen] = useState(inUrl)
  // The address changed by something else (a filter removed, a saved view applied): show it.
  if (inUrl !== seen) {
    setSeen(inUrl)
    if (inUrl !== value.trim()) setValue(inUrl)
  }
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  const send = (text: string) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => window.dispatchEvent(new CustomEvent(TASK_SEARCH_EVENT, { detail: text })), 250)
  }
  return (
    <TextInput
      type="search"
      label="Search"
      placeholder="Search tasks"
      aria-label="Search tasks"
      data-testid="task-search"
      style={{ width: 220 }}
      maxLength={200}
      value={value}
      onChange={(e) => {
        setValue(e.currentTarget.value)
        send(e.currentTarget.value)
      }}
      onKeyDown={(e) => {
        // Enter here searches at once and does not add a task.
        if (e.key === 'Enter') {
          e.preventDefault()
          send(value)
        }
      }}
    />
  )
}
