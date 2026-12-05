'use client'

import React from 'react'

import type { LocalOnlyMilestoneHint } from '@/tasks/sync/screenTypes'

import { LocalOnlyMilestoneNotice } from './LocalOnlyMilestoneNotice'
import { LABEL_STAYS_TEXT, localNoteText } from './syncView'
import type { FieldSync } from './syncView'

/**
 * The line under a field of the task page that says how it stands against the tracker: nothing when the
 * two are the same, "Changed here" with what it was and an Undo, both values when the tracker changed it
 * too, or "Stays in GameGrid" for data that never goes there. Words always carry the meaning; the tint
 * only supports them.
 */
export function FieldNote(props: {
  field: string
  label: string
  sync: FieldSync | undefined
  trackerName?: string
  localOnlyMilestone?: LocalOnlyMilestoneHint | null
  onMilestoneSent?: () => Promise<void> | void
  onUndo?: () => void
  onKeepMine?: () => void
  onUseTheirs?: () => void
}) {
  const stays = props.sync?.labelStays ? (
    <p className="gg-fnote" data-testid={`note-${props.field}-label`}>
      {LABEL_STAYS_TEXT}
    </p>
  ) : null
  const msPrompt = props.localOnlyMilestone ? (
    <LocalOnlyMilestoneNotice
      hint={props.localOnlyMilestone}
      trackerName={props.trackerName}
      onSent={props.onMilestoneSent}
    />
  ) : null
  const main = props.localOnlyMilestone && props.sync?.note === 'only-here' ? null : <FieldState {...props} />
  if (!stays && !msPrompt) return main
  return (
    <>
      {main}
      {msPrompt}
      {stays}
    </>
  )
}

function FieldState({ field, label, sync, trackerName = 'GitHub', onUndo, onKeepMine, onUseTheirs }: { field: string; label: string; sync: FieldSync | undefined; trackerName?: string; onUndo?: () => void; onKeepMine?: () => void; onUseTheirs?: () => void }) {
  if (!sync || sync.state === 'same') return null
  if (sync.state === 'local') {
    return (
      <p className="gg-fnote" data-testid={`note-${field}`} data-state="local">
        {localNoteText(label, sync.note, sync.fieldType)}
      </p>
    )
  }
  if (sync.state === 'changed') {
    return (
      <p className="gg-fnote gg-fnote-changed" data-testid={`note-${field}`} data-state="changed">
        <span className="gg-fdot" aria-hidden="true" />
        <span>
          Changed here{sync.was ? <> · was: {sync.was}</> : null}, not sent yet.
          {sync.note ? <> {localNoteText(label, sync.note)}</> : null}
        </span>
        {onUndo ? (
          <button type="button" className="gg-linkbtn" aria-label={`Undo the change to ${label}`} onClick={onUndo}>
            Undo
          </button>
        ) : null}
      </p>
    )
  }
  return (
    <div className="gg-fconflict" role="group" aria-label={`${label}: your value and ${trackerName}'s differ`} data-testid={`note-${field}`} data-state="conflict">
      <div className="gg-fboth">
        <div>
          <b>Yours</b>
          {sync.mine}
        </div>
        <div>
          <b>On {trackerName}</b>
          {sync.theirs}
        </div>
      </div>
      <div className="gg-fbtns">
        <button type="button" className="gg-minibtn gg-minibtn-primary" onClick={onKeepMine}>
          Keep mine
        </button>
        <button type="button" className="gg-minibtn" onClick={onUseTheirs}>
          Use {trackerName}&rsquo;s
        </button>
      </div>
    </div>
  )
}
