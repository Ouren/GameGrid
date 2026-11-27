# Third-party notices

`npm run build` ends with `node scripts/third-party-notices.mjs`. It writes `THIRD_PARTY_NOTICES.txt` into the packaged
server (`resources/server/` in the app): name, version, license and license text of each package. The app serves it
at `GET /runtime/third-party-notices` (404 when it was not generated, as on a dev server). Electron and Chromium have
their own notice files next to the executable, which electron-builder adds.

## Which packages it lists

Next bundles libraries into its own chunks and does not say which, so the list is not made by scanning the build:

- every installed package that `package-lock.json` does not mark as dev-only, so it can name packages that are only
  used while building;
- plus anything the Next tracer copied, or esbuild bundled into `dist-electron` and the workers, from outside that set.

Every `package.json` in the shipped server counts, at any depth, so the copies Next carries under `next/dist/compiled`
are listed too, named after their place and Next's version. `@vercel/og` (MPL, used only by `next/og`, which GameGrid
does not use) is deleted from the build by `scripts/prepare-standalone.mjs`. Packaging and `check:licenses` fail if a
file in `src/` or `electron/` imports `next/og`.

A test requires every runtime import in `src/` and `electron/` to be a production dependency, so that a library the
app imports directly cannot be missing from the list. Code that a dependency had already bundled into its own
published files is covered only by that dependency's own license files.

## License texts

A package's own license, notice and copyright files are copied. A package that ships no license file gets the
standard text of its declared license from `scripts/license-texts/`, labelled as such with the declared author. If
there is no standard text for it, the build fails.

libvips (inside sharp's binary package) also gets that package's list of bundled libraries, their versions, the names
of the LGPL source archives, and the full LGPL-3.0, GPL-3.0 and MPL-1.1 texts. Those three were copied from
`LICENSES.chromium.html`, which Electron ships.

## LGPL source code

`.github/lgpl-sources.json` lists, for each LGPL library in `versions.json`, the source archive of the version that
ships, with the SHA-256 its build recipe states, and the three archives of build scripts and patches, each pinned to a
commit. The release job runs `scripts/lgpl-sources.mjs`, which downloads them (only in GitHub Actions) and fails unless
every archive, build scripts included, matches the checksum in the list. The draft release gets them next to the
installer.

**Before tagging**, run the **verify LGPL sources** workflow by hand (Actions tab). It only downloads and checks: no
build, no release. It proves the addresses, and its summary shows the checksum of any build-script archive the list
does not have yet; add those to the list. While one is missing, the release fails. GitHub makes these archives on
request and does not promise the same bytes forever: if a recorded one stops matching, check the commit before
recording a new value.

**After a sharp upgrade** the build stops until the list names the new versions. Take them, and their checksums, from
the recipes of the matching `build-win64-mxe` release.

An installer built anywhere else (`npm run package:installer` on a PC) has no sources beside it: do not hand it out.

## What stops a build without it

- `after-pack.mjs` runs for every package and installer, the release job's included. It stops if the file is missing,
  stale or has no entry for a shipped package.
- `npm run check:licenses` checks the same, then holds every package it can see in the build (traced or bundled) to
  the license allowlist and requires its own license file or an approved exception. Packages that appear only in the
  list are not held to the allowlist.

These checks do not replace a legal review.
