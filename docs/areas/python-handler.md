# Area: Python Handler

> **Status (2026-11-30): not built in 1.0.** GameGrid 1.0 runs no Python. These are scoping notes only.

Owner session: Python Handler. Status: scoping (2026-11-23). Source of truth: `gamegrid-context-package.md` and `.claude/plans/v1-loop-runbook.md`.

## 1. Summary

The GameGrid core (Electron + Payload + Next.js + SQLite) is TypeScript/Node and stays Python-free. This area covers running **optional external tools**, many of them Python-driven or GPL (Blender, Unreal editor Python, OpenUSD's `usdcat`/Python bindings, FFmpeg), as **separate processes** that the MIT core talks to through a narrow, language-neutral job protocol. The core never imports, links, or bundles those tools. It only spawns them (or an optional worker image) and reads files and JSON back.

**Is Python needed in v1? No, with one flag.**

- No v1 build step (runbook 1 to 8) requires a Python runtime in the core.
- **Flag:** the context package lists `godot_parser` (MIT) for Godot `.tscn`/`.tres`. That is a **Python** library (stevearc/godot_parser). Using it in v1 would put Python on the user's machine for a core feature. Recommendation: write a small TypeScript parser for the Godot text resource format in step 6 (the format is simple, sectioned `[header key=value]` text), clean-room from Godot's public docs, and do not depend on `godot_parser`. Owner decision needed (Q1).
- Other listed parsers are not Python either: UAssetAPI and CUE4Parse are **C#/.NET**, which raises the same "separate process" question for step 6 (Q2). The process interface in this doc is written to cover them too.
- Unreal preview export (editor Python / commandlet) runs in the **user's own Unreal install**. That is a v1 *design* concern only if the owner wants the export step in v1 (Q3).

So in v1 this area delivers a **design and an interface stub**, not a working Python integration. The first real consumer is Tier 2 converters, which are after v1.

## 2. Scope

### In v1
- The `ToolRunner` interface (TypeScript, in core, MIT) and the job/result JSON schema (Zod).
- A tool **manifest** format and discovery rules (where tools are found, how they are declared).
- A fake tool used only in tests (a Node script, not Python), to prove the protocol, timeouts, and failure handling.
- Failure-handling rules every runner must follow.
- License boundary rules (what may and may not sit in the MIT repo).
- The `godot_parser` decision (Q1), feeding step 6.

### Out of v1
- Shipping or downloading Blender, FFmpeg, OpenUSD, or any worker image.
- Tier 2 converters (USD/USDZ, Alembic, DAE, 3DS, 3MF).
- Turntable video rendering (needs Blender or FFmpeg).
- A bundled Python runtime, pip installs, or virtualenv management.
- Running user-supplied Python scripts or plugins (a pipeline-toolkit-style hook system). Never in v1; any later version is clean-room, not Shotgun Toolkit.
- Remote or cloud worker queues (the interface allows them later).
- Unreal export automation, unless the owner pulls it in (Q3).

## 3. Modules and interfaces

All core code is TypeScript under MIT. Proposed layout (names are a starting point):

```
src/tools/
  runner.ts         ToolRunner interface + JobSpec/JobResult types
  schema.ts         Zod schemas for manifest, job, result
  discovery.ts      find and validate tool manifests
  local-process.ts  LocalProcessRunner: spawns a CLI, no shell
  container.ts      (after v1) ContainerRunner for worker images
  fake-tool/        test-only fake tool (Node script)
```

### 3.1 ToolRunner

```ts
interface ToolRunner {
  list(): Promise<ToolInfo[]>;                     // discovered + validated tools
  run(job: JobSpec, signal?: AbortSignal): Promise<JobResult>;
}

type JobSpec = {
  jobId: string;              // uuid
  tool: string;               // manifest id, e.g. "blender-glb-convert"
  operation: string;          // one of the manifest's declared operations
  inputs: StorageRef[];       // resolved through the storage adapter, never raw UI paths
  params: Record<string, unknown>; // validated against the operation's schema
  outputDir: StorageRef;      // a fresh per-job scratch dir the core owns
  timeoutMs: number;
};

type JobResult =
  | { status: "ok"; outputs: OutputFile[]; metadata: unknown; logs: string }
  | { status: "failed"; code: FailureCode; message: string; logs: string };

type FailureCode =
  | "tool_missing" | "tool_invalid" | "bad_input" | "timeout"
  | "crashed" | "bad_output" | "cancelled" | "unsupported";
```

### 3.2 How jobs are sent and results come back

- **Transport:** a child process. The core writes `job.json` into the job's scratch dir and passes its path as one argument. No shell (`spawn` with `shell: false`, args as an array), no large data over stdin, no sockets.
- **Result:** the tool writes `result.json` and its output files into `outputDir`. The exit code plus `result.json` is the answer. stdout/stderr are captured, capped (for example 1 MiB), and kept as logs only, never parsed for data.
- **Validation:** `result.json` is parsed with Zod. Every output path must resolve inside `outputDir` (reject `..`, absolute paths, symlinks pointing out). Output files then go through the normal core pipeline (for a GLB: glTF-Validator and the step 5 tag derivation), exactly as if the user had added the file.
- **Ingest:** only then are outputs copied through the storage adapter into derived storage and linked to the Version. They are stored as derived values and never touch user overrides.
- **Progress (optional):** tools may append JSON lines to `progress.jsonl`; the core may tail it. Not required in v1.

The same file-based contract works for a local CLI, a C# parser binary, an Unreal commandlet wrapper, or a container with the scratch dir mounted, so later runners change only the launch step.

### 3.3 Discovery

- Tools are declared by a **manifest** (`gamegrid-tool.json`), never found by scanning `PATH` for arbitrary binaries.
- Manifest fields: `id`, `version`, `license` (SPDX), `executable` (or an image ref, after v1), `args` template, `operations` (each with input extensions, a params schema, output kinds), and an optional version probe (for example `blender --version`).
- Search locations: a per-user tools folder in app data, plus explicit paths the user sets in settings ("path to my Blender"). Nothing auto-downloads.
- On discovery the core validates the manifest with Zod, checks the executable exists, and runs the version probe with a short timeout. Invalid tools are listed as unavailable with the reason, not hidden.
- Manifests for third-party tools may live in the MIT repo as data; the tools themselves never do.

### 3.4 Sandboxing (v1, best effort on a single-user machine)

The machine account is the v1 security boundary, so this contains accidents and untrusted files, not hostile users.

- No shell, a fixed argument template, and only manifest-declared operations.
- Minimal environment: an allowlist (`PATH`, temp, locale), not the full Electron env. No GitHub tokens or app secrets.
- Working directory is the job's scratch dir. Inputs are read-only copies, or paths the tool must not write to.
- Hard timeout per job; kill the whole process tree on timeout or cancel (Windows: job object or `taskkill /T /F`; POSIX: process group).
- Concurrency limit (default 1 to 2 jobs) so a converter cannot freeze the app.
- Blender: run with `--background --factory-startup --disable-autoexec`, since .blend files can carry embedded Python.
- After v1, container runners add real isolation (no network, read-only input mount, CPU and memory limits).

### 3.5 Failure handling

- Every failure becomes a `JobResult` with a `FailureCode`; the runner never throws into the indexer.
- A failed job never changes the source file, its tags, or user overrides. The Version has no derived preview, and the UI shows "preview unavailable: <reason>" with the log.
- `tool_missing` is a normal state: features that need an absent tool show as unavailable.
- Partial outputs from a failed or timed-out job are discarded with the scratch dir.
- No automatic retries in v1, only a manual "retry" action.
- Malformed or hostile input must at worst produce `bad_input`, `crashed`, or `timeout`, matching the "parsers fail safely" rule.

## 4. Dependencies and licenses

| Item | Where it runs | License | v1? | Notes |
|---|---|---|---|---|
| Node `child_process` | core | MIT (Node) | yes | Built in; no new npm dependency needed. |
| Zod | core | MIT | yes | Already in the stack. |
| tree-kill or similar | core | MIT (verify) | maybe | Only if built-in tree kill is unreliable on Windows; license check first. |
| Python (CPython) | external only | PSF-2.0 | no | Never bundled by the core. |
| godot_parser | would be external | MIT | **avoid** (Q1) | Python. Prefer a TS parser in step 6. |
| UAssetAPI / CUE4Parse | external process | MIT / Apache-2.0 | step 6 (Q2) | C#/.NET; needs a .NET runtime or a self-contained binary. |
| Blender | external / worker image | **GPL-2.0-or-later** | no | Separate process only; never linked or bundled. Scripts that `import bpy` are likely GPL-covered; keep them out of the MIT tree (Q4). |
| FFmpeg | external / worker image | **LGPL-2.1+ or GPL**, per build | no | Separate process only; never ship a GPL build with the app. Avoid fluent-ffmpeg (deprecated). |
| OpenUSD | worker image | TOST (modified Apache-2.0) | no | Tier 2, after v1. |
| Unreal editor Python / commandlets | user's own install | Unreal EULA (proprietary) | Q3 | Never shipped; check the EULA before shipping an export helper. |
| Autodesk FBX SDK | never | proprietary | never | Never bundled, never called by a worker we ship. |

## 5. Runbook mapping

| Step | Relation to this area |
|---|---|
| 1 Scaffold | Build contains no Python; license check runs. No work here. |
| 2 Storage adapter | Job inputs, outputs, and scratch dirs are `StorageRef`s. The adapter needs a scratch/temp area. |
| 3 Scanning | None. Tool jobs are queued, never run from the watcher hot path. |
| 4 Data model | Tool outputs are derived values; overrides untouched. A `Job` record (status, tool, logs) is optional, not required in v1. |
| 5 Metadata + thumbnails | Tool outputs pass the same glTF validation and tag derivation. |
| 6 Engine parsers | **Main touchpoint.** Decide Q1 (Godot in TS) and Q2 (how C# Unreal parsers run). A C# binary would run through `LocalProcessRunner`. |
| 7 Preview | Consumes derived GLBs; Tier 1 needs no tool. |
| 8 Git | None. |
| after v1 | Tier 2 converters, turntables, Unreal export, worker images. |

If v1 stays Python-free and Godot parsing is in TS, the `ToolRunner` code can wait until step 6 needs it (C# parser) or until after v1.

## 6. Tests and gates

Attach to whichever step first ships `ToolRunner` (step 6 or a post-v1 step):

- **Protocol:** fake Node tool returns ok; outputs are schema-validated and ingested.
- **Failure matrix:** missing executable → `tool_missing`; non-zero exit → `crashed`; hang → `timeout` and the process tree is gone; garbage `result.json` → `bad_output`; output path with `..` or absolute → rejected; `AbortSignal` → `cancelled`.
- **No side effects on failure:** source checksum, tags, and overrides unchanged after every failure case.
- **No shell:** filenames with spaces, quotes, `;`, `&`, `$()` are passed literally.
- **Env allowlist:** the fake tool echoes its env; no token-like variables present.
- **Log cap:** a tool writing 50 MB to stdout does not grow memory past the cap.
- **License gate:** `license-checker` shows no GPL dependency in the core; grep finds no `.py` files and no `bpy` imports in the MIT tree.
- **Windows:** tree kill and path handling tested on Windows, the owner's platform.

## 7. Open questions for the owner

1. **Godot parser:** drop `godot_parser` (Python) and write a small clean-room TypeScript parser for `.tscn`/`.tres` in step 6, keeping v1 Python-free?
2. **Unreal metadata in step 6:** UAssetAPI/CUE4Parse are C#. Ship a self-contained binary run through the process interface, require a user-installed .NET runtime, or track `.uasset` by file metadata only in v1 (like `.umap`)?
3. **Unreal preview export:** in v1 or after? If in v1, it is the first real `ToolRunner` consumer and needs the Unreal EULA check first.
4. **Blender helper scripts:** scripts that `import bpy` are likely GPL-covered. Put them in a separate GPL-licensed package shipped with the optional worker image, or leave them out entirely?
5. **Worker distribution (after v1):** OCI/Docker images, a downloadable tool bundle, or "bring your own Blender/FFmpeg path" only? This decides whether `ContainerRunner` is needed on a desktop app at all.
6. **FFmpeg:** rely only on a user-installed FFmpeg for turntables, so we never distribute a GPL build?
