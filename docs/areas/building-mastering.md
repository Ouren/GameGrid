# Area: Building / Mastering (build, packaging, release)

> **Status (2026-11-30): built in 1.0.** This page is the original design, written before the code; the as-built description is [docs/architecture/desktop.md](../architecture/desktop.md), [docs/architecture/scripts.md](../architecture/scripts.md) and [docs/installer.md](../installer.md). Where they differ, the code and the architecture page win.

Owner session: Building/Mastering. Status: proposal, 2026-11-23. Nothing here is built yet.
Sources: `gamegrid-context-package.md` (sections 2–5, 8), `.claude/plans/v1-loop-runbook.md`.
Facts not re-verified against live docs today are marked **(verify)**.

## 1. Recommended decisions

### 1.1 Repo layout and package manager
- **Single package, not a monorepo, for v1.** One `package.json` at the root with folders:
  - `electron/` main process + preload (TypeScript, compiled with `tsc` or esbuild to `dist-electron/`)
  - `src/app/` Next.js App Router (Payload's `(payload)` and `(frontend)` route groups)
  - `src/payload/` collections, config, adapters (storage adapter interfaces live here, runbook step 2)
  - `src/workers/` scanners/parsers run off the server thread (later steps)
  - `scripts/` build helpers (license check, notices generation)
  - `build/` icons, entitlements, installer resources
  - `docs/`
- Reason: Payload + Next expect one app root; a workspace split (apps/desktop, apps/web, packages/*) adds hoisting and symlink problems for electron-builder and Next's file tracing with no v1 payoff. Revisit when a hosted/cloud server or shared parser package is real.
- **npm** (runbook already says `npm run build`). Commit `package-lock.json`, use `npm ci` in CI. Avoid pnpm for now: its symlinked `node_modules` is a known source of trouble for electron-builder and Next standalone tracing **(verify if reconsidered)**.
- Pin Node in `.nvmrc` / `engines` to the Node major bundled by the chosen Electron version, so the native ABI matches between dev server and packaged app.

### 1.2 How Electron runs the Next/Payload server
- **Build Next with `output: 'standalone'`** (Payload needs a real Node server; static export is impossible). Ship `.next/standalone`, `.next/static` and `public/` as app resources.
- **Run the server in an Electron `utilityProcess`**, not in the main process:
  - a crash or long scan in the server cannot freeze the window or main event loop;
  - it runs on Electron's bundled Node, so native modules are built once for Electron's ABI;
  - main can restart it and pipe its stdout/stderr into a log file.
- **Ports:** bind to `127.0.0.1` only, on a port chosen at runtime (ask the OS for a free port, pass `PORT`/`HOSTNAME` via env). Never `0.0.0.0`. Main waits for a ready message from the child (or polls `/api/health`) before `loadURL`.
- **Local hardening:** generate a per-launch random token, pass it to the server, inject it into the window's requests (`session.webRequest` header or cookie), and reject requests without it, so other local processes and browsers can't drive the API. `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, restrictive `will-navigate` and `setWindowOpenHandler` (external links go to `shell.openExternal` after an allowlist check).
- **Data location:** SQLite DB, thumbnail cache and logs under `app.getPath('userData')`, passed to the server via env. Never inside the install dir or asar.
- **Dev mode:** `next dev` on a fixed dev port, Electron loads it; same env contract as production.
- **Single instance:** `app.requestSingleInstanceLock()` — two instances on one SQLite file is a locking/corruption risk.
- **Shutdown:** on `before-quit`, ask the server to close the DB (WAL checkpoint) and exit, with a timeout kill.

### 1.3 Native modules
| Module | Why | Plan |
|---|---|---|
| `@libsql/client` (pulled in by `@payloadcms/db-sqlite`) | Payload DB driver | Ships prebuilt per-platform packages (`@libsql/<platform>-<arch>`) **(verify)**; Node-API, so no Electron rebuild expected **(verify in step 1 gate)**. Unpack from asar. |
| `better-sqlite3` | Index DB (listed in package §3) | Needs a rebuild for Electron's ABI. **Recommend: don't add it in v1 unless step 3 shows libSQL is too slow** — one SQLite driver means one native story and one locking model. If added: `@electron/rebuild` (electron-builder runs it via `install-app-deps`), unpack from asar. |
| `sharp` | Thumbnails (step 5) | Prebuilt `@img/sharp-<platform>` + `@img/sharp-libvips-*` packages (Node-API). Unpack `sharp` and `@img`. Install per-arch on native runners. |
| `@parcel/watcher` | Folder watching (step 3) | Prebuilt per-platform packages, Node-API **(verify)**. Unpack from asar. chokidar (pure JS, MIT) is the no-native fallback — decide in step 3. |

Rules:
- **asar on, with `asarUnpack`** for every `*.node` and the packages above, e.g. `["**/*.node", "**/node_modules/sharp/**", "**/node_modules/@img/**", "**/node_modules/@libsql/**", "**/node_modules/@parcel/watcher*/**"]`.
- Build **per OS on native runners**; don't cross-compile native modules. On macOS ship separate x64 and arm64 builds first; a universal binary with several native modules is fiddly — later.
- Mark native packages in `serverExternalPackages` in `next.config` and check they appear in `.next/standalone/node_modules` **(verify)**.
- The step 1 gate runs the **packaged** app, not just dev, because asar and native mistakes only show up there.

### 1.4 Packaging tool and installers
- **electron-builder (MIT).** One config for all three OSes, built-in `asarUnpack`, native-dep rebuild, NSIS/DMG/AppImage/deb targets, and `electron-updater` for later. Electron Forge (MIT) is the official alternative and would work, but needs more plugins for the same result, and its Webpack/Vite plugins don't help with a Next standalone server.
- v1 targets:
  - **Windows:** NSIS installer, per-user install (no admin), x64. Optional portable zip.
  - **macOS:** DMG + zip (zip is what auto-update uses), x64 and arm64.
  - **Linux:** AppImage + `.deb`, x64. Flatpak/Snap later.
- Packaged content: `dist-electron/**`, `.next/standalone/**` (with `.next/static` and `public` copied in), `THIRD_PARTY_NOTICES.txt`, `LICENSE`.
- Never bundled: FBX SDK; Blender, FFmpeg, OpenUSD (separate optional worker images, package §3).

### 1.5 Code signing (no cloud in v1 — options)
- **Unsigned builds are fine for dev/alpha**, with documented warnings: Windows SmartScreen "unknown publisher"; macOS Gatekeeper blocks unsigned/unnotarized apps (right-click → Open, or remove the quarantine attribute); Linux needs nothing.
- **macOS for real releases:** Apple Developer Program (paid, about USD 99/yr) → Developer ID Application cert, hardened runtime, notarization via `notarytool` (electron-builder `notarize` option). Electron needs JIT entitlements such as `com.apple.security.cs.allow-jit` **(verify the exact set)**.
- **Windows for real releases:** (a) an OV/EV cert, which since 2023 must live on a hardware token or HSM — awkward for CI; (b) Azure Trusted Signing — cheap and CI-friendly, but a cloud service (owner call); (c) SignPath Foundation free signing for OSS — needs approval, cloud-hosted **(verify eligibility)**.
- Signing secrets only in GitHub Actions encrypted secrets, used only on tag builds, never in the repo.

### 1.6 Auto-update (no cloud in v1 — options)
1. **v1 default: no auto-update.** The app makes no network calls for updates; users download new versions from GitHub Releases.
2. **Opt-in "check for updates"** with `electron-updater` against GitHub Releases (`github` provider, reads `latest*.yml`). Off by default; the user turns it on. macOS updates require signed builds (Squirrel.Mac) **(verify)**; Windows NSIS updates work unsigned but trigger SmartScreen.
3. Later: a self-hostable static update feed (`generic` provider) for studios behind firewalls.
- Recommend: ship (1); wire (2) behind a disabled-by-default setting once macOS signing exists.

### 1.7 CI (GitHub Actions)
- `ci.yml` on push/PR, `ubuntu-latest`: `npm ci`, typecheck, lint, unit tests, `next build`, license check, notices drift check. npm cache.
- `package.yml` on tag `v*` and manual dispatch: matrix `windows-latest`, `macos-13` (x64), `macos-14` (arm64), `ubuntu-latest` → `npm ci` → build → `electron-builder --publish never` → smoke test the packaged app (launch, under `xvfb-run` on Linux; wait for server health; Payload write/read; quit) → upload artifacts. Creating a draft GitHub Release stays a manual step until the owner approves releases.
- Pin actions by commit SHA; default `permissions: contents: read`, `contents: write` only in the release job.
- Dependabot (or Renovate) for npm and actions, weekly.

### 1.8 Automated license checks
- Tool: `license-checker-rseidelsohn` (maintained fork of `license-checker`, BSD-3-Clause **(verify)**), matching the runbook's `npx license-checker --summary`.
- Run on **production deps only** with an allowlist:
  `MIT; ISC; BSD-2-Clause; BSD-3-Clause; Apache-2.0; 0BSD; BlueOak-1.0.0; CC0-1.0; Unlicense; Python-2.0; Zlib; CC-BY-4.0`
- Anything else (GPL, AGPL, LGPL, MPL, SSPL, BUSL, UNKNOWN, UNLICENSED, custom) **fails CI** and stops the loop, per the runbook. Approved exceptions go in `scripts/license-exceptions.json` with package, version, license, reason and owner sign-off date.
- Components the npm metadata misses must be checked by hand: libvips inside sharp's prebuilt binaries (LGPL-3.0, dynamically linked **(verify)** — needs a notice and owner acknowledgement), and Electron's Chromium and its LGPL FFmpeg build (notices ship in Electron's `LICENSES.chromium.html`).
- Dev-only deps: report and warn, don't fail, but nothing GPL may end up in build output.

### 1.9 Third-party notices file
- Generate `THIRD_PARTY_NOTICES.txt` at build time from production deps (name, version, license, copyright, full license text), using the same tool's file output or `generate-license-file` (ISC **(verify)**).
- Append non-npm components from `scripts/notices-extra/`: Electron (MIT) plus Chromium's `LICENSES.chromium.html` (already in the Electron dist; keep it), libvips (LGPL-3.0 text and source link), SQLite (public domain note), libSQL (MIT **(verify)**).
- Ship it in the installer and show it under About → Licenses.
- CI check: regenerate and fail if the committed file differs, so no dependency lands without its notice.

## 2. Dependencies (build/release area)

| Package | Role | License | Confidence |
|---|---|---|---|
| electron | Shell | MIT | High |
| electron-builder | Packaging/installers | MIT | High |
| electron-updater | Optional updates (later) | MIT | High |
| @electron/rebuild | Native rebuild (only if better-sqlite3 is added) | MIT | High |
| next | App/server | MIT | High |
| payload, @payloadcms/next, @payloadcms/db-sqlite | CMS + DB adapter | MIT | High |
| @libsql/client | SQLite driver under db-sqlite | MIT | Medium (verify) |
| sharp | Thumbnails | Apache-2.0 | High |
| libvips (in @img/sharp-libvips-*) | Image library | LGPL-3.0 | Medium (verify) — **flag** |
| @parcel/watcher | Watcher | MIT | High |
| better-sqlite3 | Optional index DB | MIT | High |
| typescript / esbuild | Compile main and preload | Apache-2.0 / MIT | High |
| concurrently, wait-on | Dev scripts (next dev + electron) | MIT | High |
| license-checker-rseidelsohn | License gate + notices | BSD-3-Clause | Medium (verify) |
| actions/checkout, setup-node, upload-artifact | CI | MIT | High |

No GPL in this list. libvips (LGPL, dynamic) and Electron's FFmpeg (LGPL) need notices and owner acknowledgement, not removal.

## 3. Runbook mapping and gates

**Step 1 (Scaffold)** is this area's main step. Proposed additions to its gate:
1. `npm ci && npm run build` passes (Next standalone + Electron main compiled).
2. Dev: `npm run dev` opens the window and the Next server answers on 127.0.0.1.
3. Packaged: `electron-builder --dir` for the host OS; the unpacked app starts the server in a utilityProcess on a random localhost port, and a Payload write/read round trip works **from the packaged app**.
4. DB file is in `userData`; WAL on; `busyTimeout` > 0; transactions on.
5. `npm run license:check` passes; `THIRD_PARTY_NOTICES.txt` is generated and up to date.
6. The server rejects requests without the per-launch token (one test).
7. `ci.yml` is green on the step branch if the owner allows a push; otherwise the same script passes locally.

Later steps that touch this area:
- **Step 3:** adding `@parcel/watcher` (or better-sqlite3) → update asar unpack rules, re-run the packaged smoke test.
- **Step 5:** adding sharp → packaged smoke test makes one thumbnail; libvips notice present.
- **Step 7:** Three.js (MIT), PixiJS (MIT) — license check only.
- **After step 8 / before 1.0:** `package.yml` matrix for all three OSes, signing, release process.

## 4. Open questions for the owner
1. **Signing budget:** pay for Apple Developer ID (about USD 99/yr) and a Windows option (Azure Trusted Signing, a hardware-token cert, or apply to SignPath OSS)? Or ship unsigned alphas first?
2. **Auto-update:** is "no updates, download from GitHub Releases" fine for v1, with an opt-in GitHub Releases check later? Or no update network calls at all by default?
3. **libvips (LGPL-3.0) via sharp:** acceptable as a dynamically linked, noticed component? The alternative is jimp (MIT, pure JS, slower).
4. **One SQLite driver:** drop better-sqlite3 and use libSQL (through Payload) for the index too, unless benchmarks say otherwise?
5. **v1 platforms:** Windows x64, macOS x64 + arm64, Linux x64? Linux arm64? Which Linux formats (AppImage, deb, rpm, Flatpak)?
6. **App identity:** `appId`, product name and publisher name for installers and certs.
7. **CI pushes:** may step branches be pushed so Actions runs, or is CI local-only until you say so (the runbook says nothing is pushed without your go-ahead)?
8. **Release channel:** are GitHub Releases on this repo the only distribution point for v1?
