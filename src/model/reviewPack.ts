/**
 * Portable HTML5 Review Packs & Offline Feedback Reply Import (`src/model/reviewPack.ts`).
 * Generates a zero-dependency, self-contained HTML5 screening room from any Review Queue,
 * and validates + previews + applies `.gg-review-reply.json` decisions, notes, and draw-overs.
 * Never imports `node:fs`; thumbnails come strictly from `sharedCache()`.
 */
import type { Payload } from 'payload'
import { z } from 'zod'

import { MAX_NOTE_LENGTH, REVIEW_STATUSES, type ReviewStatus } from '../collections/Review'
import { thumbnailKeyFor } from '../lib/thumbnailKeys'
import { sharedCache } from '../runtime/shared'
import { extractFileSpecs, formatBytesCompact, formatCountCompact } from './fileSpecs'
import { annotationStrokeSchema, type AnnotationStroke } from './noteAnnotation'
import { noteDocToPlainText, plainTextToNoteDoc } from './noteBody'

export { noteDocToPlainText, plainTextToNoteDoc }
import { getPlaylist, resolvePlaylistVersions } from './playlists'
import { setReviewStatus } from './review'
import { CHUNK, chunked, inTransaction } from './tx'
import { buildVersionsWhere } from './versionQuery'

export const REVIEW_PACK_SCHEMA = 1
export const MAX_PACK_VERSIONS = 100
export const MAX_PACK_EMBED_BYTES = 12 * 1024 * 1024
export const MAX_THUMB_BYTES = 512 * 1024
export const MAX_REPLY_BYTES = 2 * 1024 * 1024

const idNum = (v: unknown): number => Number(v && typeof v === 'object' ? (v as { id: number }).id : v)

function escapeJsonForHtml(json: string): string {
  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export interface ReviewPackNoteItem {
  author: string
  createdAt: string
  text: string
  strokes?: AnnotationStroke[]
}

export interface ReviewPackSpecChip {
  label: string
  value: string
}

export interface ReviewPackItem {
  versionId: number
  assetName: string
  assetType: string
  versionNumber: number
  description: string | null
  reviewStatus: ReviewStatus
  primaryFileId?: number
  primaryFileName?: string
  thumbnailDataUri?: string
  specs: ReviewPackSpecChip[]
  notes: ReviewPackNoteItem[]
}

export interface ReviewPackDocument {
  schema: 1
  playlistId: number
  playlistName: string
  exportedAt: string
  items: ReviewPackItem[]
}

/** Builds a self-contained single-file HTML5 review bundle for an entire Review Queue. */
export async function buildPortableReviewPack(
  payload: Payload,
  playlistId: number,
  opts: {
    includeNotes?: boolean
    resolveThumbnail?: (file: {
      id: string | number
      ext?: string | null
      name?: string
      relPath?: string
      checksum?: string | null
      sourceId?: string | number | null
    }) => Promise<Uint8Array | null>
  } = {},
): Promise<{ html: string; filename: string; itemCount: number; embeddedThumbCount: number }> {
  const pl = await getPlaylist(payload, playlistId)
  if (!pl) throw new Error('Review queue not found.')

  const allIds = await resolvePlaylistVersions(payload, pl)
  const versionIds = allIds.slice(0, MAX_PACK_VERSIONS)
  if (versionIds.length === 0) throw new Error('This review queue has no versions to export.')

  const includeNotes = opts.includeNotes !== false
  const cache = sharedCache()

  const versionsRes = await payload.find({
    collection: 'versions',
    where: { id: { in: versionIds } },
    depth: 0,
    limit: versionIds.length,
    pagination: false,
  })
  const versionById = new Map<number, Record<string, unknown>>()
  const assetIds = new Set<number>()
  for (const v of versionsRes.docs) {
    versionById.set(Number(v.id), v as unknown as Record<string, unknown>)
    const aid = idNum(v.asset)
    if (Number.isSafeInteger(aid) && aid > 0) assetIds.add(aid)
  }

  const assetById = new Map<number, { name: string; assetType: string }>()
  const assetIdArr = [...assetIds]
  for (let i = 0; i < assetIdArr.length; i += CHUNK) {
    const res = await payload.find({
      collection: 'assets',
      where: { id: { in: assetIdArr.slice(i, i + CHUNK) } },
      select: { name: true, assetType: true },
      depth: 0,
      limit: CHUNK,
      pagination: false,
    })
    for (const a of res.docs) {
      assetById.set(Number(a.id), { name: String(a.name ?? ''), assetType: String(a.assetType ?? 'other') })
    }
  }

  // Collect file IDs across versions, then narrow `file-metadata` strictly to primary files.
  const allFileIds = new Set<number>()
  for (const v of versionsRes.docs) {
    for (const f of v.files ?? []) {
      const fid = idNum(f)
      if (Number.isSafeInteger(fid) && fid > 0) allFileIds.add(fid)
    }
  }

  const fileById = new Map<number, Record<string, unknown>>()
  const fileIdArr = [...allFileIds]
  for (let i = 0; i < fileIdArr.length; i += CHUNK) {
    const res = await payload.find({
      collection: 'files',
      where: { id: { in: fileIdArr.slice(i, i + CHUNK) } },
      select: { name: true, relPath: true, ext: true, assetType: true, size: true, status: true, class: true, checksum: true, sourceId: true },
      depth: 0,
      limit: CHUNK,
      pagination: false,
    })
    for (const f of res.docs) fileById.set(Number(f.id), f as unknown as Record<string, unknown>)
  }

  const primaryByVersionId = new Map<number, Record<string, unknown>>()
  const primaryFileIds = new Set<string>()
  for (const vid of versionIds) {
    const v = versionById.get(vid)
    if (!v) continue
    const rawFiles = Array.isArray(v.files)
      ? (v.files.map(idNum).map((fid) => fileById.get(fid)).filter(Boolean) as Record<string, unknown>[])
      : []
    const primary = rawFiles.find((f) => f.status === 'present' && f.class !== 'code')
    if (primary) {
      primaryByVersionId.set(vid, primary)
      primaryFileIds.add(String(primary.id))
    }
  }

  const metaByFileId = new Map<number, { analyzer: string; data?: unknown; error?: string | null }[]>()
  const strPrimaryIds = [...primaryFileIds]
  for (let i = 0; i < strPrimaryIds.length; i += CHUNK) {
    const res = await payload.find({
      collection: 'file-metadata',
      where: { fileRecordId: { in: strPrimaryIds.slice(i, i + CHUNK) } },
      select: { fileRecordId: true, analyzer: true, data: true, error: true },
      depth: 0,
      limit: 0,
      pagination: false,
    })
    for (const row of res.docs) {
      const fid = Number(row.fileRecordId)
      const list = metaByFileId.get(fid) ?? []
      list.push({ analyzer: row.analyzer, data: row.data, error: row.error })
      metaByFileId.set(fid, list)
    }
  }

  const notesByVersionId = new Map<number, ReviewPackNoteItem[]>()
  if (includeNotes && versionIds.length > 0) {
    const versionSet = new Set(versionIds)
    for (let i = 0; i < versionIds.length; i += CHUNK) {
      const notesRes = await payload.find({
        collection: 'notes',
        where: {
          and: [
            { deleted: { not_equals: true } },
            { 'target.relationTo': { equals: 'versions' } },
            { 'target.value': { in: versionIds.slice(i, i + CHUNK) } },
          ],
        },
        depth: 1,
        sort: 'id',
        limit: 0,
        pagination: false,
      })
      for (const n of notesRes.docs) {
        const t = n.target as { relationTo?: string; value?: unknown } | undefined
        if (!t || t.relationTo !== 'versions') continue
        const vid = idNum(t.value)
        if (!versionSet.has(vid)) continue
        const text = noteDocToPlainText(n.body)
        const ann = n.annotation as { strokes?: unknown } | null | undefined
        const parsedStrokes = Array.isArray(ann?.strokes)
          ? ann.strokes.map((s) => annotationStrokeSchema.safeParse(s)).filter((r) => r.success).map((r) => r.data)
          : undefined
        if (!text && (!parsedStrokes || parsedStrokes.length === 0)) continue
        const author =
          n.profile && typeof n.profile === 'object' && 'name' in n.profile
            ? String((n.profile as { name?: unknown }).name ?? 'Team')
            : 'Team'
        const list = notesByVersionId.get(vid) ?? []
        list.push({
          author,
          createdAt: String(n.createdAt ?? ''),
          text,
          ...(parsedStrokes?.length ? { strokes: parsedStrokes } : {}),
        })
        notesByVersionId.set(vid, list)
      }
    }
  }

  let totalEmbedBytes = 0
  let embeddedThumbCount = 0
  const items: ReviewPackItem[] = []

  // Prefetch thumbnails in parallel with bounded concurrency (keeping deterministic order & byte cap).
  const prefetchedThumbs = new Map<number, Uint8Array>()
  if (opts.resolveThumbnail || cache) {
    const thumbJobs: { vid: number; primary: Record<string, unknown> }[] = []
    for (const vid of versionIds) {
      const primary = primaryByVersionId.get(vid)
      if (!primary) continue
      thumbJobs.push({ vid, primary })
    }
    for (let i = 0; i < thumbJobs.length; i += 8) {
      const batch = thumbJobs.slice(i, i + 8)
      await Promise.all(
        batch.map(async ({ vid, primary }) => {
          let bytes: Uint8Array | null = null
          if (opts.resolveThumbnail) {
            bytes = await opts
              .resolveThumbnail({
                id: primary.id as string | number,
                ext: typeof primary.ext === 'string' ? primary.ext : null,
                name: typeof primary.name === 'string' ? primary.name : undefined,
                relPath: typeof primary.relPath === 'string' ? primary.relPath : undefined,
                checksum: typeof primary.checksum === 'string' ? primary.checksum : null,
                sourceId: primary.sourceId !== undefined && primary.sourceId !== null ? (primary.sourceId as string | number) : null,
              })
              .catch(() => null)
          } else if (cache && typeof primary.checksum === 'string') {
            const key = thumbnailKeyFor(primary.checksum)
            if (key) bytes = await cache.get(key).catch(() => null)
          }
          if (bytes && bytes.byteLength > 0 && bytes.byteLength <= MAX_THUMB_BYTES) {
            prefetchedThumbs.set(vid, bytes)
          }
        }),
      )
    }
  }

  for (const vid of versionIds) {
    const v = versionById.get(vid)
    if (!v) continue
    const aid = idNum(v.asset)
    const assetMeta = assetById.get(aid)
    const assetName = assetMeta?.name || `Asset ${aid}`
    const assetType = assetMeta?.assetType || 'other'
    const primary = primaryByVersionId.get(vid)

    const specs: ReviewPackSpecChip[] = []
    let thumbnailDataUri: string | undefined

    if (primary) {
      const pid = Number(primary.id)
      const s = extractFileSpecs(
        { ext: String(primary.ext ?? ''), assetType: String(primary.assetType ?? ''), size: typeof primary.size === 'number' ? primary.size : undefined },
        metaByFileId.get(pid) ?? [],
      )
      if (s.triangles !== undefined) specs.push({ label: 'Tris', value: formatCountCompact(s.triangles) })
      if (s.width && s.height) specs.push({ label: 'Size', value: `${s.width}x${s.height}` })
      if (s.estimatedVramBytes) specs.push({ label: 'VRAM', value: formatBytesCompact(s.estimatedVramBytes) })
      if (s.durationS) specs.push({ label: 'Duration', value: `${s.durationS.toFixed(1)}s` })
      if (s.sizeBytes) specs.push({ label: 'File', value: formatBytesCompact(s.sizeBytes) })

      const thumbBytes = prefetchedThumbs.get(vid)
      if (thumbBytes && totalEmbedBytes + thumbBytes.byteLength <= MAX_PACK_EMBED_BYTES) {
        totalEmbedBytes += thumbBytes.byteLength
        embeddedThumbCount++
        thumbnailDataUri = `data:image/webp;base64,${Buffer.from(thumbBytes).toString('base64')}`
      }
    }

    items.push({
      versionId: vid,
      assetName,
      assetType,
      versionNumber: Number(v.number ?? 0),
      description: typeof v.description === 'string' ? v.description : null,
      reviewStatus: (REVIEW_STATUSES as readonly string[]).includes(String(v.reviewStatus)) ? (v.reviewStatus as ReviewStatus) : 'pending',
      ...(primary ? { primaryFileId: Number(primary.id), primaryFileName: String(primary.name ?? '') } : {}),
      ...(thumbnailDataUri ? { thumbnailDataUri } : {}),
      specs,
      notes: notesByVersionId.get(vid) ?? [],
    })
  }

  const packData: ReviewPackDocument = {
    schema: 1,
    playlistId: pl.id,
    playlistName: pl.name,
    exportedAt: new Date().toISOString(),
    items,
  }

  const safeSlug = pl.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'queue'
  const filename = `review-pack-${safeSlug}.html`
  const html = renderPortablePackHtml(packData)

  return { html, filename, itemCount: items.length, embeddedThumbCount }
}

function renderPortablePackHtml(data: ReviewPackDocument): string {
  const escapedTitle = data.playlistName.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
  const payloadJson = escapeJsonForHtml(JSON.stringify(data))

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GameGrid Review Pack — ${escapedTitle}</title>
<style>
  :root {
    --bg: #14171c; --panel: #1d222a; --border: #2e3642;
    --text: #edf1f7; --muted: #9aa5b5; --accent: #3b82f6;
    --ok: #22c55e; --warn: #f59e0b; --pend: #64748b;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.4; }
  header { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--border); background: var(--panel); }
  header h1 { margin: 0; font-size: 16px; font-weight: 700; }
  .meta { color: var(--muted); font-size: 12px; }
  .shell { display: grid; grid-template-columns: 260px 1fr 340px; min-height: calc(100vh - 53px); }
  @media (max-width: 980px) { .shell { grid-template-columns: 1fr; } }
  aside, main, .side { padding: 14px; border-right: 1px solid var(--border); }
  .side { border-right: 0; border-left: 1px solid var(--border); }
  .q-item { display: flex; justify-content: space-between; align-items: center; width: 100%; text-align: left; padding: 8px 10px; margin-bottom: 6px; border: 1px solid var(--border); border-radius: 6px; background: var(--panel); color: var(--text); cursor: pointer; font: inherit; font-size: 13px; }
  .q-item.active { outline: 2px solid var(--accent); background: #232a36; }
  .pill { font-size: 11px; padding: 2px 7px; border-radius: 999px; font-weight: 600; text-transform: capitalize; }
  .pill.approved { background: rgba(34,197,94,.2); color: #86efac; }
  .pill.needs-changes { background: rgba(245,158,11,.2); color: #fcd34d; }
  .pill.pending { background: rgba(100,116,139,.25); color: #cbd5e1; }
  .stage-wrap { position: relative; display: flex; align-items: center; justify-content: center; min-height: 360px; background: #0d1014; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
  .img-stage { position: relative; display: inline-block; max-width: 100%; line-height: 0; }
  .stage-wrap img { max-width: 100%; max-height: 62vh; display: block; user-select: none; -webkit-user-drag: none; }
  .stage-empty { padding: 48px 24px; color: var(--muted); text-align: center; }
  canvas.draw { position: absolute; inset: 0; width: 100%; height: 100%; cursor: crosshair; touch-action: none; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; align-items: center; }
  button, select, input, textarea { font: inherit; color: var(--text); background: var(--panel); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; }
  button { cursor: pointer; font-size: 13px; font-weight: 500; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button.good { background: #166534; border-color: #22c55e; }
  button.warn { background: #92400e; border-color: #f59e0b; }
  button.active { outline: 2px solid var(--accent); }
  textarea { width: 100%; min-height: 88px; resize: vertical; }
  .specs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .chip { background: var(--panel); border: 1px solid var(--border); border-radius: 5px; padding: 3px 8px; font-size: 12px; color: var(--muted); }
  .note-box { background: #181c23; border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; margin-bottom: 8px; font-size: 13px; }
  .note-head { font-size: 11px; color: var(--muted); margin-bottom: 4px; }
</style>
</head>
<body>
<header>
  <div>
    <h1 id="pack-title">Review Pack</h1>
    <div class="meta" id="pack-meta">Offline portable screening bundle</div>
  </div>
  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
    <input id="reviewer-name" type="text" placeholder="Your name (optional)" aria-label="Reviewer name" maxlength="64">
    <button type="button" class="primary" id="export-reply-btn">Download Feedback (.gg-review-reply.json)</button>
  </div>
</header>
<div class="shell">
  <aside>
    <div style="font-size:12px;color:var(--muted);margin-bottom:8px;">Queue (<span id="q-count">0</span>)</div>
    <div id="queue-list"></div>
  </aside>
  <main>
    <div class="toolbar">
      <button type="button" id="prev-btn">Prev (K)</button>
      <button type="button" id="next-btn">Next (J)</button>
      <span id="item-title" style="font-weight:700;margin-left:6px;"></span>
      <span style="flex:1"></span>
      <label style="font-size:12px;display:flex;align-items:center;gap:4px;">Tool
        <select id="draw-tool">
          <option value="freehand">Pen</option>
          <option value="arrow">Arrow</option>
          <option value="rect">Box</option>
          <option value="ellipse">Ellipse</option>
        </select>
      </label>
      <input id="draw-color" type="color" value="#e03131" aria-label="Stroke color" style="padding:2px;height:30px;width:42px;">
      <button type="button" id="undo-stroke">Undo stroke</button>
      <button type="button" id="clear-strokes">Clear</button>
    </div>
    <div class="stage-wrap" id="stage-wrap">
      <div class="stage-empty" id="stage-empty">No embedded thumbnail preview for this version.</div>
      <div class="img-stage">
        <img id="stage-img" alt="Preview" style="display:none;">
        <canvas class="draw" id="draw-canvas"></canvas>
      </div>
    </div>
    <div class="specs" id="specs-list"></div>
  </main>
  <section class="side">
    <div style="font-weight:600;font-size:13px;margin-bottom:8px;">Decision</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;">
      <button type="button" class="good" id="btn-approve">Approve (A)</button>
      <button type="button" class="warn" id="btn-changes">Needs changes (N)</button>
      <button type="button" id="btn-pending">Pending</button>
    </div>
    <label for="comment-box" style="display:block;font-size:12px;color:var(--muted);margin-bottom:4px;">Feedback note</label>
    <textarea id="comment-box" maxlength="4000" placeholder="Write feedback for this version..."></textarea>
    <div style="font-weight:600;font-size:13px;margin:14px 0 8px;">Existing notes</div>
    <div id="existing-notes"></div>
  </section>
</div>
<script id="gg-pack-data" type="application/json">${payloadJson}</script>
<script>
(function () {
  var raw = document.getElementById('gg-pack-data').textContent;
  var pack = JSON.parse(raw);
  var idx = 0;
  var state = {};
  pack.items.forEach(function (it) {
    state[it.versionId] = { status: it.reviewStatus, note: '', strokes: [] };
  });

  var qList = document.getElementById('queue-list');
  var titleEl = document.getElementById('pack-title');
  var metaEl = document.getElementById('pack-meta');
  var qCount = document.getElementById('q-count');
  var itemTitle = document.getElementById('item-title');
  var img = document.getElementById('stage-img');
  var emptyEl = document.getElementById('stage-empty');
  var specsEl = document.getElementById('specs-list');
  var notesEl = document.getElementById('existing-notes');
  var commentBox = document.getElementById('comment-box');
  var canvas = document.getElementById('draw-canvas');
  var ctx = canvas.getContext('2d');
  var toolEl = document.getElementById('draw-tool');
  var colorEl = document.getElementById('draw-color');

  titleEl.textContent = pack.playlistName;
  metaEl.textContent = 'Exported ' + pack.exportedAt.slice(0, 16).replace('T', ' ') + ' UTC — ' + pack.items.length + ' versions (offline)';
  qCount.textContent = String(pack.items.length);

  function redrawCanvas() {
    var r = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(r.width));
    canvas.height = Math.max(1, Math.round(r.height));
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    var cur = pack.items[idx];
    if (!cur) return;
    var strokes = state[cur.versionId].strokes;
    strokes.forEach(function (s) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = Math.max(2, s.size * Math.min(canvas.width, canvas.height));
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (s.kind === 'freehand' && s.points.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(s.points[0][0] * canvas.width, s.points[0][1] * canvas.height);
        for (var i = 1; i < s.points.length; i++) ctx.lineTo(s.points[i][0] * canvas.width, s.points[i][1] * canvas.height);
        ctx.stroke();
      } else if (s.kind === 'rect') {
        var x = Math.min(s.x1, s.x2) * canvas.width;
        var y = Math.min(s.y1, s.y2) * canvas.height;
        var w = Math.abs(s.x2 - s.x1) * canvas.width;
        var h = Math.abs(s.y2 - s.y1) * canvas.height;
        ctx.strokeRect(x, y, w, h);
      } else if (s.kind === 'ellipse') {
        var cx = ((s.x1 + s.x2) / 2) * canvas.width;
        var cy = ((s.y1 + s.y2) / 2) * canvas.height;
        var rx = Math.max(1, (Math.abs(s.x2 - s.x1) / 2) * canvas.width);
        var ry = Math.max(1, (Math.abs(s.y2 - s.y1) / 2) * canvas.height);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (s.kind === 'arrow') {
        var x1 = s.x1 * canvas.width, y1 = s.y1 * canvas.height;
        var x2 = s.x2 * canvas.width, y2 = s.y2 * canvas.height;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        var ang = Math.atan2(y2 - y1, x2 - x1);
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - 12 * Math.cos(ang - 0.5), y2 - 12 * Math.sin(ang - 0.5));
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - 12 * Math.cos(ang + 0.5), y2 - 12 * Math.sin(ang + 0.5));
        ctx.stroke();
      }
    });
  }

  function renderQueue() {
    qList.innerHTML = '';
    pack.items.forEach(function (it, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'q-item' + (i === idx ? ' active' : '');
      var st = state[it.versionId].status;
      var left = document.createElement('span');
      left.textContent = it.assetName + ' v' + it.versionNumber;
      var badge = document.createElement('span');
      badge.className = 'pill ' + st;
      badge.textContent = st;
      b.appendChild(left);
      b.appendChild(badge);
      b.onclick = function () { idx = i; renderCurrent(); };
      qList.appendChild(b);
    });
  }

  function renderCurrent() {
    renderQueue();
    var it = pack.items[idx];
    if (!it) return;
    var st = state[it.versionId];
    itemTitle.textContent = it.assetName + ' v' + it.versionNumber + (it.primaryFileName ? ' (' + it.primaryFileName + ')' : '');
    if (it.thumbnailDataUri) {
      img.onload = redrawCanvas;
      img.src = it.thumbnailDataUri;
      img.style.display = 'block';
      emptyEl.style.display = 'none';
    } else {
      img.onload = null;
      img.removeAttribute('src');
      img.style.display = 'none';
      emptyEl.style.display = 'block';
    }
    commentBox.value = st.note;
    specsEl.innerHTML = '';
    it.specs.forEach(function (sp) {
      var chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = sp.label + ': ' + sp.value;
      specsEl.appendChild(chip);
    });
    notesEl.innerHTML = '';
    if (!it.notes.length) {
      var emp = document.createElement('div');
      emp.className = 'meta';
      emp.textContent = 'No prior notes.';
      notesEl.appendChild(emp);
    } else {
      it.notes.forEach(function (n) {
        var box = document.createElement('div');
        box.className = 'note-box';
        var h = document.createElement('div');
        h.className = 'note-head';
        h.textContent = n.author + ' — ' + n.createdAt.slice(0, 16).replace('T', ' ');
        var body = document.createElement('div');
        body.textContent = n.text || '(annotation)';
        box.appendChild(h); box.appendChild(body);
        notesEl.appendChild(box);
      });
    }
    setTimeout(redrawCanvas, 0);
  }

  var activeStroke = null;
  var activeVersionId = null;
  function normPoint(e) {
    var r = canvas.getBoundingClientRect();
    var x = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    var y = Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)));
    return [Number(x.toFixed(4)), Number(y.toFixed(4))];
  }
  function strokeSpan(s) {
    if (!s) return 0;
    if (s.kind === 'freehand') {
      var pts = s.points || [];
      if (pts.length < 2) return 0;
      var maxD = 0;
      for (var i = 1; i < pts.length; i++) {
        var d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
        if (d > maxD) maxD = d;
      }
      return maxD;
    }
    return Math.hypot((s.x2 || 0) - (s.x1 || 0), (s.y2 || 0) - (s.y1 || 0));
  }
  canvas.addEventListener('pointerdown', function (e) {
    var it = pack.items[idx]; if (!it) return;
    if (state[it.versionId].strokes.length >= 32) return;
    canvas.setPointerCapture(e.pointerId);
    var p = normPoint(e);
    var kind = toolEl.value;
    if (kind === 'freehand') {
      activeStroke = { kind: 'freehand', color: colorEl.value, size: 0.008, points: [p, p] };
    } else {
      activeStroke = { kind: kind, color: colorEl.value, size: 0.008, x1: p[0], y1: p[1], x2: p[0], y2: p[1] };
    }
    activeVersionId = it.versionId;
    state[it.versionId].strokes.push(activeStroke);
    redrawCanvas();
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!activeStroke) return;
    var p = normPoint(e);
    if (activeStroke.kind === 'freehand') {
      if (activeStroke.points.length < 120) activeStroke.points.push(p);
    } else {
      activeStroke.x2 = p[0]; activeStroke.y2 = p[1];
    }
    redrawCanvas();
  });
  function endStroke(cancelled) {
    if (!activeStroke) return;
    var s = activeStroke;
    var vid = activeVersionId;
    activeStroke = null;
    activeVersionId = null;
    if (vid !== null && (cancelled || strokeSpan(s) < 0.004)) {
      var list = state[vid] && state[vid].strokes;
      if (list) {
        var i = list.indexOf(s);
        if (i >= 0) list.splice(i, 1);
      }
      redrawCanvas();
    }
  }
  window.addEventListener('pointerup', function () { endStroke(false); });
  window.addEventListener('pointercancel', function () { endStroke(true); });
  canvas.addEventListener('pointercancel', function () { endStroke(true); });
  window.addEventListener('resize', redrawCanvas);

  commentBox.addEventListener('input', function () {
    var it = pack.items[idx]; if (!it) return;
    state[it.versionId].note = commentBox.value;
  });

  function setStatus(s) {
    var it = pack.items[idx]; if (!it) return;
    state[it.versionId].status = s;
    renderQueue();
  }
  document.getElementById('btn-approve').onclick = function () { setStatus('approved'); };
  document.getElementById('btn-changes').onclick = function () { setStatus('needs-changes'); };
  document.getElementById('btn-pending').onclick = function () { setStatus('pending'); };
  document.getElementById('prev-btn').onclick = function () { if (idx > 0) { idx--; renderCurrent(); } };
  document.getElementById('next-btn').onclick = function () { if (idx + 1 < pack.items.length) { idx++; renderCurrent(); } };
  document.getElementById('undo-stroke').onclick = function () {
    var it = pack.items[idx]; if (!it) return;
    state[it.versionId].strokes.pop(); redrawCanvas();
  };
  document.getElementById('clear-strokes').onclick = function () {
    var it = pack.items[idx]; if (!it) return;
    state[it.versionId].strokes = []; redrawCanvas();
  };
  window.addEventListener('keydown', function (e) {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
    var k = e.key.toLowerCase();
    if (k === 'j' && idx + 1 < pack.items.length) { idx++; renderCurrent(); }
    else if (k === 'k' && idx > 0) { idx--; renderCurrent(); }
    else if (k === 'a') setStatus('approved');
    else if (k === 'n') setStatus('needs-changes');
  });

  document.getElementById('export-reply-btn').onclick = function () {
    var reply = {
      schema: 1,
      playlistId: pack.playlistId,
      playlistName: pack.playlistName,
      reviewer: document.getElementById('reviewer-name').value.trim() || 'Offline Reviewer',
      exportedAt: new Date().toISOString(),
      decisions: pack.items.map(function (it) {
        var s = state[it.versionId];
        var d = {
          versionId: it.versionId,
          assetName: it.assetName,
          versionNumber: it.versionNumber,
          status: s.status
        };
        if (s.note && s.note.trim()) d.note = s.note.trim();
        if (it.primaryFileId) d.fileId = it.primaryFileId;
        if (s.strokes && s.strokes.length) d.strokes = s.strokes.slice(0, 32);
        return d;
      })
    };
    var blob = new Blob([JSON.stringify(reply, null, 2)], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'review-reply-queue-' + pack.playlistId + '.gg-review-reply.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  renderCurrent();
})();
</script>
</body>
</html>`
}

export const reviewDecisionSchema = z.strictObject({
  versionId: z.number().int().positive(),
  assetName: z.string().max(240).optional(),
  versionNumber: z.number().int().min(0).optional(),
  status: z.enum(REVIEW_STATUSES),
  note: z.string().max(4000).optional(),
  fileId: z.number().int().positive().optional(),
  strokes: z.array(annotationStrokeSchema).max(32).optional(),
})

export const reviewReplySchema = z.strictObject({
  schema: z.literal(1),
  playlistId: z.number().int().positive().optional(),
  playlistName: z.string().max(240).optional(),
  reviewer: z.string().max(120).optional(),
  exportedAt: z.string().max(64).optional(),
  decisions: z.array(reviewDecisionSchema).max(MAX_PACK_VERSIONS),
})

export type ReviewReplyPayload = z.infer<typeof reviewReplySchema>

export interface ReviewReplyPreviewItem {
  versionId: number
  label: string
  currentStatus: ReviewStatus | null
  incomingStatus: ReviewStatus
  statusChanged: boolean
  hasNote: boolean
  strokeCount: number
  missing: boolean
  outOfQueue?: boolean
}

export interface ReviewReplyPreview {
  reviewer: string
  totalDecisions: number
  statusChanges: number
  notesToAdd: number
  strokesToAdd: number
  missingVersions: number[]
  outOfQueueVersions: number[]
  items: ReviewReplyPreviewItem[]
}

export interface ReviewReplyApplyResult {
  appliedStatuses: number
  notesCreated: number
  skippedMissing: number
  skippedOutOfQueue?: number
}

async function resolveAllowedQueueVersions(
  payload: Payload,
  playlistId: number | undefined,
  candidateIds: readonly number[],
): Promise<Set<number> | null> {
  if (playlistId === undefined) return null
  const pl = await getPlaylist(payload, playlistId)
  if (!pl) throw new Error('Review queue not found.')
  if (pl.kind === 'manual') {
    const memberIds = await resolvePlaylistVersions(payload, pl)
    return new Set(memberIds.map(Number))
  }
  // For dynamic queues, enforce project + assetType + query scope without locking on
  // the current review status or the 200-row display cap, so offline replies remain valid
  // even when a version's review status changed locally after pack export.
  const allowed = new Set<number>()
  for (const part of chunked(candidateIds)) {
    const built = await buildVersionsWhere(payload, {
      projectId: pl.projectId,
      q: pl.filter?.q,
      assetType: pl.filter?.assetType,
      versionIds: part,
    })
    if (built.empty || !built.where) continue
    const res = await payload.find({
      collection: 'versions',
      where: built.where,
      select: { number: true },
      limit: part.length,
      pagination: false,
      depth: 0,
    })
    for (const d of res.docs) allowed.add(Number(d.id))
  }
  return allowed
}

/** Validates an offline review reply payload and previews its exact effect without mutating DB. */
export async function previewReviewReply(
  payload: Payload,
  raw: unknown,
  opts: { playlistId?: number } = {},
): Promise<ReviewReplyPreview> {
  const parsed = reviewReplySchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new Error(`Invalid review reply file (${issue?.path?.join('.') || 'root'}: ${issue?.message ?? 'bad format'}).`)
  }
  const reply = parsed.data
  const ids = [...new Set(reply.decisions.map((d) => d.versionId))]
  const allowedQueue = await resolveAllowedQueueVersions(payload, opts.playlistId, ids)
  const versionMap = new Map<number, { reviewStatus: ReviewStatus; label: string }>()

  if (ids.length > 0) {
    const res = await payload.find({
      collection: 'versions',
      where: { id: { in: ids } },
      depth: 1,
      limit: ids.length,
      pagination: false,
    })
    for (const v of res.docs) {
      const assetObj = v.asset && typeof v.asset === 'object' ? (v.asset as { name?: unknown }) : null
      const label = `${String(assetObj?.name ?? `Version ${v.id}`)} v${v.number ?? 0}`
      const st = (REVIEW_STATUSES as readonly string[]).includes(String(v.reviewStatus)) ? (v.reviewStatus as ReviewStatus) : 'pending'
      versionMap.set(Number(v.id), { reviewStatus: st, label })
    }
  }

  let statusChanges = 0
  let notesToAdd = 0
  let strokesToAdd = 0
  const missingVersions: number[] = []
  const outOfQueueVersions: number[] = []
  const items: ReviewReplyPreviewItem[] = []
  const simulatedStatus = new Map<number, ReviewStatus>()

  for (const d of reply.decisions) {
    const hit = versionMap.get(d.versionId)
    const noteTrimmed = (d.note ?? '').trim()
    const strokeCount = d.strokes?.length ?? 0
    const outOfQueue = allowedQueue !== null && !allowedQueue.has(d.versionId)
    if (!hit) {
      missingVersions.push(d.versionId)
      items.push({
        versionId: d.versionId,
        label: d.assetName ? `${d.assetName} v${d.versionNumber ?? '?'}` : `Version #${d.versionId}`,
        currentStatus: null,
        incomingStatus: d.status,
        statusChanged: false,
        hasNote: noteTrimmed.length > 0,
        strokeCount,
        missing: true,
        ...(outOfQueue ? { outOfQueue: true } : {}),
      })
      continue
    }
    if (outOfQueue) {
      outOfQueueVersions.push(d.versionId)
      items.push({
        versionId: d.versionId,
        label: hit.label,
        currentStatus: hit.reviewStatus,
        incomingStatus: d.status,
        statusChanged: false,
        hasNote: noteTrimmed.length > 0,
        strokeCount,
        missing: false,
        outOfQueue: true,
      })
      continue
    }
    const curStatus = simulatedStatus.get(d.versionId) ?? hit.reviewStatus
    const statusChanged = curStatus !== d.status
    if (statusChanged) {
      statusChanges++
      simulatedStatus.set(d.versionId, d.status)
    }
    if (noteTrimmed.length > 0 || strokeCount > 0) notesToAdd++
    strokesToAdd += strokeCount
    items.push({
      versionId: d.versionId,
      label: hit.label,
      currentStatus: curStatus,
      incomingStatus: d.status,
      statusChanged,
      hasNote: noteTrimmed.length > 0,
      strokeCount,
      missing: false,
    })
  }

  return {
    reviewer: reply.reviewer?.trim() || 'Offline Reviewer',
    totalDecisions: reply.decisions.length,
    statusChanges,
    notesToAdd,
    strokesToAdd,
    missingVersions,
    outOfQueueVersions,
    items,
  }
}

/**
 * Applies validated review statuses, notes, and normalized draw-over strokes atomically inside
 * one transaction. Enforces Review Queue membership when `opts.playlistId` is supplied, and stores
 * comment prose + strokes once in `notes` (without duplicating prose inside `version-reviews`).
 */
export async function applyReviewReply(
  payload: Payload,
  raw: unknown,
  opts: { playlistId?: number; profileId?: number | null } = {},
): Promise<ReviewReplyApplyResult> {
  const parsed = reviewReplySchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new Error(`Invalid review reply file (${issue?.path?.join('.') || 'root'}: ${issue?.message ?? 'bad format'}).`)
  }
  const reply = parsed.data
  const ids = [...new Set(reply.decisions.map((d) => d.versionId))]
  const allowedQueue = await resolveAllowedQueueVersions(payload, opts.playlistId, ids)
  const reviewerPrefix = reply.reviewer?.trim() ? `[${reply.reviewer.trim()}] ` : ''

  return inTransaction(payload, async (req) => {
    const existingSet = new Set<number>()
    const filesByVersion = new Map<number, Set<number>>()
    if (ids.length > 0) {
      const res = await payload.find({
        collection: 'versions',
        where: { id: { in: ids } },
        depth: 0,
        limit: ids.length,
        pagination: false,
        req,
      })
      for (const v of res.docs) {
        const vid = Number(v.id)
        existingSet.add(vid)
        const fset = new Set<number>()
        for (const f of (v as unknown as { files?: unknown[] }).files ?? []) {
          const fid = idNum(f)
          if (Number.isSafeInteger(fid) && fid > 0) fset.add(fid)
        }
        filesByVersion.set(vid, fset)
      }
    }

    let appliedStatuses = 0
    let notesCreated = 0
    let skippedMissing = 0
    let skippedOutOfQueue = 0

    for (const d of reply.decisions) {
      if (!existingSet.has(d.versionId)) {
        skippedMissing++
        continue
      }
      if (allowedQueue !== null && !allowedQueue.has(d.versionId)) {
        skippedOutOfQueue++
        continue
      }
      const noteText = (d.note ?? '').trim()
      const strokes = d.strokes?.length ? d.strokes : undefined
      const createsNote = Boolean(noteText || strokes)
      const prefixedNote = noteText ? `${reviewerPrefix}${noteText}`.slice(0, MAX_NOTE_LENGTH) : ''

      // Status history stays in version-reviews; comment text and strokes live once in notes.
      const sr = await setReviewStatus(payload, d.versionId, d.status, {
        profileId: opts.profileId ?? undefined,
        req,
      })
      if (sr.changed) appliedStatuses++

      if (createsNote) {
        const fullText = prefixedNote || `${reviewerPrefix}Draw-over annotation`
        const validFileId = d.fileId && filesByVersion.get(d.versionId)?.has(d.fileId) ? d.fileId : undefined
        const annotation = strokes
          ? {
              schema: 1 as const,
              ...(validFileId ? { fileId: validFileId } : {}),
              strokes,
            }
          : undefined
        await payload.create({
          collection: 'notes',
          data: {
            target: { relationTo: 'versions', value: d.versionId },
            body: plainTextToNoteDoc(fullText),
            ...(annotation ? { annotation } : {}),
            ...(opts.profileId ? { profile: opts.profileId } : {}),
          },
          depth: 0,
          req,
        })
        notesCreated++
      }
    }

    return {
      appliedStatuses,
      notesCreated,
      skippedMissing,
      ...(skippedOutOfQueue > 0 ? { skippedOutOfQueue } : {}),
    }
  })
}
