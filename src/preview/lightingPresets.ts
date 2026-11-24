/**
 * Procedural lighting presets for the 3D viewer (B3a): our own studio look-dev style rigs. Pure data;
 * `src/components/preview/Lighting.tsx` turns them into drei Lightformers and lights. No HDR files,
 * nothing from the network, and no assets or layouts taken from any product.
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
  },
}
