/**
 * The overview from above (docs/engines/quake.md §2.7): a floor plan with a floor slider, an arrow
 * where the fly camera is, and "click to go there". The plan is a 2D canvas, drawn once for each
 * floor and view, in slices, and kept. The 3D view draws nothing for it. The arrow is moved by
 * writing to its element at the rate of the camera hooks, never through React state.
 *
 * By keyboard: with the plan focused, the arrow keys move a pointer over it (Shift for larger steps)
 * and Enter goes there. Where the pointer is, in map units, is said after each move.
 */
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react'

import { createOverviewDrawing, fromOverview, landingPoint, OVERVIEW, overviewFrame, type OverviewFrame, type OverviewPicture } from '@/engine/quake/overview'
import type { PickFilter } from '@/engine/quake/pick'
import { VIEWER_UNIT, type ViewerScene } from '@/engine/quake/viewerScene'

import { toQuake } from './flyController'
import { arrowPlace, createOverviewCache, defaultFloorStep, FLOOR_STEPS, floorCut, overviewKey, overviewStatus, runOverview } from './overviewModel'
import { fullWidthSlider } from './uiStyles'
import type { Fly } from './useFly'

/** Pixels the keyboard pointer moves by, without and with Shift. */
const STEP = 4
const LARGE_STEP = 32

interface Props {
  scene: ViewerScene
  filter: PickFilter
  fly: Fly
}

/** The picture on the canvas now: a click means what is seen, also while the next one is drawn. */
interface Shown {
  picture: OverviewPicture
  cut: number | null
}

const busyNote: CSSProperties = { position: 'absolute', left: 4, bottom: 4, margin: 0, padding: '1px 6px', borderRadius: 4, fontSize: '0.8rem', pointerEvents: 'none', color: '#f1f3f5', background: 'rgba(16, 18, 22, 0.78)' }

const marker: CSSProperties = { position: 'absolute', pointerEvents: 'none', width: 22, height: 22, transform: 'translate(-50%, -50%)' }

function Overview({ scene, filter, fly, frame }: Props & { frame: OverviewFrame }) {
  const [step, setStep] = useState(() => defaultFloorStep(scene))
  const [drawn, setDrawn] = useState<{ key: string; status: OverviewPicture['status']; whole: boolean } | null>(null)
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  const [said, setSaid] = useState('')
  const [cache] = useState(() => createOverviewCache<OverviewPicture>())
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const arrowRef = useRef<HTMLSpanElement>(null)
  const shownRef = useRef<Shown | null>(null)
  const helpId = useId()
  const sliderId = useId()
  const cut = floorCut(scene, step)
  const key = overviewKey(filter, step)
  const { controller, mode, cameraListenerRef, goToPlace } = fly

  // The filter is a new object for every toggle; the key says whether the picture is another one.
  const filterRef = useRef(filter)
  useEffect(() => {
    filterRef.current = filter
  }, [filter])

  useEffect(() => {
    const paint = (picture: OverviewPicture) => {
      const context = canvasRef.current?.getContext('2d')
      if (!context) return
      context.putImageData(new ImageData(picture.pixels, OVERVIEW.size, OVERVIEW.size), 0, 0)
      shownRef.current = { picture, cut }
      setDrawn({ key, status: picture.status, whole: cut === null })
    }
    const kept = cache.get(key)
    if (kept) {
      const timer = setTimeout(() => paint(kept), 0)
      return () => clearTimeout(timer)
    }
    const drawing = createOverviewDrawing(scene, frame, { hidden: filterRef.current.hidden, showTools: filterRef.current.showTools, cut })
    return runOverview(drawing, (picture) => {
      cache.set(key, picture)
      paint(picture)
    })
  }, [scene, frame, cache, key, cut])

  useEffect(() => {
    const apply = (position: readonly number[], yaw: number) => {
      const arrow = arrowRef.current
      if (!arrow) return
      const place = arrowPlace(frame, scene.origin, position, yaw)
      arrow.style.left = `${place.left}%`
      arrow.style.top = `${place.top}%`
      arrow.style.transform = `translate(-50%, -50%) rotate(${place.turn}deg)`
      arrow.style.opacity = place.outside ? '0.55' : '1'
      arrow.dataset.left = String(place.left)
      arrow.dataset.top = String(place.top)
      arrow.dataset.outside = String(place.outside)
    }
    cameraListenerRef.current = apply
    // Where it is now: no frame may be drawn for a long while.
    const pose = controller.pose()
    apply(toQuake(pose.position, scene.origin), pose.yaw)
    return () => {
      cameraListenerRef.current = null
    }
  }, [frame, scene, controller, cameraListenerRef])

  const go = (px: number, py: number) => {
    const shown = shownRef.current
    if (shown) goToPlace(landingPoint(scene, frame, shown.picture, px, py, shown.cut))
  }

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    // The click says where now: a keyboard pointer left behind would take Enter back to its old place.
    setPointer(null)
    setSaid('')
    const box = event.currentTarget.getBoundingClientRect()
    if (!(box.width > 0 && box.height > 0)) return
    go(((event.clientX - box.left) / box.width) * frame.size, ((event.clientY - box.top) / box.height) * frame.size)
  }

  /** A pixel of the plan as map coordinates, in words. */
  const place = (px: number, py: number) => {
    const [x, z] = fromOverview(frame, px, py)
    return `Pointer at X ${Math.round(x * VIEWER_UNIT + scene.origin[0])}, Y ${Math.round(scene.origin[1] - z * VIEWER_UNIT)}.`
  }

  /** Where the keyboard pointer starts: on the fly camera, or in the middle. */
  const start = () => {
    const arrow = arrowRef.current
    if (controller.mode() === 'orbit' || !arrow) return { x: frame.size / 2, y: frame.size / 2 }
    return { x: (Number(arrow.dataset.left ?? 50) / 100) * frame.size, y: (Number(arrow.dataset.top ?? 50) / 100) * frame.size }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const from = pointer ?? start()
    const by = event.shiftKey ? LARGE_STEP : STEP
    const move: Record<string, [number, number]> = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }
    const delta = move[event.key]
    if (delta) {
      event.preventDefault()
      const held = (value: number) => Math.min(Math.max(value, 0), frame.size - 0.5)
      const next = { x: held(from.x + delta[0]), y: held(from.y + delta[1]) }
      setPointer(next)
      setSaid(place(next.x, next.y))
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (!event.repeat) go(from.x, from.y)
    }
  }

  const floorWords = cut === null ? 'The whole level' : `Cut at height ${Math.round(cut * VIEWER_UNIT + scene.origin[2])} (map units)`
  const busy = drawn?.key !== key

  return (
    <div data-testid="quake-overview" data-state={busy ? 'drawing' : drawn.status} style={{ maxWidth: OVERVIEW.size }}>
      <div style={{ position: 'relative' }}>
        <div
          data-testid="quake-overview-map"
          tabIndex={0}
          role="application"
          aria-label="Overview from above, north up. Go to a place."
          aria-describedby={helpId}
          onClick={onClick}
          onKeyDown={onKeyDown}
          onBlur={() => {
            setPointer(null)
            setSaid('')
          }}
          style={{ position: 'relative', width: '100%', aspectRatio: '1', cursor: 'crosshair', overflow: 'hidden' }}
        >
          <canvas ref={canvasRef} width={OVERVIEW.size} height={OVERVIEW.size} aria-hidden="true" style={{ display: 'block', width: '100%', height: '100%' }} />
          {/* Points east before it is turned. Only the fly camera has a place on the plan. */}
          <span ref={arrowRef} data-testid="quake-overview-arrow" aria-hidden="true" hidden={mode === 'orbit'} style={marker}>
            <svg viewBox="0 0 22 22" width="22" height="22">
              <path d="M21 11 L3 3 L8 11 L3 19 Z" fill="#fff" stroke="#000" strokeWidth="1.5" />
            </svg>
          </span>
          {pointer && (
            <span aria-hidden="true" data-testid="quake-overview-pointer" style={{ ...marker, left: `${(pointer.x / frame.size) * 100}%`, top: `${(pointer.y / frame.size) * 100}%`, width: 14, height: 14, border: '2px solid #fff', boxShadow: '0 0 0 1px #000', borderRadius: '50%' }} />
          )}
        </div>
        {/* Over the plan, so that nothing moves as it comes and goes; not part of any live region. */}
        {busy && (
          <p data-testid="quake-overview-busy" style={busyNote}>
            Drawing the overview…
          </p>
        )}
      </div>
      <label htmlFor={sliderId} style={{ display: 'block', marginTop: 4 }}>
        Floor: {floorWords}
      </label>
      <input
        id={sliderId}
        type="range"
        aria-label="Floor"
        data-testid="quake-overview-floor"
        title="Everything above this height is left out, so that one floor can be seen at a time"
        min={0}
        max={FLOOR_STEPS}
        step={1}
        value={Math.floor(step)}
        aria-valuetext={floorWords}
        style={fullWidthSlider}
        onChange={(e) => {
          setStep(Number(e.target.value))
          setSaid('')
        }}
      />
      <p id={helpId} style={{ margin: '4px 0', fontSize: '0.85rem' }}>
        North is up. Click a place to fly there. By keyboard: focus the plan, move the pointer with the arrow keys (Shift for larger steps) and press Enter. Sky is not drawn here, and switched-off layers and hidden tool brushes are left out. White lines are where the cut goes through walls.
      </p>
      <p role="status" data-testid="quake-overview-status" style={{ margin: '4px 0', fontSize: '0.85rem' }}>
        {overviewStatus(drawn?.status, said, drawn?.whole ?? false)}
      </p>
    </div>
  )
}

/** Drawn only once the panel has been opened, and kept from then on. */
export function OverviewPanel(props: Props) {
  const [opened, setOpened] = useState(false)
  const box = props.scene.framingBounds ?? props.scene.bounds
  const frame = useMemo(() => (box ? overviewFrame(box) : null), [box])
  if (!frame) return null
  return (
    <details data-testid="quake-overview-panel" style={{ marginBottom: 8 }} onToggle={(e) => e.currentTarget.open && setOpened(true)}>
      <summary style={{ fontWeight: 700, cursor: 'pointer' }}>Overview from above</summary>
      {opened && <Overview {...props} frame={frame} />}
    </details>
  )
}
