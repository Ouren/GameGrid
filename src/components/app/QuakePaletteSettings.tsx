'use client'

/**
 * Settings > Quake palette: which palette a project's .map and .wad previews use (docs/engines/quake.md
 * "As built (1b-4)"). It shows the current project, or the one a preview's link names (`?palette=`,
 * which only this section follows). GET and PUT /quake/palette; what is worked out and said is in
 * quakePaletteView.ts. Nothing is saved before the button: arrow keys move through radios, and each
 * save reads a file. A reply is applied only while the section still shows the project that was asked
 * about, and only if nothing was asked after it. Names and paths are React text.
 */
import { Button, Group, Radio, Stack, Text, Title } from '@mantine/core'
import { useRouter, useSearchParams } from 'next/navigation'
import React, { useCallback, useEffect, useId, useRef, useState } from 'react'

import { displayText } from '@/engine/quake/text'
import type { PaletteView } from '@/preview/quakePaletteHttp'

import {
  ADDON_LABEL,
  ARRIVAL_MAX_MS,
  ARRIVAL_QUIET_MS,
  AUTOMATIC_HELP,
  candidateLimit,
  chosenNote,
  INTRO,
  isListed,
  joinsCurrent,
  linkedProject,
  LOAD_FAILED,
  loadedStatus,
  LOOKING,
  OTHER_SOURCE,
  RELOAD_TIP,
  SAVE_FAILED,
  saveBlock,
  savedSelection,
  savedStatus,
  selectableOf,
  type Selection,
  uncheckedNames,
  unusableLine,
  viewOf,
} from './quakePaletteView'
import { Tip } from './Tip'

const HEADING_ID = 'h-quake-palette'
const ARRIVAL_STEP_MS = 100

interface State {
  /** The project shown, and asked about. */
  target: number
  view: PaletteView | null
  busy: 'loading' | 'saving' | null
  status: string
  loadFailed: boolean
  saveError: string | null
  /** A selection that is not saved; null: the radios show the saved choice. */
  picked: Selection | null
}

const fresh = (target: number): State => ({ target, view: null, busy: 'loading', status: '', loadFailed: false, saveError: null, picked: null })

/** The unsaved selection after a new list: kept while it is listed and is not what is saved. */
const keptPick = (view: PaletteView, picked: Selection | null): Selection | null => (picked !== null && picked !== savedSelection(view) && isListed(view, picked) ? picked : null)

const palettePath = (project: number) => `/quake/palette?project=${project}`

const SourcesLink = ({ children = 'Sources page' }: { children?: React.ReactNode }) => (
  <a className="gg-link" href="/sources">
    {children}
  </a>
)

/**
 * Coming from a link to this section: the sections above load late and push it down, so the scroll and
 * the focus wait until the heading has stayed put. Once for each arrival, and never after the user has
 * typed, clicked or scrolled.
 */
function useArrival(heading: React.RefObject<HTMLHeadingElement | null>, section: React.RefObject<HTMLElement | null>) {
  const done = useRef(false)
  useEffect(() => {
    if (done.current || window.location.hash !== `#${HEADING_ID}`) return
    const acts = ['keydown', 'pointerdown', 'wheel', 'touchstart']
    let last = Number.NaN
    let quiet = 0
    let waited = 0
    let timer: ReturnType<typeof setInterval> | null = null
    const stop = () => {
      if (timer !== null) clearInterval(timer)
      timer = null
      for (const type of acts) window.removeEventListener(type, userActed, true)
    }
    function userActed() {
      done.current = true
      stop()
    }
    for (const type of acts) window.addEventListener(type, userActed, { capture: true, passive: true })
    timer = setInterval(() => {
      const node = heading.current
      const page = section.current?.parentElement
      if (!node || !page) return
      // Where the heading is in the page, whatever is scrolled.
      const top = node.getBoundingClientRect().top - page.getBoundingClientRect().top
      quiet = Math.abs(top - last) < 1 ? quiet + ARRIVAL_STEP_MS : 0
      last = top
      waited += ARRIVAL_STEP_MS
      if (quiet < ARRIVAL_QUIET_MS && waited < ARRIVAL_MAX_MS) return
      done.current = true
      stop()
      node.scrollIntoView?.({ block: 'start' })
      node.focus({ preventScroll: true })
    }, ARRIVAL_STEP_MS)
    return stop
  }, [heading, section])
}

/**
 * After a save. Next keeps pages it has shown and gives them back unchanged on browser Back, so a
 * preview would come back in the old colours. A refresh makes it forget them. Rendered only inside
 * the app: there is no router to ask elsewhere.
 */
function ForgetKeptPages() {
  const router = useRouter()
  const done = useRef(false)
  useEffect(() => {
    if (done.current) return
    done.current = true
    router.refresh()
  }, [router])
  return null
}

/** Captures Next's router when mounted inside the app so a save can refresh even if the card unmounts mid-flight. */
function RouterBridge({ onRouter }: { onRouter: (router: ReturnType<typeof useRouter>) => void }) {
  const router = useRouter()
  useEffect(() => {
    onRouter(router)
  }, [onRouter, router])
  return null
}

export function QuakePaletteSettings({ project }: { project: { id: number; name: string } }) {
  /** Saves that the server took when no imperative router ref was captured yet. */
  const [saves, setSaves] = useState(0)
  const routerRef = useRef<ReturnType<typeof useRouter> | null>(null)
  const captureRouter = useCallback((router: ReturnType<typeof useRouter>) => {
    routerRef.current = router
  }, [])
  const params = useSearchParams()
  // Without Next's router (a test that renders a part of Settings) there are no search params to ask.
  const raw = params ? params.get('palette') : typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('palette')
  /** The value of `?palette=` that no longer counts: unknown, left by the button, or older than a project change. */
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [seenCurrent, setSeenCurrent] = useState(project.id)
  if (seenCurrent !== project.id) {
    setSeenCurrent(project.id)
    setDismissed(raw)
  }
  const linked = raw !== null && raw === dismissed ? null : linkedProject(raw)
  const target = linked ?? project.id

  const [state, setState] = useState(() => fresh(target))
  // Another project: nothing of the last one stays, not even for one frame.
  if (state.target !== target) setState(fresh(target))

  const heading = useRef<HTMLHeadingElement>(null)
  const section = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  /** Each request's number: only the latest one's reply is applied. */
  const asked = useRef(0)
  const loading = useRef<AbortController | null>(null)
  const saving = useRef(false)
  /** The project on the page now; null once the section is gone. */
  const shown = useRef<number | null>(null)
  const announcement = useRef<{ target: number; text: string } | null>(null)
  const latest = useRef({ current: project.id, raw })
  useEffect(() => {
    latest.current = { current: project.id, raw }
  }, [project.id, raw])
  const noteId = useId()
  const reasonId = useId()
  const ids = useId()
  useArrival(heading, section)

  useEffect(() => {
    if (dismissed === null) return
    const url = new URL(window.location.href)
    if (!url.searchParams.has('palette')) return
    url.searchParams.delete('palette')
    // Next's router follows the history it is given: nothing is loaded again and nothing scrolls.
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  }, [dismissed])

  /** Applies to the state only while it still shows that project. */
  const update = useCallback((id: number, change: (before: State) => Partial<State>) => setState((before) => (before.target === id ? { ...before, ...change(before) } : before)), [])

  const load = useCallback(
    async (id: number) => {
      const mine = ++asked.current
      loading.current?.abort()
      const abort = new AbortController()
      loading.current = abort
      const prefix = announcement.current?.target === id ? `${announcement.current.text} ` : ''
      update(id, () => ({ busy: 'loading', status: prefix + LOOKING, loadFailed: false, saveError: null }))
      let view: PaletteView | null = null
      let unknown = false
      try {
        const reply = await fetch(palettePath(id), { cache: 'no-store', signal: abort.signal })
        unknown = reply.status === 404
        if (reply.ok) view = viewOf(await reply.json())
      } catch {
        // said below
      }
      if (mine !== asked.current) return
      // A link to a project that is not there means the current one.
      if (unknown && id !== latest.current.current) return setDismissed(latest.current.raw)
      announcement.current = null
      if (!view) return update(id, () => ({ busy: null, status: prefix.trim(), loadFailed: true }))
      const got = view
      update(id, (before) => ({ view: got, busy: null, status: prefix + loadedStatus(got), picked: keptPick(got, before.picked) }))
    },
    [update],
  )

  useEffect(() => {
    // A counter, not a node: the cleanup must change the one the requests compare with.
    const requests = asked
    shown.current = target
    // After a frame of its own, so that the status region is there, empty, before it is filled.
    const timer = setTimeout(() => void load(target), 0)
    return () => {
      clearTimeout(timer)
      requests.current++
      loading.current?.abort()
      saving.current = false
      shown.current = null
    }
  }, [target, load])

  const view = state.view
  // A new list starts at its top, which can hide the filled radio and read as if nothing were saved.
  // Only the list is scrolled: the page and the focus stay where they are.
  useEffect(() => {
    const box = list.current
    const row = box?.querySelector('input:checked')?.closest('[data-palette-row]')
    if (!box || !row) return
    const outer = box.getBoundingClientRect()
    const inner = row.getBoundingClientRect()
    if (inner.top < outer.top) box.scrollTop -= outer.top - inner.top
    else if (inner.bottom > outer.bottom) box.scrollTop += inner.bottom - outer.bottom
  }, [view])
  const selection = view ? (state.picked ?? savedSelection(view)) : null
  const blocked = view ? saveBlock(view, selection) : null
  const isSaving = state.busy === 'saving'

  const save = async () => {
    // The ref: a second click can come before the page shows that the first one counts.
    // Not while the list is being looked up: the save would take the place of that reply.
    if (!view || selection === null || blocked || saving.current || state.busy === 'loading') return
    saving.current = true
    const id = state.target
    const mine = ++asked.current
    loading.current?.abort()
    update(id, () => ({ busy: 'saving', status: '', saveError: null, loadFailed: false }))
    let saved: PaletteView | null = null
    let why = SAVE_FAILED
    try {
      const reply = await fetch(palettePath(id), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileRecordId: selection === 'auto' ? null : selection }) })
      const body = (await reply.json()) as { error?: unknown } | null
      if (reply.ok) saved = viewOf(body)
      else if (typeof body?.error === 'string' && body.error !== '') why = displayText(body.error)
    } catch {
      // the general sentence
    }
    // Whatever is shown by now, the app's pages are old. Call router.refresh() imperatively so
    // switching Settings categories right after saving still invalidates Back-navigation pages.
    if (saved) {
      if (routerRef.current) routerRef.current.refresh()
      else setSaves((n) => n + 1)
    }
    // The section shows another project by now, or is gone.
    if (mine !== asked.current) {
      // Or this project again, with a list that may be older than the save: look once more.
      if (saved && shown.current === id && !saving.current) void load(id)
      return
    }
    saving.current = false
    if (!saved) return update(id, () => ({ busy: null, saveError: why }))
    const got = saved
    // A selection made while saving is not the one that was saved.
    update(id, (before) => ({ view: got, busy: null, status: savedStatus(got), picked: keptPick(got, before.picked === selection ? null : before.picked) }))
  }

  // While saving, what is saved is about to change: the pick is kept as made, and the reply sorts it out.
  const pick = (next: Selection) => update(state.target, (before) => ({ picked: before.busy !== 'saving' && before.view && next === savedSelection(before.view) ? null : next, status: '', saveError: null, loadFailed: false }))

  const showCurrent = () => {
    announcement.current = { target: project.id, text: `Now showing the palette for ${displayText(project.name)}.` }
    setDismissed(raw)
    heading.current?.focus({ preventScroll: true })
  }

  const elsewhere = target !== project.id
  const current = displayText(project.name)
  const name = view ? displayText(view.project.name) : elsewhere ? null : current
  const note = view ? chosenNote(view) : null
  const join = elsewhere && name !== null ? ` ${joinsCurrent(name, current)}` : ''
  const limit = view ? candidateLimit(view) : null
  const selectable = view ? selectableOf(view) : []
  const unusable = view ? view.candidates.filter((c) => !c.selectable) : []

  const radio = (value: Selection, label: string, help: React.ReactNode) => (
    <div key={value} data-palette-row="">
    <Radio
      name="quake-palette"
      value={String(value)}
      label={<span style={{ overflowWrap: 'anywhere' }}>{label}</span>}
      // Mantine ties the description to the radio with aria-describedby.
      description={<span style={{ overflowWrap: 'anywhere' }}>{help}</span>}
      checked={selection === value}
      onChange={() => pick(value)}
      data-testid={value === 'auto' ? 'quake-palette-auto' : 'quake-palette-candidate'}
    />
    </div>
  )

  return (
    <section ref={section} aria-labelledby={HEADING_ID} data-testid="settings-quake-palette">
      {params ? <RouterBridge onRouter={captureRouter} /> : null}
      {params && saves > 0 ? <ForgetKeptPages key={saves} /> : null}
      <Group justify="space-between" mb="xs" maw={560}>
        <Title order={3} size="h4" id={HEADING_ID} ref={heading} tabIndex={-1} style={{ scrollMarginTop: 16 }}>
          Quake palette
        </Title>
        <Tip label={RELOAD_TIP}>
          <Button size="compact-sm" variant="default" data-testid="quake-palette-reload" aria-disabled={state.busy ? true : undefined} data-disabled={state.busy ? true : undefined} onClick={() => (state.busy ? undefined : void load(state.target))}>
            Reload
          </Button>
        </Tip>
      </Group>
      <Stack gap="sm" maw={560}>
        {name !== null ? (
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
            For the project <strong>{name}</strong>. Applies to .map and .wad files in {name}’s folders.
          </Text>
        ) : null}
        {elsewhere && (view || state.loadFailed) ? (
          <div>
            <Text size="sm" mb={4} style={{ overflowWrap: 'anywhere' }}>
              Showing {name ?? 'another project'}, from your link. Your current project is {current}; the other sections use it.
            </Text>
            <Button size="compact-sm" variant="default" onClick={showCurrent}>
              Show the palette for {current}
            </Button>
          </div>
        ) : null}
        <Text size="sm" c="dimmed">
          {INTRO}
        </Text>
        {state.loadFailed ? (
          <Text size="sm" c="red" role="alert">
            {LOAD_FAILED}
          </Text>
        ) : null}
        {view && !view.hasFolders ? (
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
            {name} has no folders yet. Add one, or choose {name} for one, on the <SourcesLink />.{join} A folder belongs to one project, so choosing {name} for a folder takes it out of its old project.
          </Text>
        ) : null}
        {view && view.unchecked.length > 0 ? (
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
            Some folders could not be checked: {uncheckedNames(view.unchecked)}. See the <SourcesLink />, then press Reload.
          </Text>
        ) : null}
        {note !== null ? (
          <p role="note" id={noteId} data-testid="quake-palette-chosen-note" style={{ margin: 0, padding: '8px 12px', border: '2px solid #e8590c', borderRadius: 6, fontSize: 'var(--mantine-font-size-sm)', overflowWrap: 'anywhere' }}>
            {note}
          </p>
        ) : null}
        {view && view.hasFolders ? (
          <>
            <fieldset aria-describedby={note !== null ? noteId : undefined} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
              <legend style={{ padding: 0, marginBottom: 6, fontWeight: 600, fontSize: 'var(--mantine-font-size-sm)' }}>Palette</legend>
              <Stack gap="xs" ref={list} data-testid="quake-palette-list" style={{ maxHeight: 320, overflowY: 'auto', padding: 4 }}>
                {radio('auto', 'Automatic', AUTOMATIC_HELP)}
                {selectable.map((c) =>
                  radio(
                    c.fileRecordId,
                    displayText(c.relPath),
                    c.addon ? (
                      <>
                        {displayText(c.sourceName)}
                        <br />
                        {ADDON_LABEL}
                      </>
                    ) : (
                      displayText(c.sourceName)
                    ),
                  ),
                )}
              </Stack>
              <Text size="xs" c="dimmed" mt={6}>
                {OTHER_SOURCE}
              </Text>
            </fieldset>
            {unusable.length > 0 ? (
              <div>
                <Text size="sm" fw={600} id={`${ids}-unusable`}>
                  Cannot be used
                </Text>
                <ul aria-labelledby={`${ids}-unusable`} style={{ margin: 0, paddingLeft: 18, overflowWrap: 'anywhere' }}>
                  {unusable.map((c) => (
                    <li key={c.fileRecordId}>
                      <Text size="sm">{unusableLine(c)}</Text>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {limit !== null ? <Text size="sm">{limit}</Text> : null}
            {view.candidates.length === 0 ? (
              <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                No palette file was found in {name}’s indexed folders. Put the extracted palette.lmp in a folder of its own and add that folder to {name} on the <SourcesLink />.{join} When the folder has finished scanning, press Reload, select the file, and press Save palette
                choice. Files your ignore rules or .gitignore leave out are not listed.
              </Text>
            ) : null}
            <div>
              <Button
                data-testid="quake-palette-save"
                aria-disabled={blocked || state.busy ? true : undefined}
                data-disabled={blocked || state.busy ? true : undefined}
                aria-describedby={blocked && !isSaving ? reasonId : undefined}
                onClick={() => void save()}
              >
                {isSaving ? 'Saving…' : 'Save palette choice'}
              </Button>
              {blocked && !isSaving ? (
                <Text size="xs" c="dimmed" mt={4} id={reasonId}>
                  {blocked}
                </Text>
              ) : null}
              {state.saveError !== null ? (
                <Text size="sm" c="red" role="alert" mt={4}>
                  {state.saveError}
                </Text>
              ) : null}
            </div>
          </>
        ) : null}
        <Text size="sm" role="status" data-testid="quake-palette-status" style={{ overflowWrap: 'anywhere' }}>
          {state.status}
        </Text>
      </Stack>
    </section>
  )
}
