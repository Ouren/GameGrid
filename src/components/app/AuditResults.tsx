'use client'

import { Button, Checkbox, Group, NativeSelect, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, TextInput, Title } from '@mantine/core'
import Link from 'next/link'
import React, { useEffect, useMemo, useRef, useState } from 'react'

import type { RunFinding, RunPage } from '@/audits/types'
import { MAX_HIGHLIGHT_RULES } from '@/model/highlightSchema'
import type { HighlightRule } from '@/model/highlightSchema'
import { usePrefs } from '@/prefs/PrefsProvider'
import { MAX_PREFS_BYTES } from '@/prefs/constants'

import { AUDIT_API, browserHref, countsText, exportHref, findingsFilter, groupFindings } from './auditView'
import type { GroupFindings } from './auditView'
import { CopyText } from './CopyText'
import { NamingBadge } from './NamingBadge'
import { Hint } from './PageHeader'
import { Tip } from './Tip'

const STATE_WORD = { new: 'New', still: 'Still there', fixed: 'Fixed' } as const
const keyOf = (f: RunFinding) => `${f.code}\0${f.sourceId ?? ''}\0${f.path}`
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`)

async function waiverRequest(method: 'POST' | 'DELETE', body: object): Promise<string | null> {
  try {
    const r = await fetch(`${AUDIT_API}/waivers`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (r.ok) return null
    return ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? 'Could not save the waiver.'
  } catch {
    return 'Could not save the waiver.'
  }
}

function WaiveForm({ finding, onSubmit, onCancel }: { finding: RunFinding; onSubmit: (reason: string) => Promise<string | null>; onCancel: () => void }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <form
      aria-label={`Waive the finding for ${finding.path}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel()
      }}
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy || !reason.trim()) return
        setBusy(true)
        const problem = await onSubmit(reason.trim())
        if (problem) {
          setError(problem)
          setBusy(false)
        }
      }}
    >
      <Group gap="xs" align="flex-end">
        <TextInput size="xs" label="Why is this acceptable?" data-testid="waive-reason" autoFocus maxLength={200} value={reason} onChange={(e) => setReason(e.currentTarget.value)} error={error ?? undefined} />
        <Button size="compact-md" type="submit" loading={busy} disabled={!reason.trim()} data-testid="waive-confirm">
          Waive
        </Button>
        <Button size="compact-md" type="button" variant="subtle" onClick={onCancel}>
          Cancel
        </Button>
      </Group>
      <Text size="xs" c="dimmed">
        It stays hidden until the file changes. You can take it back under Waivers.
      </Text>
    </form>
  )
}

interface Loaded {
  url: string
  page: RunPage | null
}

/**
 * One run's findings: filter by state and severity, group by folder or code, waive with a reason,
 * export, and turn the result into a Files view or a highlight.
 */
export function AuditResults({ auditId, title, runId, version = 0, stale = false, onRun, onChanged }: { auditId: string; title: string; runId: number; version?: number; stale?: boolean; onRun?: () => void; onChanged: () => void }) {
  const { prefs, set } = usePrefs()
  const [state, setState] = useState('')
  const [severity, setSeverity] = useState('')
  const [group, setGroup] = useState<GroupFindings>('none')
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [round, setRound] = useState(0)
  const [more, setMore] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [waiving, setWaiving] = useState<string | null>(null)
  const [lastWaived, setLastWaived] = useState<RunFinding | null>(null)
  const [note, setNote] = useState('')
  const [absolute, setAbsolute] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  /** The finding whose "Waive…" button gets focus back after its form is cancelled. */
  const returnTo = useRef<string | null>(null)

  const q = new URLSearchParams()
  if (state) q.set('status', state)
  if (severity) q.set('severity', severity)
  const url = `${AUDIT_API}/runs/${runId}${q.size ? `?${q.toString()}` : ''}`

  const fetchPage = async (from: string): Promise<RunPage | null> => {
    try {
      const r = await fetch(from, { cache: 'no-store' })
      const body = (await r.json()) as RunPage
      return r.ok && Array.isArray(body.findings) ? body : null
    } catch {
      return null
    }
  }

  useEffect(() => {
    let stale = false
    void fetchPage(url).then((page) => {
      if (!stale) setLoaded({ url, page })
    })
    return () => {
      stale = true
    }
  }, [url, round, version])

  const current = loaded?.url === url ? loaded : null
  const page = current?.page ?? null
  const findings = useMemo(() => page?.findings ?? [], [page?.findings])
  // Either answer may be the newer one: the card list or this run's own page.
  const outOfDate = stale || Boolean(page?.run.stale)

  const showMore = async () => {
    if (!page?.nextCursor || more === 'loading') return
    setMore('loading')
    const next = await fetchPage(`${url}${q.size ? '&' : '?'}cursor=${page.nextCursor}`)
    if (!next) return setMore('failed')
    setMore('idle')
    setLoaded((l) => (l && l.url === url && l.page?.nextCursor === page.nextCursor ? { url, page: { ...next, findings: [...l.page.findings, ...next.findings] } } : l))
    if (!next.nextCursor) heading.current?.focus()
  }

  const reload = () => {
    setRound((n) => n + 1)
    onChanged()
  }
  const waive = async (f: RunFinding, reason: string) => {
    const problem = await waiverRequest('POST', { auditId, code: f.code, fileId: f.fileId, reason })
    if (problem) return problem
    setWaiving(null)
    setLastWaived(f)
    setNote(`Waived the finding for ${f.path}.`)
    heading.current?.focus()
    reload()
    return null
  }
  const undo = async () => {
    const f = lastWaived
    if (!f) return
    const problem = await waiverRequest('DELETE', { auditId, code: f.code, fileId: f.fileId })
    setNote(problem ?? `The finding for ${f.path} is shown again.`)
    if (!problem) {
      setLastWaived(null)
      heading.current?.focus()
      reload()
    }
  }

  const view = useMemo(() => findingsFilter(auditId, findings, severity, state), [auditId, findings, severity, state])
  const groupedFindings = useMemo(() => groupFindings(findings, group), [findings, group])
  // Outside naming, only files in the loaded findings can be named.
  const partial = auditId !== 'naming' && Boolean(page?.nextCursor)
  const cut = view.ok && auditId !== 'naming' && (view.total !== undefined || partial)
  const viewReason = !view.ok
    ? view.reason
    : auditId === 'naming'
      ? 'The Files view shows every file failing now, in all projects, waived ones included.'
      : `${cut ? `Showing the first ${view.filter.clauses.length} files; export for the full list. ` : ''}Files are matched by their path, so a file with the same path in another folder is included.`
  const highlight = () => {
    if (!view.ok) return
    if (prefs.highlights.length >= MAX_HIGHLIGHT_RULES) return setNote(`You can have up to ${MAX_HIGHLIGHT_RULES} highlight rules. Delete one in Settings first.`)
    const rule: HighlightRule = { id: newId(), name: `${title} findings`.slice(0, 60), when: view.filter, style: { icon: 'warn', word: title.slice(0, 24), color: 'orange' } }
    const next = [...prefs.highlights, rule]
    if (new TextEncoder().encode(JSON.stringify({ ...prefs, highlights: next })).length > MAX_PREFS_BYTES - 2048) return setNote('There is no room for another highlight in your settings. Delete a highlight or a naming preset first.')
    set('highlights', next as never)
    setNote(`Added the highlight "${rule.name}". It is listed in Settings > Highlights.`)
  }

  return (
    <section aria-labelledby="audit-results-h" data-testid="audit-results" data-audit={auditId}>
      <Title order={2} size="h3" id="audit-results-h" ref={heading} tabIndex={-1} mb="xs">
        {title}: results
      </Title>
      <Stack gap="sm">
        {outOfDate ? (
          <Group gap="sm" data-testid="audit-stale" role="status" style={{ border: '2px solid var(--mantine-color-orange-7)', borderRadius: 4, padding: '6px 10px' }}>
            <Text size="sm" fw={600}>
              <span aria-hidden="true">{'▲'} </span>
              These results are out of date: run it again
            </Text>
            {onRun ? (
              <Button size="compact-md" data-testid="audit-stale-run" aria-label={`Run ${title} again`} onClick={onRun}>
                Run
              </Button>
            ) : null}
          </Group>
        ) : null}
        <Group gap="sm" align="flex-end">
          <NativeSelect label="Since the run before" data-testid="audit-filter-state" value={state} onChange={(e) => setState(e.currentTarget.value)} data={[{ value: '', label: 'All found now' }, { value: 'new', label: 'New' }, { value: 'still', label: 'Still there' }, { value: 'fixed', label: 'Fixed' }]} />
          <NativeSelect label="Severity" data-testid="audit-filter-severity" value={severity} onChange={(e) => setSeverity(e.currentTarget.value)} data={[{ value: '', label: 'All' }, { value: 'error', label: 'Errors' }, { value: 'warning', label: 'Warnings' }, { value: 'info', label: 'Notes' }]} />
          <NativeSelect label="Group by" data-testid="audit-group" value={group} onChange={(e) => setGroup(e.currentTarget.value as GroupFindings)} data={[{ value: 'none', label: 'No grouping' }, { value: 'folder', label: 'Folder' }, { value: 'code', label: 'Kind of problem' }]} />
        </Group>
        <Group gap="xs" align="center">
          <Tip label="A readable report with a table of findings">
            <Button component="a" href={exportHref(runId, 'md', absolute)} download variant="default" size="compact-md" data-testid="audit-export-md">
              Export Markdown
            </Button>
          </Tip>
          <Tip label="One row per finding, for a spreadsheet">
            <Button component="a" href={exportHref(runId, 'csv', absolute)} download variant="default" size="compact-md" data-testid="audit-export-csv">
              Export CSV
            </Button>
          </Tip>
          <Checkbox size="xs" label="Include full folder paths in exports" checked={absolute} onChange={(e) => setAbsolute(e.currentTarget.checked)} data-testid="audit-export-absolute" />
        </Group>
        <Group gap="xs" align="center">
          {view.ok ? (
            <Button component={Link} prefetch={false} href={browserHref(view.filter)} variant="default" size="compact-md" data-testid="audit-show-files">
              {auditId === 'naming' ? 'Show failing files in browser' : cut ? `Show first ${view.filter.clauses.length} in browser` : 'Show in browser'}
            </Button>
          ) : (
            <Button variant="default" size="compact-md" disabled data-testid="audit-show-files">
              Show in browser
            </Button>
          )}
          <Tip label="Adds a highlight rule that marks these files in the Files list">
            <Button variant="default" size="compact-md" disabled={!view.ok} onClick={highlight} data-testid="audit-highlight">
              {view.ok && cut ? `Highlight first ${view.filter.clauses.length}` : 'Highlight these'}
            </Button>
          </Tip>
          {viewReason && page ? (
            <Text size="xs" c="dimmed" data-testid="audit-view-reason">
              {viewReason}
            </Text>
          ) : null}
        </Group>
        <Text size="sm" role="status" data-testid="audit-summary">
          {!current
            ? 'Loading the findings…'
            : !page
              ? ''
              : `${countsText(page.run.counts)}. ${findings.length}${page.nextCursor ? '+' : ''} shown.${page.waived ? ` ${page.waived} waived and hidden.` : ''}${page.run.truncated ? ' The run found more than it can keep, so the least severe were left out.' : ''}`}
        </Text>
        <Group gap="xs">
          <Text size="sm" role="status" data-testid="audit-note" style={{ overflowWrap: 'anywhere' }}>
            {note}
          </Text>
          {lastWaived ? (
            <Button size="compact-sm" variant="subtle" onClick={() => void undo()} data-testid="waive-undo">
              Undo
            </Button>
          ) : null}
        </Group>
        {current && !page ? (
          <Group gap="xs">
            <Text size="sm" c="red" role="alert" data-testid="audit-error">
              Could not read the findings.
            </Text>
            <Button size="compact-sm" variant="default" onClick={() => setRound((n) => n + 1)}>
              Try again
            </Button>
          </Group>
        ) : null}
        {page && !findings.length ? (
          <Text size="sm" data-testid="audit-empty">
            {state || severity ? 'No findings match these filters.' : page.run.status === 'done' ? 'Nothing found.' : 'This run has no findings.'}
          </Text>
        ) : null}
        {findings.some((f) => f.fileId !== undefined && f.state !== 'fixed') ? <Hint>If a finding is acceptable, waive it and give a reason. That hides it until the file changes.</Hint> : null}
        {findings.length ? (
          <Table aria-label={`${title} findings`} data-testid="audit-table">
            <TableThead>
              <TableTr>
                <TableTh scope="col">Severity</TableTh>
                <TableTh scope="col">File</TableTh>
                <TableTh scope="col">Problem</TableTh>
                <TableTh scope="col">Suggestion</TableTh>
                <TableTh scope="col">Actions</TableTh>
              </TableTr>
            </TableThead>
            <TableTbody>
              {groupedFindings.map((g) => (
                <React.Fragment key={g.label ?? 'all'}>
                  {g.label !== null ? (
                    <TableTr data-testid="audit-group-row">
                      <TableTh colSpan={5} scope="colgroup" style={{ overflowWrap: 'anywhere' }}>
                        {g.label} ({g.findings.length})
                      </TableTh>
                    </TableTr>
                  ) : null}
                  {g.findings.map((f) => (
                    <TableTr key={keyOf(f)} data-testid="audit-finding" data-code={f.code} data-state={f.state} data-path={f.path}>
                      <TableTd>
                        <NamingBadge severity={f.severity} word={f.severity} testId="audit-severity" />
                        <Text size="xs">{STATE_WORD[f.state]}</Text>
                      </TableTd>
                      <TableTd style={{ overflowWrap: 'anywhere' }}>
                        {f.fileId !== undefined && f.state !== 'fixed' ? (
                          <Link className="gg-link" prefetch={false} href={`/files/${f.fileId}`}>
                            {f.path}
                          </Link>
                        ) : (
                          f.path
                        )}
                      </TableTd>
                      <TableTd style={{ overflowWrap: 'anywhere' }}>{f.message}</TableTd>
                      <TableTd style={{ overflowWrap: 'anywhere' }}>
                        {f.suggestion ? (
                          <>
                            {f.suggestion} <CopyText text={f.suggestion} ariaLabel={`Copy the suggestion for ${f.path}`} />
                          </>
                        ) : null}
                      </TableTd>
                      <TableTd>
                        {f.fileId !== undefined && f.state !== 'fixed' ? (
                          waiving === keyOf(f) ? (
                            <WaiveForm
                              finding={f}
                              onSubmit={(reason) => waive(f, reason)}
                              onCancel={() => {
                                returnTo.current = keyOf(f)
                                setWaiving(null)
                              }}
                            />
                          ) : (
                            <Button
                              ref={(el: HTMLButtonElement | null) => {
                                if (el && returnTo.current === keyOf(f)) {
                                  returnTo.current = null
                                  el.focus()
                                }
                              }}
                              size="compact-sm" variant="subtle" data-testid="waive-open" aria-label={`Waive the finding for ${f.path}`} onClick={() => setWaiving(keyOf(f))}>
                              Waive&hellip;
                            </Button>
                          )
                        ) : null}
                      </TableTd>
                    </TableTr>
                  ))}
                </React.Fragment>
              ))}
            </TableTbody>
          </Table>
        ) : null}
        {page?.nextCursor ? (
          <Group>
            <Button variant="default" size="compact-md" aria-disabled={more === 'loading' || undefined} onClick={() => void showMore()} data-testid="audit-more">
              {more === 'loading' ? 'Loading more…' : 'Show more findings'}
            </Button>
            {more === 'failed' ? (
              <Text size="sm" c="red" role="alert">
                Could not load more.
              </Text>
            ) : null}
          </Group>
        ) : null}
      </Stack>
    </section>
  )
}
