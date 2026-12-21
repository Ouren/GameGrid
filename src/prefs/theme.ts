/**
 * Mantine theme object (docs/areas/ux-ui-theme.md section 1). Plain data only, so the server layout
 * can pass it to the client MantineProvider. Colours were checked for WCAG 2.2 AA in the spec.
 */
import { createTheme } from '@mantine/core'
import type { MantineColorsTuple } from '@mantine/core'

const grid: MantineColorsTuple = ['#EEF3FF', '#DCE6FF', '#BCCEFF', '#9AB3FF', '#7C9CFF', '#4F78F0', '#2A55D8', '#2447BD', '#1B3FB0', '#142E85']

/** A neutral with a little blue in it: 7 is the dark page, 8 the side panels, 6 raised controls, 4 borders. */
const dark: MantineColorsTuple = ['#D5D9E2', '#B7BDC9', '#98A1B1', '#6B7385', '#333B4D', '#2B3242', '#232938', '#171B25', '#12151D', '#0D1016']

export const theme = createTheme({
  primaryColor: 'grid',
  primaryShade: { light: 6, dark: 4 },
  autoContrast: true,
  luminanceThreshold: 0.4,
  colors: { grid, dark },
  fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  fontFamilyMonospace: 'ui-monospace, "Cascadia Mono", "SF Mono", Consolas, Menlo, monospace',
  // One type scale: page 22, section 17, sub-section 15, body 14.
  headings: { fontWeight: '600', sizes: { h1: { fontSize: '22px', lineHeight: '1.25' }, h2: { fontSize: '17px', lineHeight: '1.35' }, h3: { fontSize: '15px', lineHeight: '1.4' }, h4: { fontSize: '14px', lineHeight: '1.4' } } },
  radius: { sm: '6px' },
  fontSizes: { xs: '12px', sm: '13px', md: '14px', lg: '16px', xl: '18px' },
  defaultRadius: 'sm',
  focusRing: 'always',
  cursorType: 'pointer',
  respectReducedMotion: true,
  black: '#1A1D23',
  components: {
    // Links are told apart by the underline, not by colour alone.
    Anchor: { defaultProps: { underline: 'always' } },
    Badge: { defaultProps: { radius: 'sm', tt: 'none' } },
    Tooltip: { defaultProps: { withArrow: true, openDelay: 300 } },
    Table: { defaultProps: { highlightOnHover: true } },
    // No dot inside the thumb: with it, a switch looks like a radio button.
    Switch: { defaultProps: { withThumbIndicator: false } },
  },
})

const installer: MantineColorsTuple = ['#eef5fc', '#d9ecff', '#b9d8f8', '#9ec5fe', '#7ea9d6', '#3a6ea5', '#0a246a', '#081d56', '#0b2242', '#061530']

const classicDark: MantineColorsTuple = ['#eef1f6', '#d5dce8', '#b0b8c9', '#7d879c', '#465066', '#32394a', '#2d3343', '#232834', '#1a1f2b', '#12151d']

/** Default 2000s-installer Classic Mantine theme (paired with `[data-gg-theme='classic']` in styles.css). */
export const classicTheme = createTheme({
  primaryColor: 'installer',
  primaryShade: { light: 6, dark: 4 },
  autoContrast: true,
  luminanceThreshold: 0.4,
  colors: { installer, dark: classicDark },
  fontFamily: 'Tahoma, "Segoe UI", system-ui, -apple-system, Arial, sans-serif',
  fontFamilyMonospace: 'ui-monospace, "Cascadia Mono", "SF Mono", Consolas, Menlo, monospace',
  headings: {
    fontWeight: '700',
    sizes: {
      h1: { fontSize: '20px', lineHeight: '1.25' },
      h2: { fontSize: '16px', lineHeight: '1.3' },
      h3: { fontSize: '14px', lineHeight: '1.35' },
      h4: { fontSize: '13px', lineHeight: '1.4' },
    },
  },
  radius: { xs: '0px', sm: '2px', md: '2px', lg: '2px', xl: '2px' },
  fontSizes: { xs: '12px', sm: '13px', md: '14px', lg: '16px', xl: '18px' },
  defaultRadius: 'sm',
  focusRing: 'always',
  cursorType: 'pointer',
  respectReducedMotion: true,
  black: '#111111',
  white: '#ffffff',
  components: {
    Anchor: { defaultProps: { underline: 'always' } },
    Badge: { defaultProps: { radius: 'sm', tt: 'none' } },
    Tooltip: { defaultProps: { withArrow: true, openDelay: 300 } },
    Table: { defaultProps: { highlightOnHover: true } },
    Switch: { defaultProps: { withThumbIndicator: false } },
  },
})

import type { UiStyle } from './constants'

const tournament: MantineColorsTuple = ['#fbf4de', '#f3e0ad', '#e7c268', '#d49b1a', '#2b63a3', '#855805', '#6c4700', '#553800', '#3d2800', '#261800']

const tournamentDark: MantineColorsTuple = ['#eef3fa', '#d3ddec', '#b0bccf', '#7c8ba3', '#4b5a70', '#2f3948', '#29323f', '#1b212a', '#141921', '#0d1117']

/** Unreal Tournament '99 inspired metallic variant of Classic with Gold (Light) and Metal (Dark) sets. */
export const tournamentTheme = createTheme({
  primaryColor: 'tournament',
  primaryShade: { light: 6, dark: 4 },
  autoContrast: true,
  luminanceThreshold: 0.4,
  colors: { tournament, dark: tournamentDark },
  fontFamily: 'Tahoma, "Segoe UI", system-ui, -apple-system, Arial, sans-serif',
  fontFamilyMonospace: 'ui-monospace, "Cascadia Mono", "SF Mono", Consolas, Menlo, monospace',
  headings: {
    fontWeight: '700',
    sizes: {
      h1: { fontSize: '20px', lineHeight: '1.25' },
      h2: { fontSize: '16px', lineHeight: '1.3' },
      h3: { fontSize: '14px', lineHeight: '1.35' },
      h4: { fontSize: '13px', lineHeight: '1.4' },
    },
  },
  radius: { xs: '0px', sm: '1px', md: '1px', lg: '2px', xl: '2px' },
  fontSizes: { xs: '12px', sm: '13px', md: '14px', lg: '16px', xl: '18px' },
  defaultRadius: 'sm',
  focusRing: 'always',
  cursorType: 'pointer',
  respectReducedMotion: true,
  black: '#111111',
  white: '#ffffff',
  components: {
    Anchor: { defaultProps: { underline: 'always' } },
    Badge: { defaultProps: { radius: 'sm', tt: 'none' } },
    Tooltip: { defaultProps: { withArrow: true, openDelay: 300 } },
    Table: { defaultProps: { highlightOnHover: true } },
    Switch: { defaultProps: { withThumbIndicator: false } },
  },
})

/** Selects the Mantine theme object for the profile's chosen UI style (`classic` is the default). */
export function themeForStyle(style?: UiStyle) {
  if (style === 'modern') return theme
  if (style === 'tournament') return tournamentTheme
  return classicTheme
}
