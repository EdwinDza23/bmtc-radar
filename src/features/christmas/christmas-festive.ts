import * as THREE from 'three'
import { createThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import { createChristmasCityDecor, type ChristmasCityDecorSystem } from './christmas-city-decor.ts'
import {
  applyFestiveLighting,
  createFestiveFrameUniforms,
  resolveProjectionEye,
} from './christmas-festive-materials.ts'
import {
  createChristmasSleigh,
  type ChristmasSleighSystem,
  type FestiveFocus,
  type FestiveFrameOrigin,
  type FestiveLeg,
} from './christmas-sleigh3d.ts'
import {
  createChristmasTrainDecor,
  type ChristmasTrainDecorSystem,
  type FestiveConsist,
} from './christmas-train-decor.ts'

export type ChristmasFestiveOptions = {
  lighting: RideLightingMode
  /** Low-performance profile: fewer lights, shorter ranges, smaller trail. */
  compact: boolean
  legs: readonly FestiveLeg[]
  /** Group holding the city cells of the urban environment. */
  cityGroup?: THREE.Group
}

export type ChristmasFestiveUpdateParams = {
  timeSec: number
  dtSec: number
  lighting: RideLightingMode
  reducedMotion: boolean
  frameOrigin: FestiveFrameOrigin
  frameMetres: number
  focus?: FestiveFocus
  surfaceVisible: boolean
  trainsVisible: boolean
  consists: readonly FestiveConsist[]
  /** Final view-projection matrix for this frame, in frame-local metres. */
  projection: THREE.Matrix4
  /** Drawing buffer size in pixels. */
  viewportWidth: number
  viewportHeight: number
}

export type ChristmasFestiveSystem = {
  group: THREE.Group
  update: (params: ChristmasFestiveUpdateParams) => void
  dispose: () => void
  readonly isDisposed: boolean
  readonly sleigh: ChristmasSleighSystem
  readonly trains: ChristmasTrainDecorSystem
  readonly city: ChristmasCityDecorSystem
}

/**
 * Phase 3 festive environment: Santa's sleigh, train decorations, and city lights. Everything
 * renders in the host Metro 3D scene, with no extra renderer, animation loop, or light source.
 */
export function createChristmasFestiveSystem(
  options: ChristmasFestiveOptions,
): ChristmasFestiveSystem {
  const { compact, legs, cityGroup } = options
  const tracker = createThreeResourceTracker()
  const frame = createFestiveFrameUniforms(options.lighting)
  const sleigh = createChristmasSleigh({ tracker, frame, legs, compact })
  const trains = createChristmasTrainDecor({ tracker, frame, compact })
  const city = createChristmasCityDecor({ tracker, frame, legs, cityGroup, compact })
  const group = new THREE.Group()
  group.name = 'christmas-festive-group'
  group.add(sleigh.group, trains.group)

  let lastLighting = options.lighting
  let disposed = false

  return {
    group,
    sleigh,
    trains,
    city,
    get isDisposed() {
      return disposed
    },
    update(params) {
      if (disposed) return
      if (params.lighting !== lastLighting) {
        lastLighting = params.lighting
        applyFestiveLighting(frame, params.lighting)
      }
      frame.uTwinkle.value = params.reducedMotion ? 0 : 1
      // Shader floats lose precision on large clocks; the wrap hides behind the twinkle
      frame.uTime.value = params.reducedMotion ? 0 : params.timeSec % 3600
      frame.uViewport.value.set(params.viewportWidth, params.viewportHeight)
      resolveProjectionEye(params.projection, frame.uEye.value)

      sleigh.update(params)
      trains.update(params.consists, params.trainsVisible)
      city.update(params.surfaceVisible)
    },
    dispose() {
      if (disposed) return
      disposed = true
      sleigh.dispose()
      trains.dispose()
      city.dispose()
      group.removeFromParent()
      group.clear()
      tracker.disposeAll()
    },
  }
}
