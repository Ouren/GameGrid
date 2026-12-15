import React from 'react'

// The GameGrid logo is the owner's trademark, not MIT (assets/brand/LICENSE). It is imported from there,
// never copied into src/, and shown with <img>.
import mark from '../../../assets/brand/gamegrid-mark.svg'
import wordmarkDark from '../../../assets/brand/gamegrid-wordmark-dark.svg'
import wordmarkLight from '../../../assets/brand/gamegrid-wordmark-light.svg'

export const MARK_SRC: string = mark.src

/**
 * The wordmark. Both variants are in the page and the style sheet shows the one for the active theme, so
 * the first paint is already right. The hidden one is out of the accessibility tree too.
 */
export function Wordmark() {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- a small bundled static image */}
      <img src={wordmarkLight.src} alt="GameGrid" decoding="async" className="gg-wordmark gg-wordmark-light" />
      {/* eslint-disable-next-line @next/next/no-img-element -- a small bundled static image */}
      <img src={wordmarkDark.src} alt="GameGrid" decoding="async" className="gg-wordmark gg-wordmark-dark" />
    </>
  )
}

/** The square mark alone, where space is tight. */
export function Mark({ size = 24 }: { size?: number }) {
  // eslint-disable-next-line @next/next/no-img-element -- a small bundled static image
  return <img src={MARK_SRC} alt="GameGrid" width={size} height={size} data-testid="logo-mark" />
}
