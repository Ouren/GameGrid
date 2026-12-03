# Area: Audio (1.1; planned as 1.1.1)

Status: built on branch `claude/v1-1-1-audio-516577`. The owner moved it into 1.1 on 2026-12-02, and it merges through the lead's gate.
The lead's decisions on §10 are in §11. Model: the video support shipped in 1.0
(`src/analysis/video.ts`, `src/preview/index.ts`, `src/runtime/fileResponse.ts`,
`src/components/preview/VideoPlayer.tsx`).

The owner's brief: "1.1.1 should support audio, as there is already video support."

## 1. Rules this area keeps

- **Our own header reader.** Every format fact comes from GameGrid's own parser. The input is untrusted:
  every read is bounds-checked, chunk/page/frame counts and nesting are capped, and anything unexpected
  throws `AudioParseError`, the way video throws `VideoParseError`. Clean-room, MIT: written from the
  public format descriptions, with no code, UI or text copied from other projects. No new dependency.
- **No decoding in the server.** The server process never decodes compressed audio (MP3, Vorbis, Opus,
  AAC, FLAC). Playback is the browser's own `<audio>` element over the existing ranged
  `/files/:id/raw` route. The one exception the lead must approve: §6 reads raw PCM sample values
  (plain integers and floats, no codec) to draw a waveform. See the "Lead decides" list in §10.
- **Reads only through `src/storage`.** Ranged `FileAccess.openRead`, the same `readRange` pattern as
  video (fixed length, no cancel mid-read). User folders stay read-only. Nothing is written beside a
  file. Thumbnails go to the cache store under the existing key scheme.
- **Code files are never parsed.** The analyzer accepts by extension from the asset table only.
- **Out of bounds:** `src/tasks/sync`, `src/github` and `electron/**` are not touched.

## 2. Formats and what ships in 1.1.1

| Format | Header facts from | Duration | Loop points | Cues | Plays in the app (Chromium) | Slice |
|---|---|---|---|---|---|---|
| WAV / RIFF (PCM, float, IMA/MS ADPCM, mu-law, A-law) | `fmt `, `fact`, `data` size | exact (data size / block align, or `fact`) | `smpl` loops | `cue ` count | PCM 8/16/24/32 and float: yes. ADPCM: no (message) | **A** |
| RF64 / BW64 | `ds64` holds the 64-bit sizes | exact | `smpl` | `cue ` | yes (same codecs) | **A** (cheap: one extra chunk) |
| BWF (WAV with `bext`) | `bext` time reference only | as WAV | as WAV | as WAV | as WAV | **A** (cheap: one fixed field) |
| OGG Vorbis | identification header | last page's granule position (one tail read) | `LOOPSTART` / `LOOPEND` / `LOOPLENGTH` comments | none | yes | **A** |
| OGG Opus (`.ogg`, `.opus`) | `OpusHead` | last granule minus pre-skip, at 48 kHz | same comments in `OpusTags` | none | yes | **A** |
| MP3 | ID3v2 skipped (size checked), first frame header, Xing/Info or VBRI | frame count from Xing/Info/VBRI, else estimated from size and bitrate (`durationEstimated`) | none in the format; LAME encoder delay and padding reported | none | yes | **A** |
| FLAC | `STREAMINFO`, `VORBIS_COMMENT`, `CUESHEET` | exact (total samples) | loop comments | `CUESHEET` track count | yes | **A** |
| AIFF / AIFC | `COMM` (80-bit sample rate), `SSND`, `MARK`, `INST` | exact | `INST` sustain loop via `MARK` positions | `MARK` count | **no** (Chromium has no AIFF demuxer): facts and waveform only, with the "can't be played here" message | B |
| M4A / AAC (ALAC) | MP4 box walk: `mvhd`/`mdhd`, the `soun` track's `stsd` | exact | none | none | AAC: yes. ALAC: no (message) | B |

**Proposal:** slice A is 1.1.1. Slice B goes into 1.1.1 only if slice A has passed review with time to
spare, otherwise 1.1.2. The lead decides. Reasons: slice A is what Godot, Unity and Unreal projects
actually hold (WAV, OGG, MP3, FLAC). AIFF can't be played here. M4A needs the video box walker shared
(§9), which touches shipped video code.

The "plays" column is what Chromium is expected to do. An e2e test per format confirms it in our
Electron build before 1.1.1 ships. A format that turns out not to play gets the message, not a fix.

Not planned: WMA, AC3, CAF, MIDI, tracker modules (`.it`, `.xm`, `.mod`), FMOD/Wwise banks
(`.bank`, `.bnk`, `.wem`). They stay tracked-only files.

Detection: the content decides the parser, not the extension (`RIFF`/`RF64`/`BW64`, `OggS`, `fLaC`,
`ID3` or an MPEG frame sync, `FORM`+`AIFF`/`AIFC`, `ftyp`). An `.ogg` that turns out to hold Theora video
and no audio stream throws `AudioParseError('no audio stream')`.

## 3. Facts per file (`file-metadata`, analyzer `audio`, version 1)

```ts
interface AudioInfo {
  container: 'wav' | 'rf64' | 'ogg' | 'mp3' | 'flac' | 'aiff' | 'aifc' | 'm4a'
  codec: string            // 'pcm', 'float', 'adpcm-ima', 'adpcm-ms', 'mulaw', 'alaw', 'vorbis', 'opus', 'mp3', 'flac', 'aac', 'alac', or the raw tag
  durationS?: number       // same `seconds()` bounds as video
  durationEstimated?: true // MP3 without a Xing/Info/VBRI header
  sampleRate?: number      // 1..768000
  channels?: number        // 1..255
  bitDepth?: number        // PCM, FLAC, AIFF: bits per sample
  bitrateKbps?: number     // lossy formats: nominal or average
  vbr?: boolean            // MP3, Vorbis
  lossless: boolean
  loop?: { startS: number; endS: number; startSample: number; endSample: number; source: 'smpl' | 'comments' | 'inst' }
  loopCount?: number       // how many loops `smpl` lists (the first one is `loop`)
  cueCount?: number        // `cue ` points, FLAC CUESHEET tracks, AIFF markers
  encoderDelay?: number    // MP3 (LAME): samples of silence the encoder added at the start...
  encoderPadding?: number  // ...and at the end. These are why an MP3 loop clicks.
  timeReference?: number   // BWF: sample offset since midnight
  peaks?: number[]         // §6: up to 256 values, 0..255 (PCM formats only)
  peaksSampled?: true      // §6: the peaks come from windows, not every sample
}
```

All numbers go through range checks like video's `dimension`, `frameRate` and `seconds`. A value out of
range is left out, not clamped. Loop comments are accepted only as plain sample counts (digits); other
spellings are ignored. A loop whose end is past the file's end, or whose start is not before its end, is
left out.

## 4. Derived tags

| Tag | When |
|---|---|
| `audio` | always |
| `mono` / `stereo` / `multichannel` | 1 / 2 / 3+ channels |
| `lossless` / `lossy` | from the codec |
| `looping` | loop points were found (`smpl`, loop comments, AIFF `INST`) |
| `has-cues` | `cueCount > 0` |
| `short` | under 2 s (one-shot sound effects) |
| `long` | 60 s or more (music, ambience) |

`looping` means the file *says* where to loop. It does not mean the engine loops it (Godot keeps that in
the `.import` file; that join is a later step for the Godot area). The thresholds are constants in the
analyzer, named and tested.

## 5. Player (`AudioPlayer.tsx`, preview kind `audio`)

New preview source: `{ kind: 'audio'; url; durationS?; loop?: { startS; endS }; peaks?: number[]; playable?: false }`.
`getPreviewSource` returns it for the audio extensions, like `video()` does: analyzer facts are hints,
and a failed analysis still lets the browser try the file. `fileResponse.ts` gets the content types
(`audio/wav`, `audio/ogg`, `audio/mpeg`, `audio/flac`, `audio/aiff`, `audio/mp4`), because with
`nosniff` the element will not play opaque bytes.

- **Never autoplays.** No `autoplay` attribute, `preload="metadata"`, and nothing calls `play()` except a
  user action (or a sync message that a user action on the other compare pane sent). An e2e test
  checks the element is still paused after load.
- **Controls:** play/pause button, a scrubber (`<input type="range">`), a time readout
  (`0:12.345 / 1:30.000`, using `formatTime` from `videoTime.ts`), a Loop checkbox (whole file), a
  **Loop region** checkbox when the file has loop points, a Sound on/off toggle and a volume slider.
- **Volume starts low:** 25% every time a player mounts. Not remembered between files in 1.1.1 (a
  remembered setting would belong to ui-prefs; easy to add later).
- **Loop region** plays from the start and jumps back to `loop.startS` at `loop.endS`, checked every
  animation frame while playing. The browser element cannot loop sample-accurately, so the hint says
  it is "close to the engine's loop, not exact". It is for checking the loop is in the right place.
- **Waveform:** when `peaks` exist, an SVG drawn behind the scrubber (played part in the accent colour,
  theme-aware), loop region shaded. Purely visual (`aria-hidden`).
- **Keyboard and screen readers:** every control is a native button, checkbox or range, so Tab and the
  arrow keys work as the browser provides them. Arrow keys on the scrubber move 1 s, Page Up/Down 10 s,
  Home/End the ends. Space toggles play only while focus is inside the player (no page-wide key
  handlers). The scrubber has `aria-label="Audio position"` and `aria-valuetext="0:12 of 1:30"`. The
  play button's label says what it will do ("Play audio" / "Pause audio"). No live region ticks during
  playback. The readout is not announced on every frame.
- **Can't play:** a media error, or a format §2 marks unplayable, shows "Sorry, this audio format can't be
  played here." with the facts still shown, like video's `UNPLAYABLE`.
- `onRendered` fires on `loadedmetadata` (audio has no first frame). The panel's `data-rendered`
  contract stays the same for tests.

The player is a new component and not a mode of `VideoPlayer`: frame stepping and the frame readout make
no sense for audio, and keeping `VideoPlayer` untouched keeps the shipped video tests as they are. The
small play-state sync helpers (`applyPlayState`, the SyncBus wiring) move into a shared hook only if the
reviewer prefers that; by default they are repeated, about 30 lines.

## 6. Waveform thumbnail

Cheap and safe for PCM only (WAV/RF64 PCM and float, AIFF/AIFC uncompressed). There is no codec: the
samples are integers or floats at known offsets.

- The analyzer computes 256 peak values (max absolute sample over each 1/256 of the `data` chunk,
  all channels).
- `data` up to 32 MiB: one streamed pass through ranged reads (the stream is read to its end, never
  cancelled mid-read). Larger: 256 windows of 16 KiB, one per bucket (4 MiB in all), and
  `peaksSampled: true` is stored. The hint says the waveform is approximate.
- Peaks go into `metadata.peaks` (256 small integers) for the player's SVG. The thumbnail is drawn from
  them into an RGBA buffer by our own code and encoded to WebP with `sharp`, as `quakeThumbnail.ts`
  already does. sharp only encodes pixels we made; it never reads the audio file.
- Compressed formats (MP3, OGG, FLAC, M4A) get **no** waveform in 1.1.1, and the file browser shows the
  audio type icon. Later option, not in this plan: draw it in the renderer with Web Audio's
  `decodeAudioData` under a size cap, which keeps decoding in the browser sandbox. That is the lead's
  call (§10), because the result would have to be sent back to the server to become a thumbnail.

## 7. Search, filters and compare

- **Filters:** nothing new in the filter language. `type is audio` works today (`assetType`). The tags in
  §4 make `tag is looping`, `tag is mono`, `tag is long`, `tag is lossy` work through the existing tag
  field, saved views and highlights included. Numeric filters ("duration over 30 s") would need new
  operators in `filterSchema.ts`, a contract change; proposed for later, not in 1.1.1.
- **Search:** names and paths as today. The tags are searchable like every derived tag.
- **File page:** a facts list under the player: duration, sample rate, channels, bit depth or bitrate,
  codec, loop start and end (times and samples), cue count, MP3 encoder delay and padding.
- **Compare:** two audio players side by side. With "Synced views" on they share position and play state
  through the existing SyncBus. Playing both at once would be noise, so compare adds an **A / B
  listen** switch: both play in sync, only the chosen side is audible (the other is muted, not paused),
  so switching is instant. The facts lists sit under each side and differences are marked (for
  example 44.1 kHz on one version and 48 kHz on the other, or a loop point that moved).
- **Naming and audits:** `src/naming/classes.ts` already has an `audio` class; the new extensions are
  added to it. The large-files audit has no `audio` kind; adding one (default 100 MB) is optional and
  listed in §10.

## 8. Files touched

| File | Change |
|---|---|
| `src/analysis/audio.ts` (new) | the analyzer, `AudioParseError`, caps |
| `src/analysis/index.ts` | register `audioAnalyzer` |
| `src/storage/classify-table.ts` | add `flac`, `opus`, `wave` (slice A); `aif`, `aiff`, `aifc`, `m4a` (slice B). **File IO's table: needs gg-fileio's sign-off.** Files with these extensions are reclassified on the next scan. (`flac` is in the naming list today but not here.) |
| `src/naming/classes.ts` | same extensions in `AUDIO` |
| `src/preview/types.ts`, `src/preview/index.ts` | `audio` preview kind and source |
| `src/runtime/fileResponse.ts` | audio content types |
| `src/components/preview/AudioPlayer.tsx` (new), `PreviewPanel.tsx`, `CompareView.tsx` | the player, A/B listen |
| `src/components/app/TypeIcon.tsx` | audio icon if it has none |
| `docs/context.md`, `README` feature list, `docs/areas/open-questions.md` | one line each |

## 9. Caps and safety

| Cap | Value |
|---|---|
| Head read | 1 MiB |
| Tail read (OGG last page, MP3 ID3v1 check) | 64 KiB |
| RIFF/AIFF chunks walked | 256 headers; walked with ranged header reads, because `smpl` and `cue ` often come *after* a large `data` chunk |
| One metadata chunk body (`smpl`, `cue `, `LIST`, `INST`, `MARK`, `bext`) | 256 KiB |
| `smpl` loops kept | 16 |
| Vorbis/Opus/FLAC comment block | 256 KiB, 1,024 comments, each comment 1 KiB. Pictures (`METADATA_BLOCK_PICTURE`) skipped |
| OGG pages walked in the head | 64 |
| ID3v2 tag skipped | size from the synchsafe field, must be inside the file |
| FLAC metadata blocks | 64 |
| PCM peak pass | 32 MiB streamed, else 4 MiB sampled |

Every read has a fixed length (as video's `readRange`), the abort signal is checked between reads, and
analysis of a 1 GB WAV reads under 5 MiB. M4A (slice B) reuses video's box walker: the helpers move
from `video.ts` into `src/analysis/isoBmff.ts` with no change in behaviour, and the video tests must stay
green unchanged. That is why M4A is slice B.

Tests: fixtures are built byte by byte in `tests/helpers/fixturesAudio.ts` (no third-party sample
files, so no licences to check). Integration tests per format and per fact. A fuzz test in the style of
`engine-fuzz.int.spec.ts`: truncated and mutated headers only ever throw `AudioParseError` and stay
within the read caps. e2e: never autoplays, volume starts at 25%, keyboard path through every control,
the "can't be played" message, loop region, compare A/B. Every test command runs through
`node scripts/gate-lock.mjs run -- <command>`.

## 10. Lead decides

1. Slice B (AIFF and M4A) in 1.1.1 or 1.1.2.
2. Reading raw PCM samples in the analyzer for the waveform (§6): allowed under "never decode untrusted
   audio in the server process", or not? If not, there are no waveforms in 1.1.1 and the rest is
   unchanged.
3. An `audio` kind in the large-files audit (default 100 MB): in or out.
4. gg-fileio's sign-off on the new extensions in `classify-table.ts`.
5. Volume: 25% on every mount (proposed), or remembered through ui-prefs.

## 11. Decisions (lead, 2026-11-30) and what was built

1. Slice B is **in 1.1.1**: AIFF/AIFC, and M4A through the video analyzer's MP4 box reader, now shared
   in `src/analysis/isoBmff.ts` (with `readRange.ts`). `video.ts` uses the same code, and its tests
   run unchanged.
2. Reading raw PCM for the waveform is **allowed**. It runs on the same analysis path, job queue and
   cancel signal as the other analyzers. The `data` size is cut to the file's end before any read.
   Each analysis is capped at 40 MiB of reads (`AUDIO_MAX_READ_BYTES`, enforced by the reader:
   1 MiB head, 32 MiB streamed peaks or 4 MiB sampled). Compressed formats get no waveform, and
   there is no Web Audio round trip.
3. The large-files audit has an `audio` kind, default 100 MB.
4. The new extensions in `classify-table.ts` wait for File IO's sign-off.
5. Volume is remembered per profile in preferences (`audio.volume`, 0 to 1, 25% on first use, an
   unusable value falls back to 25%). Only the user's slider changes it.

Built as follows, where it differs from the plan above:
- Bitrates are whole kbps. Vorbis gives no `vbr` flag. M4A gives no bitrate.
- M4A's sample rate comes from the track's timescale, because the sample entry's 16-bit field cannot
  hold 96 kHz.
- Loop ends are exclusive everywhere (`smpl` ends are inclusive in the file, so 1 is added).
- The preview source carries the facts (`facts`) and `playable: false` for AIFF, ADPCM, ALAC, AC-3 and E-AC-3.
- Compare: **Listen to A / B** shows when both sides are audio and *Synced views* is on.
- Files: `src/analysis/audio*.ts`, `src/preview/audio.ts`, `src/preview/audioPlayback.ts`,
  `src/components/preview/AudioPlayer.tsx`. Tests: `tests/int/analysis-audio.int.spec.ts` (with a seeded
  corpus of 200 broken files per format), `tests/int/preview-source.int.spec.ts`, `tests/e2e/audio.e2e.spec.ts`.
