'use client'

import { Alert, Button, Checkbox, Code, Group, NativeSelect, Stack, Text, TextInput, Textarea, Title } from '@mantine/core'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { CHAR_SETS, MAX_RULES, SCOPE_CLASSES, SEVERITIES, emptySchema, parseNamingSchema } from '@/naming/schema'
import type { NamingRule, NamingSchema, SchemaIssue } from '@/naming/schema'
import { usePrefs } from '@/prefs/PrefsProvider'
import { MAX_NAMING_PRESETS, MAX_PREFS_BYTES } from '@/prefs/schema'
import type { NamingPreset } from '@/prefs/schema'

import { NamingBadge } from './NamingBadge'
import { NoProjectFolders } from './NoProjectFolders'
import { Hint } from './PageHeader'
import { Tip } from './Tip'
import { blankDraft, draftOf, patternError, ruleOf } from './namingDraft'
import type { RuleDraft } from './namingDraft'

const PREVIEW_DELAY_MS = 400
const CHAR_LABEL: Record<(typeof CHAR_SETS)[number], string> = { 'ascii-safe': 'Safe ASCII (A-Z a-z 0-9 _ - .)', ascii: 'Any ASCII', any: 'Any character' }

interface Active {
  active: NamingSchema
  source: 'repo' | 'app'
  appSchema: NamingSchema
  repoError?: string
  appError?: string
}

interface Preview {
  matched: number
  passed: number
  failed: number
  samples: { path: string; problems: { code: string; message: string }[]; suggestion?: string }[]
}

const issueText = (issues: SchemaIssue[] | undefined, fallback: string) => (issues?.length ? issues.map((i) => `${i.path || 'schema'}: ${i.message}${i.column ? ` (column ${i.column})` : ''}`).join('; ') : fallback)

/** Saves a text as a file the user chooses where to keep. */
function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}
const fileName = (label: string) => `${label.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'naming'}.naming.json`

/** The live preview of one rule: how many files it covers and passes, and some that fail. */
function RulePreview({ projectId, rule, hasFolders }: { projectId: number; rule: NamingRule | null; hasFolders: boolean }) {
  // With no folder in the project there is nothing to count.
  const body = rule && hasFolders ? JSON.stringify({ project: projectId, rule }) : null
  const [result, setResult] = useState<{ body: string; preview: Preview | null; error: string | null } | null>(null)

  useEffect(() => {
    if (!body) return
    const abort = new AbortController()
    const timer = setTimeout(async () => {
      let preview: Preview | null = null
      let error: string | null = null
      try {
        const r = await fetch('/naming/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: abort.signal })
        const json = (await r.json()) as Preview & { error?: string; issues?: SchemaIssue[] }
        if (r.ok && Array.isArray(json.samples)) preview = json
        else error = issueText(json.issues, json.error ?? 'The preview failed.')
      } catch {
        if (abort.signal.aborted) return
        error = 'The preview failed.'
      }
      if (!abort.signal.aborted) setResult({ body, preview, error })
    }, PREVIEW_DELAY_MS)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [body])

  const current = result && result.body === body ? result : null
  const p = current?.preview
  const status = !hasFolders
    ? 'No preview: this project has no folders.'
    : !body
    ? 'The preview starts when the rule is complete.'
    : !current
      ? 'Checking your files…'
      : current.error
        ? current.error
        : `${p!.matched} files in scope: ${p!.passed} pass, ${p!.failed} fail.${p!.matched === 0 ? ' Check the folders, classes and extensions.' : ''}`

  return (
    <section aria-labelledby="naming-preview-h" data-testid="naming-preview">
      <Title order={4} id="naming-preview-h" size="h5">
        Live preview
      </Title>
      <Text size="sm" role="status" data-testid="naming-preview-counts" c={current?.error ? 'red' : undefined}>
        {status}
      </Text>
      <Text size="xs" c="dimmed">
        This rule on its own. In the saved schema, a file goes to the first rule whose scope covers it.
      </Text>
      {p && p.samples.length ? (
        <>
          <Text size="sm" fw={600} mt={6}>
            {p.failed > p.samples.length ? `${p.samples.length} of the ${p.failed} failing files` : 'Failing files'}
          </Text>
          <ul aria-label="Sample failures" style={{ margin: 0, paddingLeft: 18, maxHeight: 260, overflow: 'auto' }} tabIndex={0}>
            {p.samples.map((s) => (
              <li key={s.path} data-testid="naming-sample" style={{ overflowWrap: 'anywhere' }}>
                <Text size="sm">{s.path}</Text>
                <Text size="xs" c="dimmed">
                  {s.problems.map((x) => x.message).join('; ')}
                  {s.suggestion ? ` Suggested name: ${s.suggestion}` : ''}
                </Text>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  )
}

function RuleEditor({ projectId, hasFolders, initial, isNew, others, saving, error, onSave, onCancel }: { projectId: number; hasFolders: boolean; initial: RuleDraft; isNew: boolean; others: NamingRule[]; saving: boolean; error: string | null; onSave: (r: NamingRule) => void; onCancel: () => void }) {
  const [d, setD] = useState(initial)
  const [tried, setTried] = useState(false)
  const put = (patch: Partial<RuleDraft>) => setD((x) => ({ ...x, ...patch }))
  const built = ruleOf(d)
  const errors: Record<string, string> = built.ok ? {} : built.errors
  if (others.some((r) => r.id === d.id.trim())) errors.id = 'Another rule already has this id.'
  const bad = patternError(d.pattern)
  /** Pattern errors show as you type; the rest after a try to save. */
  const shown = (field: string) => (tried ? errors[field] : undefined)

  return (
    <form
      aria-label={isNew ? 'New naming rule' : `Edit rule ${initial.id}`}
      data-testid="naming-editor"
      onSubmit={(e) => {
        e.preventDefault()
        setTried(true)
        if (built.ok && !errors.id) onSave(built.rule)
      }}
      style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 4, padding: 12 }}
    >
      <Stack gap="sm">
        <Title order={3} size="h4">
          {isNew ? 'New rule' : 'Edit rule'}
        </Title>
        <TextInput
          label="Pattern"
          description="The whole file name. Tokens are written {name:style}."
          data-testid="naming-pattern"
          autoFocus
          spellCheck={false}
          maxLength={256}
          value={d.pattern}
          onChange={(e) => put({ pattern: e.currentTarget.value })}
          error={bad ? `Column ${bad.column}: ${bad.message}` : shown('pattern')}
          styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
        />
        {bad ? (
          <div data-testid="naming-pattern-error">
            <span className="gg-sr">Column {bad.column}</span>
            <Code block aria-hidden="true">{`${d.pattern}\n${' '.repeat(Math.max(0, bad.column - 1))}^`}</Code>
          </div>
        ) : null}
        <details>
          <summary>Pattern help, with an example</summary>
          <Text size="sm" mt={4}>
            Words: <Code>{'{asset:pascal}'}</Code> (snake, kebab, pascal, camel, lower, upper, any). Numbers: <Code>{'{n:###}'}</Code> or <Code>{'{lod:LOD#}'}</Code> (# is the least number of digits). Choices: <Code>{'{map:D|N|R}'}</Code>. A ? after the name makes a part optional: <Code>{'{variant?:lower}'}</Code>.
          </Text>
          <Text size="sm" mt={4}>
            Example (for illustration only): <Code>{'T_{asset:pascal}_{map:D|N|R|M|AO}.{ext:png|tga}'}</Code> accepts T_Barrel_N.png.
          </Text>
        </details>
        <TextInput label="Description" description="Shown to people next to a file that fails." data-testid="naming-description" maxLength={500} value={d.description} onChange={(e) => put({ description: e.currentTarget.value })} error={shown('description')} />
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend>
            <Text size="sm" fw={600} span>
              Which files it covers
            </Text>
          </legend>
          <Stack gap="xs">
            <Textarea label="Folders" description="One pattern per line, such as Art/Textures/**. Empty means any folder." data-testid="naming-folders" autosize minRows={2} maxRows={6} value={d.folders} onChange={(e) => put({ folders: e.currentTarget.value })} error={shown('folders')} />
            <Checkbox.Group label="File classes" description="With no class and no extension, every file in those folders is covered." value={d.classes} onChange={(v) => put({ classes: v as RuleDraft['classes'] })}>
              <Group gap="sm" mt={4}>
                {SCOPE_CLASSES.map((c) => (
                  <Checkbox key={c} value={c} label={c} data-testid={`naming-class-${c}`} />
                ))}
              </Group>
            </Checkbox.Group>
            <TextInput label="Extensions" description="Such as png, tga" data-testid="naming-extensions" value={d.extensions} onChange={(e) => put({ extensions: e.currentTarget.value })} error={shown('extensions')} />
          </Stack>
        </fieldset>
        <Group align="flex-start" gap="sm">
          <NativeSelect label="Allowed characters" data-testid="naming-chars" value={d.chars} onChange={(e) => put({ chars: e.currentTarget.value as RuleDraft['chars'] })} data={CHAR_SETS.map((c) => ({ value: c, label: CHAR_LABEL[c] }))} />
          <TextInput label="Longest name" description="Characters; empty for no limit" data-testid="naming-length" inputMode="numeric" value={d.maxLength} onChange={(e) => put({ maxLength: e.currentTarget.value })} error={shown('maxLength')} />
          <NativeSelect label="Severity" data-testid="naming-severity" value={d.severity} onChange={(e) => put({ severity: e.currentTarget.value as RuleDraft['severity'] })} data={[...SEVERITIES]} />
          <TextInput label="Rule id" description="Unique among the rules" data-testid="naming-id" maxLength={64} value={d.id} onChange={(e) => put({ id: e.currentTarget.value })} error={tried || errors.id?.startsWith('Another') ? errors.id : undefined} />
        </Group>
        <RulePreview projectId={projectId} hasFolders={hasFolders} rule={built.ok ? built.rule : null} />
        {tried && (!built.ok || errors.id) ? (
          <Text size="sm" c="red" role="alert" data-testid="naming-editor-invalid">
            Fix the marked fields to save: {Object.values(errors)[0]}
          </Text>
        ) : null}
        {error ? (
          <Text size="sm" c="red" role="alert" data-testid="naming-save-error">
            {error}
          </Text>
        ) : null}
        <Group gap="xs">
          <Button type="submit" loading={saving} data-testid="naming-save">
            Save rule
          </Button>
          <Button type="button" variant="subtle" onClick={onCancel}>
            Cancel
          </Button>
        </Group>
      </Stack>
    </form>
  )
}

function Presets({ current, locked, onApply }: { current: NamingSchema; locked: boolean; onApply: (s: NamingSchema) => Promise<boolean> }) {
  const { prefs, set } = usePrefs()
  const presets = prefs.naming.presets
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const [asking, setAsking] = useState<{ name: string; action: 'apply' | 'delete' } | null>(null)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const say = (t: string, bad = false) => setMsg({ text: t, bad })

  /** Adds a preset, or says why it cannot be kept. */
  const keep = (rawName: string, schema: NamingSchema): boolean => {
    const n = rawName.trim()
    let problem: string | null = null
    if (!n) problem = 'Give the preset a name.'
    else if (presets.some((p) => p.name.toLowerCase() === n.toLowerCase())) problem = 'A preset with that name already exists.'
    else if (presets.length >= MAX_NAMING_PRESETS) problem = `You can keep up to ${MAX_NAMING_PRESETS} presets. Delete one first.`
    else {
      const next: NamingPreset[] = [...presets, { name: n, schema }]
      // All settings share one size limit; past it the server would refuse every later save.
      if (new TextEncoder().encode(JSON.stringify({ ...prefs, naming: { presets: next } })).length > MAX_PREFS_BYTES - 2048) problem = 'There is no room for this preset in your settings. Delete another preset first, or keep it as an exported file.'
      else {
        set('naming', { presets: next })
        setName('')
        say(`Saved preset "${n}".`)
        return true
      }
    }
    say(problem, true)
    return false
  }

  const importText = (raw: string, label: string) => {
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      return say('That is not JSON.', true)
    }
    const parsed = parseNamingSchema(json)
    if (!parsed.ok) return say(`That is not a naming schema: ${issueText(parsed.issues, 'unknown problem')}`, true)
    if (keep(name || label, parsed.schema)) setText('')
  }

  return (
    <section aria-labelledby="naming-presets-h" data-testid="naming-presets">
      <Title order={3} size="h4" id="naming-presets-h">
        Presets
      </Title>
      <Text size="sm" c="dimmed" mb="xs">
        Your own saved schemas, kept with this profile. Use them in other projects, or share them as files.
      </Text>
      <Stack gap="xs">
        <Group gap="xs" align="flex-end">
          <TextInput label="Preset name" data-testid="naming-preset-name" maxLength={60} value={name} onChange={(e) => setName(e.currentTarget.value)} />
          <Button variant="default" data-testid="naming-preset-save" disabled={!current.rules.length} onClick={() => keep(name, current)}>
            Save current schema as preset
          </Button>
          <Tip label="Save the current rules as a JSON file">
            <Button variant="default" data-testid="naming-export" disabled={!current.rules.length} onClick={() => download(fileName('naming'), JSON.stringify(current, null, 2))}>
              Export current schema
            </Button>
          </Tip>
        </Group>
        {current.rules.length ? null : <Hint>Saving or exporting the current schema needs at least one rule.</Hint>}
        {presets.length ? (
          <ul aria-label="Saved presets" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 260, overflow: 'auto' }}>
            {presets.map((p) => (
              <li key={p.name} data-testid="naming-preset" data-name={p.name} style={{ borderBottom: '1px solid var(--mantine-color-default-border)', padding: '4px 0' }}>
                {asking?.name === p.name ? (
                  <Group gap="xs" role="group" aria-label={`${asking.action === 'apply' ? 'Apply' : 'Delete'} preset ${p.name}?`}>
                    <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                      {asking.action === 'apply' ? `Replace this project's ${current.rules.length} rules with "${p.name}"?` : `Delete preset "${p.name}"?`}
                    </Text>
                    <Button
                      size="compact-sm"
                      color={asking.action === 'delete' ? 'red' : undefined}
                      data-testid="naming-preset-confirm"
                      onClick={async () => {
                        const action = asking.action
                        setAsking(null)
                        if (action === 'delete') {
                          set('naming', { presets: presets.filter((x) => x.name !== p.name) })
                          say(`Deleted preset "${p.name}".`)
                        } else if (await onApply(p.schema)) say(`Applied preset "${p.name}".`)
                      }}
                    >
                      {asking.action === 'apply' ? 'Replace rules' : 'Delete'}
                    </Button>
                    <Button size="compact-sm" variant="subtle" autoFocus onClick={() => setAsking(null)}>
                      Cancel
                    </Button>
                  </Group>
                ) : (
                  <Group gap="xs" wrap="nowrap">
                    <Text size="sm" style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                      {p.name} <Text span size="xs" c="dimmed">({p.schema.rules.length} rules)</Text>
                    </Text>
                    <Button size="compact-sm" variant="subtle" data-testid="naming-preset-apply" disabled={locked} aria-label={`Apply preset ${p.name}`} onClick={() => (current.rules.length ? setAsking({ name: p.name, action: 'apply' }) : void onApply(p.schema).then((ok) => ok && say(`Applied preset "${p.name}".`)))}>
                      Apply
                    </Button>
                    <Button size="compact-sm" variant="subtle" data-testid="naming-preset-export" aria-label={`Export preset ${p.name}`} onClick={() => download(fileName(p.name), JSON.stringify(p.schema, null, 2))}>
                      Export
                    </Button>
                    <Button size="compact-sm" variant="subtle" color="red" data-testid="naming-preset-delete" aria-label={`Delete preset ${p.name}`} onClick={() => setAsking({ name: p.name, action: 'delete' })}>
                      Delete
                    </Button>
                  </Group>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <Text size="sm">No presets yet.</Text>
        )}
        <details>
          <summary>Import a preset</summary>
          <Stack gap="xs" mt="xs" align="flex-start">
            <label>
              <Text size="sm" span>
                From a file{' '}
              </Text>
              <input
                type="file"
                accept=".json,application/json"
                data-testid="naming-import-file"
                onChange={async (e) => {
                  const input = e.currentTarget
                  const file = input.files?.[0]
                  if (!file) return
                  if (file.size > 256 * 1024) say('That file is too large (256 KB at most).', true)
                  else importText(await file.text(), file.name.replace(/(\.naming)?\.json$/i, '').slice(0, 60))
                  input.value = ''
                }}
              />
            </label>
            <Textarea label="Or paste the JSON" data-testid="naming-import-text" autosize minRows={3} maxRows={8} style={{ alignSelf: 'stretch' }} value={text} onChange={(e) => setText(e.currentTarget.value)} />
            <Button variant="default" data-testid="naming-import" disabled={!text.trim()} onClick={() => importText(text.length > 262_144 ? '' : text, 'Imported preset')}>
              Import as preset
            </Button>
            <Text size="xs" c="dimmed">
              An imported file is only checked and stored. It is applied when you choose Apply.
            </Text>
          </Stack>
        </details>
        {msg ? (
          <Text size="sm" c={msg.bad ? 'red' : undefined} role={msg.bad ? 'alert' : 'status'} data-testid="naming-preset-message">
            {msg.text}
          </Text>
        ) : null}
      </Stack>
    </section>
  )
}

/**
 * Settings > Naming (naming contract §4): the current project's rules. A committed
 * .gamegrid/naming.json wins and is shown read-only. Rules are checked in order and the first one
 * whose scope covers a file decides. GameGrid never renames or writes files.
 */
export function NamingSettings({ projectId, projectName, hasFolders = true }: { projectId: number; projectName: string; hasFolders?: boolean }) {
  const [data, setData] = useState<Active | null>(null)
  const [failed, setFailed] = useState(false)
  const [round, setRound] = useState(0)
  /** The open editor. `id` is the rule being changed (null: a new one); a position would move under it. */
  const [editing, setEditing] = useState<{ id: string | null; draft: RuleDraft } | null>(null)
  /** Takes focus when the control that had it goes away. */
  const heading = useRef<HTMLHeadingElement>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [note, setNote] = useState('')

  const url = `/naming/schema?project=${projectId}`
  useEffect(() => {
    let stale = false
    void (async () => {
      let next: Active | null = null
      try {
        const r = await fetch(url, { cache: 'no-store' })
        const body = (await r.json()) as Active
        next = r.ok && body.active && Array.isArray(body.active.rules) ? body : null
      } catch {
        next = null
      }
      if (stale) return
      if (next) setData(next)
      setFailed(!next)
    })()
    return () => {
      stale = true
    }
  }, [url, round])

  /** Saves the whole schema. A repo file that appeared in the meantime refuses it (409). */
  const put = useCallback(
    async (next: NamingSchema, done: string): Promise<boolean> => {
      setSaving(true)
      setSaveError(null)
      try {
        const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next) })
        const body = (await r.json()) as Active & { error?: string; issues?: SchemaIssue[] }
        if (!r.ok) {
          setSaveError(r.status === 409 ? 'The project now has .gamegrid/naming.json, so the rules cannot be changed here.' : issueText(body.issues, body.error ?? 'Could not save.'))
          if (r.status === 409) {
            setEditing(null)
            setRound((n) => n + 1)
          }
          return false
        }
        setData(body)
        setNote(`${done} Files are being checked again in the background.`)
        return true
      } catch {
        setSaveError('Could not save.')
        return false
      } finally {
        setSaving(false)
      }
    },
    [url],
  )

  const locked = data?.source === 'repo'
  /** While a rule is open or a save is on its way, the rules stay as they are. */
  const busy = saving || editing !== null
  const schema = data?.active ?? emptySchema()
  const rules = schema.rules
  const withRules = (next: NamingRule[]): NamingSchema => ({ ...schema, rules: next })
  const move = (i: number, step: -1 | 1) => {
    const next = [...rules]
    ;[next[i], next[i + step]] = [next[i + step]!, next[i]!]
    heading.current?.focus()
    void put(withRules(next), `Moved ${rules[i]!.id}.`)
  }

  return (
    <section aria-labelledby="h-naming" data-testid="settings-naming">
      <Group justify="space-between" mb="xs">
        <Title order={2} size="h3" id="h-naming" ref={heading} tabIndex={-1}>
          Naming
        </Title>
        <Tip label="Read the rules again, for example after editing the file in the repo">
          <Button size="compact-sm" variant="default" data-testid="naming-reload" disabled={busy} onClick={() => setRound((n) => n + 1)}>
            Reload
          </Button>
        </Tip>
      </Group>
      <Stack gap="sm" maw={820}>
        <Text size="sm">
          File naming rules for the project <strong>{projectName}</strong>. GameGrid only reports; it never renames a file.
        </Text>
        {hasFolders ? null : <NoProjectFolders />}
        {failed ? (
          <Text size="sm" c="red" role="alert" data-testid="naming-load-error">
            Could not read the naming rules. Use Reload to try again.
          </Text>
        ) : !data ? (
          <Text size="sm" role="status">
            Loading the naming rules&hellip;
          </Text>
        ) : (
          <>
            {locked ? (
              <Alert color="blue" title="From the repo" data-testid="naming-from-repo">
                These rules come from <Code>.gamegrid/naming.json</Code> in the project folder. That file wins, so they are read-only here: edit the file and commit it.
              </Alert>
            ) : null}
            {data.repoError ? (
              <Alert color="orange" role="alert" title="The repo file is not being used" data-testid="naming-repo-error">
                {data.repoError} The rules saved in GameGrid are used instead.
              </Alert>
            ) : null}
            {data.appError ? (
              <Alert color="orange" role="alert" title="The saved rules are not being used" data-testid="naming-app-error">
                {data.appError}
              </Alert>
            ) : null}
            {rules.length === 0 ? (
              <Text size="sm" data-testid="naming-empty">
                No rules yet, so no file is checked. {locked ? '' : 'Add a rule and watch the live preview, or apply one of your presets.'}
              </Text>
            ) : (
              <>
              <Hint>Order matters: a file is checked by the first rule that covers it.</Hint>
              <ol aria-label="Naming rules, checked in this order" style={{ margin: 0, paddingLeft: 20 }}>
                {rules.map((r, i) => (
                  <li key={r.id} data-testid="naming-rule" data-rule={r.id} style={{ padding: '4px 0' }}>
                    <Group gap="xs" align="center">
                      <Code style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{r.pattern}</Code>
                      <NamingBadge severity={r.severity} word={r.severity} />
                    </Group>
                    <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                      {r.id}
                      {r.description ? ` · ${r.description}` : ''} · {r.scope.folders.join(', ') || 'any folder'}
                      {r.scope.classes.length || r.scope.extensions.length ? ` · ${[...r.scope.classes, ...r.scope.extensions.map((e) => `.${e}`)].join(', ')}` : ''} · {CHAR_LABEL[r.chars]}
                      {r.maxLength ? ` · at most ${r.maxLength} characters` : ''}
                    </Text>
                    {locked ? null : deleting === r.id ? (
                      <Group gap="xs" role="group" aria-label={`Delete rule ${r.id}?`}>
                        <Text size="sm">Delete this rule?</Text>
                        <Button
                          size="compact-sm"
                          color="red"
                          data-testid="naming-rule-delete-confirm"
                          onClick={() => {
                            setDeleting(null)
                            heading.current?.focus()
                            void put(withRules(rules.filter((x) => x.id !== r.id)), `Deleted ${r.id}.`)
                          }}
                        >
                          Delete
                        </Button>
                        <Button size="compact-sm" variant="subtle" autoFocus onClick={() => { heading.current?.focus(); setDeleting(null) }}>
                          Keep
                        </Button>
                      </Group>
                    ) : (
                      <Group gap={4}>
                        <Button size="compact-sm" variant="subtle" data-testid="naming-rule-edit" aria-label={`Edit rule ${r.id}`} disabled={busy} onClick={() => { setSaveError(null); setEditing({ id: r.id, draft: draftOf(r) }) }}>
                          Edit
                        </Button>
                        <Button size="compact-sm" variant="subtle" data-testid="naming-rule-up" aria-label={`Move rule ${r.id} up`} disabled={i === 0 || busy} onClick={() => move(i, -1)}>
                          Up
                        </Button>
                        <Button size="compact-sm" variant="subtle" data-testid="naming-rule-down" aria-label={`Move rule ${r.id} down`} disabled={i === rules.length - 1 || busy} onClick={() => move(i, 1)}>
                          Down
                        </Button>
                        <Button size="compact-sm" variant="subtle" color="red" data-testid="naming-rule-delete" aria-label={`Delete rule ${r.id}`} disabled={busy} onClick={() => setDeleting(r.id)}>
                          Delete
                        </Button>
                      </Group>
                    )}
                  </li>
                ))}
              </ol>
              </>
            )}
            {!locked && !editing ? (
              <Group>
                <Button variant="default" data-testid="naming-add" disabled={rules.length >= MAX_RULES} onClick={() => { setSaveError(null); setEditing({ id: null, draft: blankDraft(rules) }) }}>
                  Add rule
                </Button>
              </Group>
            ) : null}
            {editing && !locked ? (
              <RuleEditor
                key={editing.id ?? 'new'}
                projectId={projectId}
                hasFolders={hasFolders}
                initial={editing.draft}
                isNew={editing.id === null}
                others={rules.filter((r) => r.id !== editing.id)}
                saving={saving}
                error={saveError}
                onCancel={() => {
                  heading.current?.focus()
                  setEditing(null)
                }}
                onSave={async (rule) => {
                  const there = editing.id !== null && rules.some((x) => x.id === editing.id)
                  const next = there ? rules.map((x) => (x.id === editing.id ? rule : x)) : [...rules, rule]
                  if (await put(withRules(next), `Saved ${rule.id}.`)) {
                    heading.current?.focus()
                    setEditing(null)
                  }
                }}
              />
            ) : saveError ? (
              <Text size="sm" c="red" role="alert" data-testid="naming-save-error">
                {saveError}
              </Text>
            ) : null}
            <Text size="sm" role="status" data-testid="naming-note">
              {note}
            </Text>
            <Presets current={schema} locked={locked || busy} onApply={(s) => put(s, 'Preset applied.')} />
          </>
        )}
      </Stack>
    </section>
  )
}
