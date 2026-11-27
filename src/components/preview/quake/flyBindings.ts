/**
 * Connects the fly controller to a page (docs/engines/quake.md §4.1-§4.3): which events reach it and
 * which ones make it let go of the lock and the keys. The page's objects are passed in
 * (browserFlyDom.ts), so that stand-ins can take their place.
 */
import type { FlyController, FlyEvent, LockPort } from './flyController'
import { requestLock, type LockTarget } from './pointerLock'

export interface FlyViewport extends EventTarget, LockTarget {
  /** 0 while the preview is hidden (display: none). */
  readonly offsetWidth: number
  contains(node: never): boolean
  focus(options?: { preventScroll?: boolean }): void
}

export interface FlyDocument extends EventTarget {
  readonly pointerLockElement: unknown
  readonly visibilityState: string
  readonly activeElement: unknown
  exitPointerLock(): void
}

export interface FlyDom {
  viewport: FlyViewport
  doc: FlyDocument
  win: EventTarget
  dialogOpen(): boolean
  /** Calls back when the viewport's size changes. Returns the way to stop. */
  watchSize(callback: () => void): () => void
  /** Calls back when the page's content changes, where a dialog would appear. Returns the way to stop. */
  watchPage(callback: () => void): () => void
}

/** Returns the way to undo it all, which releases the lock and the keys. */
export function bindFly(controller: FlyController, dom: FlyDom, listener: (event: FlyEvent) => void): () => void {
  const { viewport, doc, win } = dom
  const shown = () => viewport.offsetWidth > 0
  const port: LockPort = {
    locked: () => doc.pointerLockElement === viewport,
    available: () => doc.visibilityState === 'visible' && shown() && !dom.dialogOpen(),
    request: () => requestLock(viewport),
    exit: () => doc.exitPointerLock(),
    focus: () => viewport.focus({ preventScroll: true }),
  }
  controller.attach(port, listener)

  const stops: (() => void)[] = []
  const on = <E extends Event>(target: EventTarget, type: string, handle: (event: E) => void, options?: AddEventListenerOptions) => {
    target.addEventListener(type, handle as EventListener, options)
    stops.push(() => target.removeEventListener(type, handle as EventListener, options))
  }
  const release = () => controller.release()
  const within = (node: unknown) => node !== null && node !== undefined && (node === viewport || (node instanceof Object && viewport.contains(node as never)))

  on<KeyboardEvent>(viewport, 'keydown', (event) => {
    if (dom.dialogOpen()) return release()
    const prevent = controller.keyDown({
      code: event.code,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      repeat: event.repeat,
      defaultPrevented: event.defaultPrevented,
      onViewport: event.target === viewport,
    })
    if (prevent) event.preventDefault()
  })
  // On the window, so that a key let go elsewhere is let go here too.
  on<KeyboardEvent>(win, 'keyup', (event) => controller.keyUp(event.code), { capture: true })

  on<FocusEvent>(viewport, 'focusout', (event) => {
    // Keys belong to the viewport itself; the lock also ends when focus leaves what is on it.
    if (event.target === viewport || !within(event.relatedTarget)) release()
  })
  on(win, 'blur', release)
  on(doc, 'visibilitychange', () => {
    if (doc.visibilityState !== 'visible') release()
  })
  on(viewport, 'contextmenu', release)
  stops.push(
    dom.watchSize(() => {
      if (!shown()) release()
    }),
    dom.watchPage(() => {
      if (dom.dialogOpen()) release()
    }),
  )

  on(doc, 'pointerlockchange', () => controller.lockChanged())
  on(doc, 'pointerlockerror', () => controller.lockError())
  on<MouseEvent>(doc, 'mousemove', (event) => controller.mouseMove(event.movementX, event.movementY))

  // The picture only: the buttons and panels on it keep their clicks.
  const onPicture = (target: unknown) => target === viewport || (target as { tagName?: string } | null)?.tagName === 'CANVAS'
  // A press that starts on a button and is let go elsewhere clicks the element holding both: the viewport.
  let pressedOn: EventTarget | null | undefined
  on<MouseEvent>(viewport, 'mousedown', (event) => void (pressedOn = event.target), { capture: true })
  on<MouseEvent>(viewport, 'click', (event) => {
    const from = pressedOn
    pressedOn = undefined
    if (event.button !== undefined && event.button !== 0) return
    if (onPicture(event.target) && (from === undefined || onPicture(from))) controller.click()
  })

  // Not passive: when the wheel sets the speed, the page must not scroll.
  on<WheelEvent>(
    viewport,
    'wheel',
    (event) => {
      const target = event.target as { closest?: (selector: string) => unknown } | null
      if (target?.closest?.('.gg-vp-panel')) return
      if (controller.wheel({ deltaY: event.deltaY, deltaMode: event.deltaMode, ctrlKey: event.ctrlKey, viewportFocused: doc.activeElement === viewport })) event.preventDefault()
    },
    { passive: false },
  )

  return () => {
    // First, while the lock can still be given back.
    controller.detach()
    for (const stop of stops) stop()
  }
}
