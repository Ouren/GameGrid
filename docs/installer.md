# Windows installer

GameGrid's installer and portable Windows zip are built with electron-builder (NSIS + zip). `npm run package:dir` still builds the unpacked app; the release packaging is a separate step.

```sh
npm run package:installer   # writes release/installer/GameGrid-Setup-<version>.exe and GameGrid-<version>-win.zip
```

The first build downloads the NSIS tools (about 2 MB) from `electron-userland/electron-builder-binaries` on
GitHub. electron-builder checks them against checksums in its own code and caches them.

## The installer is unsigned

There is no code-signing certificate. **Windows SmartScreen warns** when someone runs the downloaded installer, or `GameGrid.exe` extracted from the portable zip
("Windows protected your PC", unknown publisher). To continue, they choose **More info**, then **Run anyway**.
Say so wherever the installer or zip is offered for download.

## What it does

- Runs a classic multi-page Windows Setup Wizard (Welcome, MIT License, Install Location, optional Desktop shortcut, Finish).
- Installs for the current user only, without administrator rights.
- Adds a Start menu shortcut with the app icon, and an optional Desktop shortcut (unchecked by default).
- When left checked on the final page of a fresh install, launches GameGrid directly into its in-app **First-Run Setup Wizard** to create your profile, first project, and optional service connections (such as GitHub).
- **Uninstalling keeps your data.** Projects, notes and settings stay in `%APPDATA%\GameGrid`. Delete that
  folder yourself to remove them.
- The installed app uses the same data folder as a `package:dir` build, so it picks up existing data without re-running the Setup Wizard.
- **Portable zip:** `GameGrid-<version>-win.zip` contains the unpacked app (`GameGrid.exe`). Extract into its own folder and run `GameGrid.exe` directly; it adds no Start menu shortcut or uninstall entry, uses the same `%APPDATA%\GameGrid` data folder, and opens the First-Run Setup Wizard if that workspace is brand new.
- You can re-open the Setup Wizard later from **Settings → About and data → Setup wizard**.

## Smoke test

```sh
npm run smoke:installer     # builds, installs, starts, uninstalls; waits for the gate lock
```

It never installs the real installer. It builds a **test-only NSIS variant** with its own app id
(`dev.gamegrid.app.smoketest`), product name ("GameGrid Smoke Test") and data folder, so its install folder,
uninstall entry, Start menu shortcut and data cannot be those of a real GameGrid. It then:

1. runs the unpacked test build, which creates the data folder;
2. installs silently into a temporary folder;
3. checks that the installed `THIRD_PARTY_NOTICES.txt` is the built file byte for byte, and that Settings > Credits
   in the installed app shows it (on a data folder inside the temporary folder; a window appears for a few seconds);
4. starts the installed app in smoke mode and checks that it sees the earlier data;
5. uninstalls, and checks that the app, its registry entries and its shortcut are gone and the data is kept;
6. removes the test data.

It reads the per-user registry keys, shortcuts and folders named for GameGrid before and after, and fails if
anything belonging to a real GameGrid changed. Close GameGrid first: a running app changes its own data files.

If a run is killed and leaves "GameGrid Smoke Test" installed, uninstall it in Windows settings. The test
refuses to start until then.

The scripts are in `scripts/installer.mjs`.
