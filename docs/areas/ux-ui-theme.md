# UX/UI theme and colour system (design spec)

> **Status (2026-11-30): partly built.** The shipped theme is `src/prefs/theme.ts` ([docs/architecture/prefs-and-profiles.md](../architecture/prefs-and-profiles.md)). Treat the values here as the original proposal; the code wins.

Status: **proposal** for the UX/UI area. Nothing here is implemented; the lead decides when. Companion to `docs/areas/ux-ui.md` (sections 1, 5.7, 8). Targets Mantine 9, WCAG 2.2 AA (text 4.5:1, UI parts and graphics 3:1). No new packages. Colour is never the only signal.

All contrast ratios below were computed with the WCAG relative-luminance formula, not estimated.

## 1. Mantine theme object (text spec)

Passed to `<MantineProvider theme={theme} defaultColorScheme="auto">` in `src/app/(frontend)/layout.tsx`. The theme lives in one new file (proposed `src/theme/theme.ts`) exporting `theme` via `createTheme`.

| Key | Value |
|---|---|
| `primaryColor` | `grid` (custom 10-shade blue, 1.1) |
| `primaryShade` | `{ light: 6, dark: 4 }` |
| `autoContrast` | `true`, `luminanceThreshold: 0.4` |
| `colors.grid` | see 1.1 |
| `colors.dark` | neutral dark ramp, see 1.2 |
| `colors.gray` | cool neutral ramp, see 1.2 |
| `fontFamily` | `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` (no web fonts: local-first, no network, no font licence issues) |
| `fontFamilyMonospace` | `ui-monospace, "Cascadia Mono", "SF Mono", Consolas, Menlo, monospace` (paths, checksums, ids only; never code content) |
| `headings.fontFamily` | same as `fontFamily`; `fontWeight: '600'` |
| `fontSizes` | xs 12, sm 13, md 14, lg 16, xl 18 (px). Body is 14 px: desktop tool, dense tables |
| `lineHeights` | md 1.45 |
| `radius` / `defaultRadius` | xs 2, sm 4, md 6, lg 8, xl 12 px; `defaultRadius: 'sm'` |
| `spacing` | xs 4, sm 8, md 12, lg 16, xl 24 (px). Density scales these, see section 6 |
| `focusRing` | `'always'` (keyboard and programmatic focus both show a ring) |
| `cursorType` | `'pointer'` |
| `respectReducedMotion` | `true` |
| `white` / `black` | `#FFFFFF` / `#1A1D23` |

### 1.1 Primary ramp `grid` (index 0 to 9)

`#EEF3FF #DCE6FF #BCCEFF #9AB3FF #7C9CFF #4F78F0 #2A55D8 #2447BD #1B3FB0 #142E85`

- Light mode filled uses index 6 `#2A55D8`: white text on it = **6.20:1**; hover index 7 `#2447BD` = 7.75:1.
- Dark mode filled uses index 4 `#7C9CFF`: dark text `#0E1220` on it = **7.15:1** (`autoContrast` picks dark text). The same colour on the dark page background = 6.81:1 (UI part, passes 3:1).

### 1.2 Neutrals

Cool grey with a slight blue cast, so primary and neutrals share a hue family.
Light: page `#FFFFFF`, surface `#F6F7F9`. Dark: page `#16181D`, surface `#1E2128`.
Mantine `gray` ramp: `#F6F7F9 #EEF0F3 #DDE1E7 #C5CBD4 #A3A9B5 #7C8391 #565D6B #4B5563 #2B3039 #1A1D23`.
Mantine `dark` ramp (index 0 lightest): `#E6E8EC #C5CBD4 #A3A9B5 #7C8391 #6B7280 #3A404B #2B3039 #1E2128 #16181D #0F1115`.
Ramp tuning is an implementation detail; the semantic tokens in sections 2 to 8 are the contract.

### 1.3 Default props and component styles

- `Button`: `size: 'sm'`, `radius: 'sm'`. `ActionIcon`: `variant: 'subtle'`, `size: 'lg'` (36 px), and a required `aria-label` (lint rule, not a default).
- `Badge`: `radius: 'sm'`, `variant: 'light'`, `size: 'sm'`, `tt: 'none'` (sentence case, no all-caps).
- `Tooltip`: `withArrow`, `openDelay: 300`, `events: { hover: true, focus: true, touch: false }` (focus must show it too).
- `Table`: `highlightOnHover`, `stickyHeader`, `verticalSpacing` from density. `TextInput`/`Select`: `size: 'sm'`.
- `Anchor`: `underline: 'always'` (links are identified by the underline, not colour only; matches `.gg-link` in the shell).
- `Modal`/`Drawer`: `trapFocus` and `returnFocus` on (Mantine defaults, keep).
- Minimum target size 24x24 px (2.5.8). `ActionIcon` `sm` is 28 px and allowed; never use icon buttons smaller than 24 px.

## 2. Surface, text, border and focus values (WCAG checked)

| Token role | Light | Dark | Ratio / criterion |
|---|---|---|---|
| Text on page | `#1A1D23` | `#E6E8EC` | 16.88 / 14.48 (4.5) |
| Text on surface | `#1A1D23` on `#F6F7F9` | `#E6E8EC` on `#1E2128` | 15.75 / 13.13 |
| Dimmed text (labels, hints) | `#565D6B` | `#A3A9B5` | page 6.62 / 7.53; surface 6.17 / 6.83 (4.5) |
| Strong border (inputs, chip outlines, control edges) | `#7C8391` | `#6B7280` | light page 3.81, surface 3.55; dark page 3.67, surface 3.33 (UI 3:1) |
| Subtle border (dividers, decorative only) | `#DDE1E7` | `#2B3039` | decorative, exempt; never the only edge of a control |
| Focus ring | `#1B3FB0` | `#A9BEFF` | light 8.81 page / 8.22 surface; dark 9.72 page (3:1) |
| Link / primary text | `#1F4FD1` | `#9DB5FF` | 6.78 on white; dark 8.87 on page |
| Primary filled button | bg `#2A55D8`, text `#FFFFFF` | bg `#7C9CFF`, text `#0E1220` | 6.20 / 7.15 (4.5) |

Rules: focus ring is 2 px solid with 2 px offset. It must not be clipped by sticky headers or overflow containers (2.4.11), so scroll containers use `scroll-padding` equal to the sticky header height. Disabled controls are exempt from contrast but keep a text label and `aria-disabled`, not just a faded look.

## 3. Semantic colours

Each status is a **triple**: colour + icon + text label. Badges use the "light" look: foreground text on a tint, plus a 1 px strong-colour border. Foreground-on-tint ratios are shown (all 4.5 or more); each foreground also passes 4.5:1 directly on the page and surface backgrounds, so it can be used as bare text or icon.

| Role | Light fg on tint | Ratio | Dark fg on tint | Ratio |
|---|---|---|---|---|
| ok (watching, parsed) | `#0B6B3A` on `#E3F4EA` | 5.79 | `#5BD38A` on `#14301F` | 7.56 |
| warn (offline, stale) | `#8A5300` on `#FFF1D9` | 5.68 | `#F5B041` on `#3A2A0A` | 7.37 |
| danger (error, failed) | `#B3261E` on `#FDE8E6` | 5.56 | `#FF8A80` on `#3D1815` | 6.87 |
| neutral (idle, unknown, not started) | `#4B5563` on `#EEF0F3` | 6.62 | `#A3A9B5` on `#262A32` | 6.10 |
| info (analysing, queued) | `#1F4FD1` on `#E6EDFF` | 5.79 | `#8FB0FF` on `#172444` | 7.16 |
| missing (file gone) | `#8A3B00` on `#FFEBDD` | 6.72 | `#FFA866` on `#3D2210` | 7.70 |

Direct-on-page checks (light page / dark page): ok 6.61 / 9.41; warn 6.33 / 9.45; danger 6.54 / 7.78; neutral 7.56 / 7.53; info 6.78 / 8.31; missing 7.76 / 9.34.

Warn and missing are deliberately distinguishable without hue: a different icon (triangle vs file-with-slash) and a different word.

### 3.1 Runtime state (replaces the green/red/gray mapping in `RuntimeStatus.tsx`)

| State | Role | Icon (Tabler, MIT) | Visible text | Notes |
|---|---|---|---|---|
| `watching` | ok | `IconEye` | Watching | |
| `offline` | warn | `IconPlugOff` | Offline | Shell currently colours this red. Offline is recoverable, so warn. It is a state, not a fault |
| `error` | danger | `IconAlertOctagon` | Error | Show the short reason in the tooltip and next to it |
| `not started` | neutral | `IconPlayerPause` | Not started | |
| `unknown` | neutral | `IconHelp` | Unknown | Status endpoint unreachable |
| analysing (pendingAnalysis > 0) | info | `IconLoader2` (static when reduced motion) | "N waiting for analysis" | Text already exists |

The existing `aria-label="Source status: watching"` stays. Icons are `aria-hidden`; the text node carries the meaning.

### 3.2 File status

| Status | Role | Icon | Label |
|---|---|---|---|
| Indexed / parsed | ok | `IconCircleCheck` | Parsed |
| Tracked only (no parser; code files are ignored, not shown) | neutral | `IconFile` | Tracked only |
| Analysing / queued | info | `IconClock` | Queued |
| Parse error | danger | `IconFileAlert` | Could not read |
| Missing on disk | missing | `IconFileOff` | Missing on disk |
| Source offline (file state unknown) | warn | `IconPlugOff` | Source offline |

Row level: a missing or errored row also gets a text badge in the name cell, never only a tinted row.

### 3.3 Asset class

Asset classes (3D model, sprite, image, texture, audio, material, scene, animation, other) are **identified by icon + word**, not hue. Default: all class badges use the neutral role with a distinct Tabler icon, so there is no colour vocabulary to learn and nothing to confuse with status. Optional accent (owner decision, section 10): a 3 px left border using the chart palette slot for that class. The accent is decorative; the icon and word still carry the class.

## 4. Tag states (maps to `ux-ui.md` 5.7; the shell today uses outline vs filled only)

Shape, border style and icon carry the state; the accessible name repeats it. Tag chips use the primary hue for derived and manual alike; the difference is structural.

| State | Fill | Border (3:1) | Icon | Text treatment | Accessible name suffix |
|---|---|---|---|---|---|
| Derived | none (transparent) | 1 px solid `border-strong` | sparkle `IconSparkles` | normal | ", derived" |
| Derived, overridden | solid primary tint | 1 px primary | pin `IconPin` | normal | ", overridden by you" |
| Overridden, analysis changed since | as overridden | as overridden | `IconPin` + 6 px dot (dot has a 1 px contrasting ring) | normal | ", overridden by you, analysis now says Y" |
| Manual | solid primary tint | 1 px primary | none | normal | ", added by you" |
| Derived, hidden by user | none | 1 px **dashed** `border-strong` | `IconEyeOff` | dimmed, line-through (still 4.5:1) | ", hidden by you" |

- Tag text uses the text token (16.88 / 14.48), never primary-on-primary. The primary tint is `#DCE6FF` light / `#172444` dark; text on it passes 4.5:1 in both schemes.
- Dashed vs solid vs none border and the icon all differ, so the state survives for users who cannot see the fill.
- "Hidden by you" lives in a collapsed row, as in 5.7. Strike-through is a bonus; the icon and group label are the signal.
- Forced-colours mode: borders and icons survive; fills are dropped, so outline-vs-solid must never be the only difference. Hence icon + dashed border + name.

## 5. Chart palette (Recharts, colour-blind safe)

Based on the Okabe-Ito set, tuned per theme so each series colour passes 3:1 against its background. Never rely on colour alone: every chart also gets direct labels or a legend with markers, distinct marker shapes on lines (circle, square, triangle, diamond), and hatch patterns on bars when there are more than 4 series. Every widget keeps the "Show as table" toggle (section 8 of `ux-ui.md`).

| # | Light (on `#FFFFFF`) | Ratio | Dark (on `#16181D`) | Ratio |
|---|---|---|---|---|
| 1 blue | `#0072B2` | 5.19 | `#56B4E9` | 7.70 |
| 2 orange | `#C75B00` | 4.26 | `#F59A3C` | 8.09 |
| 3 green | `#00876A` | 4.49 | `#2FC59A` | 8.10 |
| 4 magenta | `#B8479A` | 4.77 | `#E58BC4` | 7.46 |
| 5 violet | `#6A5ACD` | 5.31 | `#A99BFF` | 7.46 |
| 6 gold | `#8A6D00` | 4.92 | `#E6C84A` | 10.76 |
| 7 slate | `#4B5563` | 7.56 | `#B8BEC9` | 9.51 |
| 8 red | `#D33B3B` | 4.71 | `#FF7A70` | 6.99 |

Rules: use series 1 to 5 first (best separation under deuteranopia and protanopia); never place red and green adjacent; sequential data uses a single-hue ramp of series 1; "other / rest" is always slate. Gridlines use `border-subtle`; axis text uses dimmed text (4.5:1). Data-bearing elements (bars, lines, points) are at least 3:1 against the chart background, and touching series are separated by a 1 px background-coloured gap. Status charts (assets by status) reuse the section 3 roles plus a label, so a "failed" bar is red-family **and** labelled.

Recharts is not installed yet. This is data only (an array exported from the theme file), so it is a no-op until the dashboard step.

Light-theme series 4 (`#B8479A`) and series 2 (`#C75B00`) are the closest pair for deuteranopia; series 2 and 8 pass 3:1 but should not be used together without a hatch or marker difference.

## 6. Density

Setting in Settings, stored per user (local), applied as `data-density="compact|comfortable|spacious"` on `<html>` and read by CSS variables. Default **comfortable**.

| Token | compact | comfortable | spacious |
|---|---|---|---|
| `--gg-row-h` (table row) | 28 px | 36 px | 44 px |
| `--gg-gap` | 6 px | 10 px | 14 px |
| `--gg-pad-control` (block) | 4 px | 6 px | 8 px |
| `--gg-card-min` (grid card) | 140 px | 180 px | 220 px |
| Font size | 13 | 14 | 15 |

Constraint: compact must not drop interactive targets below 24x24 px (2.5.8). Row height 28 px with a 24 px control inside is the floor. Density changes spacing and size only, never contrast or hidden information. The virtualized grid and table read `--gg-row-h` as their estimated size, so changing density must trigger a re-measure.

## 7. Reduce-motion rules

- Source of truth: OS `prefers-reduced-motion`, with a Settings override (system / reduce / allow). The resolved value is `data-motion="reduce|full"` on `<html>`, mirrored to Mantine via `respectReducedMotion: true`.
- Reduced: all transitions 0 ms; no sprite hover-play (the grid card shows frame 1, as in `ux-ui.md` 5.3); no auto-play of previews or animations (the user presses Play); no animated skeletons or shimmer (static placeholder); spinners replaced by a static icon plus text ("Working..."); progress bars keep updating width with no easing; chart animation off (`isAnimationActive={false}`); no parallax or smooth scrolling.
- Full motion: transitions 120 to 200 ms, ease-out; nothing flashes more than 3 times per second (2.3.1); looping animation longer than 5 s has a pause control (2.2.2).
- Preview scrubbers and orbit are user-driven and stay available in both modes. A Play button always works regardless of the setting; the setting only controls what starts on its own.
- Progress is never shown by motion alone: a percentage or count is always text.

## 8. Design tokens (CSS variables)

Declared in `styles.css` under `:root` (light) and `[data-mantine-color-scheme='dark']`, so they follow Mantine's scheme attribute. Components use these, never raw hex.

```
/* surfaces and text */
--gg-bg            #FFFFFF | #16181D
--gg-surface       #F6F7F9 | #1E2128
--gg-text          #1A1D23 | #E6E8EC
--gg-text-dimmed   #565D6B | #A3A9B5
--gg-border        #7C8391 | #6B7280      /* controls, 3:1 */
--gg-border-subtle #DDE1E7 | #2B3039      /* decorative only */
--gg-focus         #1B3FB0 | #A9BEFF
--gg-link          #1F4FD1 | #9DB5FF
--gg-primary       #2A55D8 | #7C9CFF
--gg-on-primary    #FFFFFF | #0E1220
--gg-primary-tint  #DCE6FF | #172444
/* status: fg + tint (same pattern for warn, danger, neutral, info, missing) */
--gg-ok-fg         #0B6B3A | #5BD38A
--gg-ok-bg         #E3F4EA | #14301F
--gg-warn-fg       #8A5300 | #F5B041
--gg-warn-bg       #FFF1D9 | #3A2A0A
--gg-danger-fg     #B3261E | #FF8A80
--gg-danger-bg     #FDE8E6 | #3D1815
--gg-neutral-fg    #4B5563 | #A3A9B5
--gg-neutral-bg    #EEF0F3 | #262A32
--gg-info-fg       #1F4FD1 | #8FB0FF
--gg-info-bg       #E6EDFF | #172444
--gg-missing-fg    #8A3B00 | #FFA866
--gg-missing-bg    #FFEBDD | #3D2210
/* charts: --gg-chart-1 .. --gg-chart-8 take the section 5 values for the active scheme */
/* shape, density, motion */
--gg-radius        4px
--gg-row-h         36px     /* set by density */
--gg-gap           10px     /* set by density */
--gg-motion        150ms    /* 0ms when data-motion=reduce */
```

Forced colours: add `@media (forced-colors: active)` rules that set borders to `CanvasText`/`ButtonText` and keep icons, so no state depends on fill.

## 9. Proposals for the UX/UI session (code changes, not done here)

1. Add `src/theme/theme.ts` (theme object, `grid` ramp, chart palette array) and pass it to `MantineProvider` in `layout.tsx`.
2. Add the token block (section 8) and `data-density` / `data-motion` handling to `styles.css`, plus a small client component that sets those attributes from Settings and `prefers-reduced-motion`.
3. `RuntimeStatus.tsx`: map `offline` to warn (currently red), add icons per 3.1, keep the text and `aria-label`.
4. `TagChips.tsx`: add the sparkle / pin / eye-off icons, the dashed hidden state and the accessible-name suffixes from section 4 (today it has two looks: outline for derived, filled for the rest).
5. Add an axe run in both schemes, and a contrast unit test that reads the token values and asserts the ratios in this file, so a later palette edit cannot silently break AA.
6. Icons need `@tabler/icons-react` (MIT), already proposed in `ux-ui.md` section 6 as an owner question. Until approved, use text-only labels rather than inline SVG for file content.
7. Cross-reference: `ux-ui.md` section 5.7 and section 8 should link to this file. Not edited here (not this session's file).

## 10. Open questions

1. Primary hue: blue (`grid`) is a neutral default. Does the owner have a brand colour? Only `colors.grid` and the `--gg-primary*` tokens change, and every ratio must be rechecked.
2. Asset-class accent border (3.3): wanted, or icon and word only?
3. Density default (comfortable), and whether Settings exposes all three.
4. Approve `@tabler/icons-react` (needed for the icon-plus-colour rule).
