import type { MercatorCoordinate } from 'maplibre-gl'
import * as THREE from 'three'
import type { RideLightingMode } from '../../core/tracking.ts'
import { createChristmasFestiveSystem, type ChristmasFestiveSystem } from './christmas-festive.ts'
import type { FestiveFocus, FestiveLeg } from './christmas-sleigh3d.ts'
import { createChristmasSnowSystem, type ChristmasSnow3DSystem } from './christmas-snow3d.ts'
import {
  createChristmasTrackSnowSystem,
  type ChristmasTrackSnowSystem,
  type TrackSnowTrainCarInput,
} from './christmas-track-snow.ts'
import type { FestiveConsist } from './christmas-train-decor.ts'

export type ChristmasRideLeg = FestiveLeg & { lineId: string; anchor: MercatorCoordinate }

export type ChristmasRideSceneOptions = {
  renderer: Pick<THREE.WebGLRenderer, 'compileAsync' | 'getContext' | 'properties'>
  /** Host scene, whose lights decide which shader variants are needed. */
  scene: THREE.Scene
  camera: THREE.Camera
  /** Group in frame-local metres that the effects are added to. */
  worldGroup: THREE.Group
  legs: readonly ChristmasRideLeg[]
  cityGroup: THREE.Group
  lighting: RideLightingMode
  reducedMotion: boolean
  compact: boolean
  /** Snow between the rails; off for rides on a road. */
  trackSnow?: boolean
}

export type ChristmasRideFrame = {
  timeSec: number
  dtSec: number
  lighting: RideLightingMode
  reducedMotion: boolean
  frameOrigin: MercatorCoordinate
  frameMetres: number
  /** Smoothed rail height of the focused train. */
  baseZMeters: number
  focus?: FestiveFocus
  surfaceVisible: boolean
  trainsVisible: boolean
  cars: readonly TrackSnowTrainCarInput[]
  consists: readonly FestiveConsist[]
  projectLonLat: (lon: number, lat: number) => { x: number; y: number }
  /** Final view-projection matrix for this frame, in frame-local metres. */
  projection: THREE.Matrix4
  /** Drawing buffer size in pixels. */
  viewportWidth: number
  viewportHeight: number
}

export type ChristmasRideScene = {
  update: (frame: ChristmasRideFrame) => void
  dispose: () => void
  /** True once everything is built and its shaders are compiled. */
  readonly isReady: boolean
}

/**
 * Every 3D Christmas effect of a Metro or bus ride. It is built one piece per frame and stays hidden until
 * its shaders have compiled in the background, so switching the mode on does not stall the ride.
 */
export function createChristmasRideScene(options: ChristmasRideSceneOptions): ChristmasRideScene {
  const { renderer, scene, camera, worldGroup, legs, cityGroup, compact } = options
  let snow: ChristmasSnow3DSystem | undefined
  let trackSnow: ChristmasTrackSnowSystem | undefined
  let festive: ChristmasFestiveSystem | undefined
  let anchor: { x: number; y: number; metres: number } | undefined
  const compiled = new Set<THREE.Material>()
  let ready = false
  let disposed = false

  const buildSteps: ((frame: ChristmasRideFrame) => void)[] = [
    ({ lighting, reducedMotion }) => {
      snow = createChristmasSnowSystem({ lighting, reducedMotion })
      snow.setVisible(false)
      worldGroup.add(snow.group)
      trackSnow = createChristmasTrackSnowSystem({ lighting, reducedMotion, compact })
      worldGroup.add(trackSnow.scatterGroup)
    },
    ...legs.flatMap((leg, i) => {
      const { frameSampler: sampler, elevSampler } = leg
      if (!sampler || !elevSampler || options.trackSnow === false) return []
      return () => {
        trackSnow!.registerLeg({ ...leg, id: `${leg.lineId}-${i}`, sampler, elevSampler })
        trackSnow!.setVisible(false)
      }
    }),
    ({ lighting }) => {
      festive = createChristmasFestiveSystem({ lighting, compact, legs, cityGroup })
      festive.group.visible = false
      worldGroup.add(festive.group)
    },
    () => {
      const roots = [
        snow!.group,
        trackSnow!.scatterGroup,
        ...trackSnow!.meshes,
        festive!.group,
        festive!.city.programSample,
      ]
      for (const root of roots) {
        root.traverse((object) => {
          if (object instanceof THREE.Mesh || object instanceof THREE.Points) {
            for (const material of [object.material].flat()) compiled.add(material)
          }
        })
      }
      void Promise.all(roots.map((root) => renderer.compileAsync(root, camera, scene))).then(() => {
        if (disposed) return
        ready = true
        trackSnow!.setVisible(true)
        festive!.group.visible = true
      })
    },
  ]

  return {
    get isReady() {
      return ready
    },
    update(frame) {
      if (disposed) return
      const buildStep = buildSteps.shift()
      if (buildStep) buildStep(frame)
      if (!ready) return

      const { frameOrigin, frameMetres, timeSec, lighting, reducedMotion, viewportHeight } = frame
      anchor ??= { x: frameOrigin.x, y: frameOrigin.y, metres: frameMetres }
      snow!.setVisible(frame.surfaceVisible)
      snow!.update({
        timeSec,
        lighting,
        reducedMotion,
        viewportHeight,
        baseZMeters: frame.baseZMeters,
        originXMeters: (frameOrigin.x - anchor.x) / anchor.metres,
        originYMeters: (anchor.y - frameOrigin.y) / anchor.metres,
      })
      trackSnow!.update({
        ...frame,
        snowfallActive: snow!.isSnowing,
        snowfallIntensity: snow!.snowfallIntensity,
      })
      festive!.update(frame)
    },
    dispose() {
      if (disposed) return
      disposed = true
      ready = false
      buildSteps.length = 0
      // Three.js frees a program's shader objects on its first draw, which may never have happened
      const gl = renderer.getContext()
      for (const material of compiled) {
        const { programs } = renderer.properties.get(material) as {
          programs?: Map<string, { vertexShader: WebGLShader; fragmentShader: WebGLShader }>
        }
        for (const program of programs?.values() ?? []) {
          gl.deleteShader(program.vertexShader)
          gl.deleteShader(program.fragmentShader)
        }
      }
      compiled.clear()
      festive?.dispose()
      snow?.group.removeFromParent()
      snow?.dispose()
      trackSnow?.scatterGroup.removeFromParent()
      trackSnow?.dispose()
    },
  }
}
