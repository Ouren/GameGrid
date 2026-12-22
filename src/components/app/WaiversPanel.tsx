'use client'

import { Button, Group, Stack, Table, TableTbody, TableTd, TableTh, TableThead, TableTr, Text, Title } from '@mantine/core'
import Link from 'next/link'
import React, { useEffect, useRef, useState } from 'react'

import type { WaiverEntry, WaiverPage } from '@/audits/waivers'

import { AUDIT_API } from './auditView'
import { ConfirmAction } from './ConfirmAction'
import { EmptyState } from './EmptyState'
import { Tip } from './Tip'

async function fetchWaivers(projectId: number, cursor: string | null): Promise<WaiverPage | null> {
  try {
    const r = await fetch(`${AUDIT_API}/waivers?project=${projectId}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { cache: 'no-store' })
    const body = (await r.json()) as WaiverPage
    return r.ok && Array.isArray(body.waivers) ? body : null
  } catch {
    return null
  }
}

/**
 * Every finding the user has accepted in this project: why, when, whether it still applies, and a way
 * to take it back. `version` changes when a waiver is added or removed elsewhere on the page.
 */
export function WaiversPanel({ projectId, titles, version, onChanged }: { projectId: number; titles: Record<string, string>; version: number; onChanged: () => void }) {
  const [state, setState] = useState<{ rows: WaiverEntry[]; nextCursor: string | null; failed: boolean } | null>(null)
  const [note, setNote] = useState('')
  const [removing, setRemoving] = useState<number | null>(null)
  const [round, setRound] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    let stale = false
    void fetchWaivers(projectId, null).then((page) => {
      if (!stale) setState({ rows: page?.waivers ?? [], nextCursor: page?.nextCursor ?? null, failed: !page })
    })
    return () => {
      stale = true
    }
  }, [projectId, version, round])

  const more = async () => {
    const cursor = state?.nextCursor
    if (!cursor) return
    const page = await fetchWaivers(projectId, cursor)
    if (!page) return setNote('Could not load more waivers.')
    setState((s) => (s && s.nextCursor === cursor ? { rows: [...s.rows, ...page.waivers], nextCursor: page.nextCursor, failed: false } : s))
    if (!page.nextCursor) heading.current?.focus()
  }

  const remove = async (w: WaiverEntry): Promise<boolean> => {
    if (removing !== null) return false
    setRemoving(w.id)
    let ok = false
    try {
      const r = await fetch(`${AUDIT_API}/waivers/${w.id}`, { method: 'DELETE' })
      // Already gone counts as removed.
      ok = r.ok || r.status === 404
    } catch {
      ok = false
    }
    setRemoving(null)
    if (!ok) {
      setNote(`Could not remove the waiver for ${w.path}.`)
      return false
    }
    heading.current?.focus()
    setNote(`Removed the waiver for ${w.path}.`)
    onChanged()
    return true
  }

  return (
    <section aria-labelledby="waivers-h" data-testid="waivers-panel">
      <Title order={2} size="h3" id="waivers-h" ref={heading} tabIndex={-1} mb="xs">
        Waivers
      </Title>
      <Stack gap="xs" align="flex-start">
        <Text size="sm" c="dimmed">
          Accepted findings stay hidden while the file is unchanged.
        </Text>
        <Text size="sm" role="status" data-testid="waivers-note" style={{ overflowWrap: 'anywhere' }}>
          {note}
        </Text>
        {!state ? (
          <Text size="sm">Loading the waivers&hellip;</Text>
        ) : state.failed ? (
          <Group gap="xs">
            <Text size="sm" c="red" role="alert" data-testid="waivers-error">
              Could not load the waivers.
            </Text>
            <Button size="compact-sm" variant="default" onClick={() => setRound((n) => n + 1)}>
              Try again
            </Button>
          </Group>
        ) : !state.rows.length ? (
          <EmptyState icon="audit" compact testId="waivers-empty">
            No waived findings in this project.
          </EmptyState>
        ) : (
          <Table aria-label="Waived findings, newest first" data-testid="waivers-table">
            <TableThead>
              <TableTr>
                <TableTh scope="col">Audit</TableTh>
                <TableTh scope="col">File</TableTh>
                <TableTh scope="col">Reason</TableTh>
                <TableTh scope="col">When</TableTh>
                <TableTh scope="col">Actions</TableTh>
              </TableTr>
            </TableThead>
            <TableTbody>
              {state.rows.map((w) => (
                <TableTr key={w.id} data-testid="waiver-row" data-active={w.active ? 'true' : 'false'}>
                  <TableTd>
                    {titles[w.auditId] ?? w.auditId}
                    <Text size="xs" c="dimmed">
                      {w.code}
                    </Text>
                  </TableTd>
                  <TableTd style={{ overflowWrap: 'anywhere' }}>
                    <Link prefetch={false} className="gg-link" href={`/files/${w.fileId}`}>
                      {w.path}
                    </Link>
                    {w.active ? null : (
                      <Text size="xs" data-testid="waiver-inactive">
                        <span aria-hidden="true">{'▲'} </span>No longer applies: the file has changed.
                      </Text>
                    )}
                  </TableTd>
                  <TableTd style={{ overflowWrap: 'anywhere' }}>{w.reason}</TableTd>
                  <TableTd>{Number.isFinite(Date.parse(w.at)) ? <time dateTime={w.at}>{new Date(w.at).toLocaleString()}</time> : w.at}</TableTd>
                  <TableTd>
                    <ConfirmAction
                      label="Remove"
                      ariaLabel={`Remove the waiver for ${w.path}`}
                      prompt={`Remove waiver for ${w.path}?`}
                      confirmLabel="Yes, remove"
                      cancelLabel="Keep"
                      size="compact-sm"
                      disabled={removing !== null}
                      loading={removing === w.id}
                      groupLabel={`Remove waiver for ${w.path}`}
                      triggerTestId="waiver-remove"
                      confirmTestId="waiver-remove-confirm"
                      cancelTestId="waiver-remove-keep"
                      wrapTrigger={(button) => <Tip label="Take back this waiver so the finding shows again">{button}</Tip>}
                      onConfirm={() => remove(w)}
                    />
                  </TableTd>
                </TableTr>
              ))}
            </TableTbody>
          </Table>
        )}
        {state?.nextCursor ? (
          <Button size="compact-md" variant="default" data-testid="waivers-more" onClick={() => void more()}>
            Show more waivers
          </Button>
        ) : null}
      </Stack>
    </section>
  )
}
