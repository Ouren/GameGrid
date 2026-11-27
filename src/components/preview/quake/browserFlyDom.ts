/** The real page's side of flyBindings.ts. */
import { openModalCount } from '../../app/runtimeActivity'
import type { FlyDom } from './flyBindings'

export function browserFlyDom(viewport: HTMLElement): FlyDom {
  return {
    viewport,
    doc: document,
    win: window,
    // The app counts its own dialogs; the selector catches any other modal one.
    dialogOpen: () => openModalCount() > 0 || document.querySelector('[aria-modal="true"], dialog[open]') !== null,
    watchSize: (callback) => {
      // Fires with a width of 0 when a parent becomes display: none, as the History tab does.
      const observer = new ResizeObserver(callback)
      observer.observe(viewport)
      return () => observer.disconnect()
    },
    watchPage: (callback) => {
      const observer = new MutationObserver(callback)
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'aria-modal'] })
      return () => observer.disconnect()
    },
  }
}
