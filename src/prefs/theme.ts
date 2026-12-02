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
