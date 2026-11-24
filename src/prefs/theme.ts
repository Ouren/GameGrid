/**
 * Mantine theme object (docs/areas/ux-ui-theme.md section 1). Plain data only, so the server layout
 * can pass it to the client MantineProvider. Colours were checked for WCAG 2.2 AA in the spec.
 */
import { createTheme } from '@mantine/core'
import type { MantineColorsTuple } from '@mantine/core'

const grid: MantineColorsTuple = ['#EEF3FF', '#DCE6FF', '#BCCEFF', '#9AB3FF', '#7C9CFF', '#4F78F0', '#2A55D8', '#2447BD', '#1B3FB0', '#142E85']

export const theme = createTheme({
  primaryColor: 'grid',
  primaryShade: { light: 6, dark: 4 },
  autoContrast: true,
  luminanceThreshold: 0.4,
  colors: { grid },
  fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  fontFamilyMonospace: 'ui-monospace, "Cascadia Mono", "SF Mono", Consolas, Menlo, monospace',
  headings: { fontWeight: '600' },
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
  },
})
