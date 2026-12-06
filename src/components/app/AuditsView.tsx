'use client'

import { Button, Group, SimpleGrid, Stack, Switch, Text, Title } from '@mantine/core'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { AuditListEntry } from '@/audits/types'

import { setAfterScan } from './auditActions'
import { AuditResults } from './AuditResults'
import { AUDIT_API, countsText, isRunning } from './auditView'
import { relativeTime } from './format'
import { WaiversPanel } from './WaiversPanel'
import { LargeFileLimits } from './LargeFileLimits'
import { Hint } from './PageHeader'
import type { SizeLimitRow } from './LargeFileLimits'

const POLL_MS = 1500

/** What a card says about the latest run. `now` is when the list arrived. */
function lastRunText(a: AuditListEntry, now: number): string {
  const run = a.lastRun
  if (!run) return 'Not run yet.'
  if (run.status === 'queued') return 'Waiting to start. It pauses while you are busy.'
  if (run.status === 'running') return 'Running…'
  if (run.status === 'failed') return run.error ?? 'The last run failed.'
  if (run.status === 'cancelled') return 'The last run was cancelled.'
  if (run.stale) return `Out of date: the folders changed since this run (it found: ${countsText(run.counts)}). Run it again.`
  const at = Date.parse(run.finishedAt ?? run.startedAt)
  return `${countsText(run.counts)}${Number.isFinite(at) ? ` · ${relativeTime(at, now)}` : ''}`
}

/** One card per audit, each answering one question, and the results of the chosen one below. */
export function AuditsView({ projectId, sizeLimits }: { projectId: number; sizeLimits?: SizeLimitRow[] }) {
  const router = useRouter()
  const pathname = usePathname() ?? '/audits'
  const selected = useSearchParams().get('audit')
  const [list, setList] = useState<{ audits: AuditListEntry[]; now: number } | null>(null)
  const [failed, setFailed] = useState(false)
  const [round, setRound] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const refresh = useCallback(() => setRound((n) => n + 1), [])
  /** Counts finished requests, failed ones too, so polling is set again after each. */
  const [settled, setSettled] = useState(0)
  /** Moves on when a waiver is added or removed, so the results and the waiver list read again. */
  const [waivers, setWaivers] = useState(0)
  const waiversChanged = useCallback(() => {
    setWaivers((n) => n + 1)
    setRound((n) => n + 1)
  }, [])

  useEffect(() => {
    let stale = false
    void (async () => {
      let next: AuditListEntry[] | null = null
      try {
        const r = await fetch(`${AUDIT_API}?project=${projectId}`, { cache: 'no-store' })
        const body = (await r.json()) as { audits?: AuditListEntry[] }
        next = r.ok && Array.isArray(body.audits) ? body.audits : null
      } catch {
        next = null
      }
      if (stale) return
      if (next) setList({ audits: next, now: Date.now() })
      setFailed(!next)
      setSettled((n) => n + 1)
    })()
    return () => {
      stale = true
    }
  }, [projectId, round])

  // While anything is waiting or running, ask again shortly.
  const busy = list?.audits.some((a) => isRunning(a.lastRun)) ?? false
  useEffect(() => {
    if (!busy) return
    const t = setTimeout(refresh, POLL_MS)
    return () => clearTimeout(t)
  }, [busy, settled, refresh])

  /** Set when a run is started from the results, which are replaced while it runs: focus follows to the note there. */
  const followRun = useRef(false)

  const run = async (a: AuditListEntry) => {
    setError(null)
    try {
      const r = await fetch(`${AUDIT_API}/${a.id}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: projectId }) })
      if (!r.ok) setError(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `Could not start ${a.title}.`)
      else router.replace(`${pathname}?audit=${a.id}`, { scroll: false })
    } catch {
      setError(`Could not start ${a.title}.`)
    }
    refresh()
  }

  const toggle = async (a: AuditListEntry, on: boolean) => {
    setError(null)
    setList((l) => (l ? { ...l, audits: l.audits.map((x) => (x.id === a.id ? { ...x, afterScan: on } : x)) } : l))
    const r = await setAfterScan(projectId, a.id, on).catch(() => ({ ok: false as const, error: 'Could not save the setting.' }))
    if (!r.ok) {
      setError(r.error ?? 'Could not save the setting.')
      refresh()
    }
  }

  if (!list) {
    return failed ? (
      <Group gap="xs" align="center" wrap="wrap">
        <Text c="red" role="alert" data-testid="audits-error">
          Could not load the audits.
        </Text>
        <Button variant="default" size="compact-md" onClick={refresh}>
          Try again
        </Button>
      </Group>
    ) : (
      <Text role="status">Loading the audits&hellip;</Text>
    )
  }

  const chosen = list.audits.find((a) => a.id === selected)
  const done = chosen?.lastRun?.status === 'done' ? chosen.lastRun : null

  return (
    <Stack gap="lg">
      {error ? (
        <Text c="red" role="alert" data-testid="audits-message">
          {error}
        </Text>
      ) : null}
      {failed ? (
        <Text size="sm" c="red" role="status" data-testid="audits-stale">
          Could not update the audits.{busy ? ' Trying again.' : ''}
        </Text>
      ) : null}
      {chosen ? null : <Hint>Each card answers one question. Run an audit; when it finishes, its findings show below the cards.</Hint>}
      <SimpleGrid cols={{ base: 1, md: 2, xl: 4 }}>
        {list.audits.map((a) => (
          <section key={a.id} aria-labelledby={`audit-${a.id}`} data-testid="audit-card" data-audit={a.id} data-status={a.lastRun?.status ?? 'never'} style={{ background: 'var(--gg-card)', border: `${a.id === selected ? 2 : 1}px solid ${a.id === selected ? 'var(--mantine-primary-color-filled)' : 'var(--mantine-color-default-border)'}`, borderRadius: 8, padding: 14, boxShadow: a.id === selected ? 'var(--mantine-shadow-sm)' : 'var(--mantine-shadow-xs)', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Title order={2} size="h4" id={`audit-${a.id}`}>
              {a.title}
            </Title>
            <Text size="sm">{a.question}</Text>
            <Text size="sm" role="status" className="gg-num" data-testid="audit-last-run" mt="auto">
              {lastRunText(a, list.now)}
            </Text>
            {a.cheap ? <Switch size="xs" label="Run after each scan" description="Runs after a scan that finds changes, and when a folder moves into or out of this project." aria-label={`Run ${a.title} after each scan`} data-testid="audit-after-scan" checked={a.afterScan} onChange={(e) => void toggle(a, e.currentTarget.checked)} /> : null}
            {a.id === 'large-files' && sizeLimits ? <LargeFileLimits projectId={projectId} rows={sizeLimits} /> : null}
            <Group gap="xs" wrap="wrap">
              <Button size="compact-md" data-testid="audit-run" aria-label={`Run ${a.title}`} aria-disabled={isRunning(a.lastRun) || undefined} onClick={() => (isRunning(a.lastRun) ? undefined : void run(a))}>
                {isRunning(a.lastRun) ? 'Running…' : 'Run'}
              </Button>
              {a.lastRun?.status === 'done' ? (
                <Button size="compact-md" variant="default" data-testid="audit-open" aria-label={`Show the results of ${a.title}`} aria-pressed={a.id === selected} onClick={() => router.replace(`${pathname}?audit=${a.id}`, { scroll: false })}>
                  Results
                </Button>
              ) : null}
            </Group>
          </section>
        ))}
      </SimpleGrid>
      {chosen && done ? (
        <AuditResults key={done.id} auditId={chosen.id} title={chosen.title} runId={done.id}
          version={waivers}
          stale={done.stale}
          onRun={() => {
            followRun.current = true
            void run(chosen)
          }}
          onChanged={waiversChanged}
        />
      ) : chosen && isRunning(chosen.lastRun) ? (
        <Text
          role="status"
          tabIndex={-1}
          ref={(el: HTMLParagraphElement | null) => {
            if (el && followRun.current) {
              followRun.current = false
              el.focus()
            }
          }}
        >
          Results appear here when the run finishes.
        </Text>
      ) : (
        <Text size="sm" c="dimmed">
          Audits only read what GameGrid has already indexed. They never change a file.
        </Text>
      )}
      <WaiversPanel projectId={projectId} titles={Object.fromEntries(list.audits.map((a) => [a.id, a.title]))} version={waivers} onChanged={waiversChanged} />
    </Stack>
  )
}
