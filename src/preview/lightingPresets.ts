/**
 * Lighting presets for the 3D viewer (B3a + offline CC0 HDRI maps): each preset pairs a bundled
 * 1K CC0 Radiance `.hdr` environment (`public/env/*.hdr`, offline, no network fetches) with a
 * procedural studio Lightformer / RoomEnvironment fallback and a shadow-casting directional key.
 */
import type { LightingPresetId } from './viewport'

export interface Lightform {
  /** Where the emitter sits, in environment units (the environment is scale-free: only directions matter). */
  position: [number, number, number]
  size: [number, number]
  color: string
  intensity: number
}

export interface DirectLight {
  /** Direction from the model, as a multiple of the model radius. */
  position: [number, number, number]
  color: string
  intensity: number
}

export interface LightingPreset {
  id: LightingPresetId
  /** three.js RoomEnvironment as the base environment (the neutral look). */
  room?: boolean
  forms: Lightform[]
  /** Flat fill so shadowed sides never go fully black. */
  ambient: number
  /** The one light that casts the soft shadow. */
  key: DirectLight
  groundColor: string
  groundRoughness: number
  /** Calibration multiplier on the user's exposure, so every preset lands in the same brightness range (measured by the viewport e2e). */
  exposure: number
  /** Scales only the environment light (the key stays), for presets whose environment is much brighter than their key. */
  environmentIntensity: number
  /** App-relative path to the bundled CC0 1K Radiance `.hdr` file under `public/env/`. */
  hdriPath: string
  /** Calibrated environment intensity when using `hdriPath`. */
  hdriIntensity: number
  /** Base yaw offset in degrees aligning the HDRI's dominant light with the directional key. */
  hdriRotationDeg: number
  /** Short credit label for display in tooltips. */
  hdriLabel: string
}

/**
 * Rigs are placed for the viewer's home camera, which looks from +x, +y, +z toward the model
 * (direction (1, 0.7, 1)). Keys sit on that side so the camera-facing surfaces are lit.
 */
export const LIGHTING_PRESET_DATA: Record<LightingPresetId, LightingPreset> = {
  neutral: {
    id: 'neutral',
    room: true,
    forms: [],
    ambient: 0.15,
    key: { position: [4, 3.5, 4], color: '#ffffff', intensity: 0.8 },
    groundColor: '#3a3d44',
    groundRoughness: 0.9,
    exposure: 1,
    environmentIntensity: 0.32,
    hdriPath: '/env/neutral.hdr',
    hdriIntensity: 0.72,
    hdriRotationDeg: 0,
    hdriLabel: 'Studio Small 08 (CC0)',
  },
  'studio-softbox': {
    id: 'studio-softbox',
    forms: [
      { position: [0, 4, 0], size: [6, 6], color: '#ffffff', intensity: 0.9 },
      { position: [-4, 1.5, 2], size: [3, 4], color: '#fff1e0', intensity: 1 },
      { position: [4, 1.5, 2], size: [3, 4], color: '#e0ecff', intensity: 0.6 },
      { position: [0, 0.8, 5], size: [6, 2], color: '#ffffff', intensity: 0.5 },
    ],
    ambient: 0.1,
    key: { position: [1.5, 3.5, 4], color: '#ffffff', intensity: 0.8 },
    groundColor: '#cfd2d8',
    groundRoughness: 0.8,
    exposure: 1.3,
    environmentIntensity: 1,
    hdriPath: '/env/studio-softbox.hdr',
    hdriIntensity: 0.85,
    hdriRotationDeg: 25,
    hdriLabel: 'Studio Small 09 (CC0)',
  },
  outdoor: {
    id: 'outdoor',
    forms: [
      { position: [0, 6, 0], size: [16, 16], color: '#cfe0ff', intensity: 0.9 },
      { position: [0, 0.4, -7], size: [20, 2.5], color: '#ffe9c9', intensity: 0.8 },
      { position: [4, 6, 3], size: [2, 2], color: '#fff2cc', intensity: 6 },
    ],
    ambient: 0.2,
    key: { position: [4, 6, 3], color: '#fff4e0', intensity: 1.8 },
    groundColor: '#6b7a5a',
    groundRoughness: 1,
    exposure: 1,
    environmentIntensity: 1,
    hdriPath: '/env/outdoor.hdr',
    hdriIntensity: 0.88,
    hdriRotationDeg: 35,
    hdriLabel: 'Kloofendal Pure Sky (CC0)',
  },
  rim: {
    id: 'rim',
    forms: [
      { position: [-4, 2, -5], size: [2.5, 6], color: '#bcd4ff', intensity: 6 },
      { position: [4, 2, -5], size: [2.5, 6], color: '#ffd9bc', intensity: 6 },
      { position: [0, 4, 0], size: [4, 4], color: '#ffffff', intensity: 0.4 },
      { position: [0, 1, 5], size: [8, 4], color: '#ffffff', intensity: 0.8 },
    ],
    ambient: 0.04,
    key: { position: [0, 5, -5], color: '#dbe6ff', intensity: 1.5 },
    groundColor: '#1a1a1d',
    groundRoughness: 0.7,
    exposure: 1.4,
    environmentIntensity: 1,
    hdriPath: '/env/rim.hdr',
    hdriIntensity: 0.82,
    hdriRotationDeg: 180,
    hdriLabel: 'Studio Small 06 (CC0)',
  },
  'dark-turntable': {
    id: 'dark-turntable',
    forms: [
      { position: [0, 6, 0], size: [2.5, 2.5], color: '#ffffff', intensity: 10 },
      { position: [-5, 0.8, 0], size: [0.8, 4], color: '#ffffff', intensity: 2 },
      { position: [5, 0.8, 0], size: [0.8, 4], color: '#ffffff', intensity: 2 },
      { position: [0, 1, 6], size: [10, 4], color: '#ffffff', intensity: 0.4 },
    ],
    ambient: 0.03,
    key: { position: [3, 4, 3], color: '#ffffff', intensity: 1.4 },
    groundColor: '#0c0c0e',
    groundRoughness: 0.35,
    exposure: 0.6,
    environmentIntensity: 1,
    hdriPath: '/env/dark-turntable.hdr',
    hdriIntensity: 0.78,
    hdriRotationDeg: 0,
    hdriLabel: 'Studio Small 05 (CC0)',
  },
}
