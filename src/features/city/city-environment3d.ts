import * as THREE from 'three'
import type { Map as MapInstance, MercatorCoordinate } from 'maplibre-gl'
import type { SightlineClip, ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import {
  createGroundLight,
  createRideAtmosphere,
  RIDE_LIGHTS,
  type RideAtmosphere,
} from './city-atmosphere3d.ts'
import { createCityBlocks } from './city-blocks3d.ts'
import { createMapFallback } from './city-fallback.ts'
import { createVehicleFleet, type VehicleFleet } from './city-fleet3d.ts'
import { createCityRoadSurface, createGroundNoise } from './city-roads3d.ts'
import { CITY_ANCHOR, fromCityPoint, toCityPoint } from './city-roads.ts'
import { sharedCityStreets } from './city-streets.ts'
import { createTrafficSimulation, type LiveVehicle } from './city-traffic.ts'

/** A real vehicle that simulated traffic keeps clear of. */
export type CityLiveVehicle = {
  lat: number
  lon: number
  bearing: number
  speedMps: number
  length: number
  width: number
}

export type CityFrame = {
  renderer: THREE.WebGLRenderer
  /** The scene's origin, and Mercator units per metre there. */
  frameOrigin: MercatorCoordinate
  frameMetres: number
  lighting: RideLightingMode
  dtSec: number
  /** Real time since the last frame, however long, to notice a device that cannot keep up. */
  frameSec: number
  /** The camera in scene coordinates; the last frame's is close enough. */
  eye: THREE.Vector3
  /** Height of the ridden vehicle. */
  baseZ: number
  /** 1 for the whole city, 0 when the ride is underground and the city has sunk away. */
  rise: number
  snowy: boolean
  /** Freezes traffic for people who asked for less motion. */
  still: boolean
  live: readonly CityLiveVehicle[]
  /** Adds vehicles and shadows of the ride's own to the shared fleet. */
  draw?: (fleet: VehicleFleet) => void
}

export type CityEnvironment = {
  /** Everything above ground, in scene coordinates. */
  group: THREE.Group
  /** Blocks of buildings and trees, for decorations. */
  blocks: THREE.Group
  lights: { hemi: THREE.HemisphereLight; sun: THREE.DirectionalLight; fill: THREE.DirectionalLight }
  atmosphere: RideAtmosphere
  /** True once shadow maps are off, so that a scene can draw simple shadows itself. */
  hasShadows: () => boolean
  update: (frame: CityFrame) => void
  dispose: () => void
}

const TRAFFIC_LIMITS = {
  full: { capacity: 170, radius: 340 },
  small: { capacity: 80, radius: 230 },
}
/** A ride slower than this gets a slightly softer picture. */
const SMOOTH_FRAME_SEC = 1 / 45
/** A ride slower than this loses its shadows, then part of the city. */
const SLOW_FRAME_SEC = 1 / 25

/** Fewer pixels for the 3D view: what a sharp screen hides best, and an ordinary one still well. */
export function softerPixelRatio(ratio: number): number {
  return ratio > 1.1 ? Math.max(1, ratio * 0.67) : Math.min(ratio, 0.8)
}

/** Share of daytime traffic. */
const BUSY: Record<RideLightingMode, number> = { day: 1, sunset: 1.1, night: 0.6 }

/**
 * The one Bengaluru that the BMTC and the Metro ride share: sky and light, mapped buildings and
 * trees, streets, and simulated traffic. A ride only adds its own vehicles, tracks and stops.
 */
export function createCityEnvironment(params: {
  scene: THREE.Scene
  parent: THREE.Object3D
  tracker: ThreeResourceTracker
  compact: boolean
  /** XYZ template of the satellite imagery; without it roofs stay plain. */
  imagery?: string
  sightline: SightlineClip
  /** Its own buildings and streets fill in where the city data has none. */
  map?: MapInstance
  onChange?: () => void
}): CityEnvironment {
  const { scene, parent, tracker, compact, imagery, sightline, map, onChange } = params
  const { tiles, network, keepAround } = sharedCityStreets()
  const fallback = map ? createMapFallback(map) : undefined
  tiles.setFallback(fallback?.tile)
  const unsubscribe = onChange ? tiles.subscribe(onChange) : undefined

  const hemi = new THREE.HemisphereLight()
  const sun = new THREE.DirectionalLight()
  const fill = new THREE.DirectionalLight()
  fill.position.set(42, 46, 30)
  scene.add(hemi, sun, fill)
  const noise = tracker.trackTex(createGroundNoise())
  const atmosphere = createRideAtmosphere({ scene, sun, compact, noise })
  const groundLight = createGroundLight()

  const group = new THREE.Group()
  parent.add(group)
  const blocks = createCityBlocks({
    tiles,
    tracker,
    compact,
    imagery,
    sightline,
    light: groundLight,
    onChange,
  })
  const surface = createCityRoadSurface({
    network,
    tracker,
    light: groundLight,
    noise,
    prepareMaterial: sightline.apply,
  })
  const limits = compact ? TRAFFIC_LIMITS.small : TRAFFIC_LIMITS.full
  const fleet = createVehicleFleet({ tracker, capacity: limits.capacity + 40, compact })
  const traffic = createTrafficSimulation({ network, ...limits })
  group.add(blocks.group, surface.group, fleet.group)

  let lighting: RideLightingMode | undefined
  let quality: 'full' | 'no-shadows' | 'small-city' = compact ? 'small-city' : 'full'
  let softened = false
  let disposed = false
  let rideSec = 0
  let slowSec = 0

  /** Steps down after several slow seconds; the first ones are spent loading the city. */
  const watchSpeed = (sinceLast: number, renderer: THREE.WebGLRenderer) => {
    const canSoften = map && !softened
    if (quality === 'small-city' && !canSoften) return
    // A long gap is more likely a hidden tab than a slow device, so it counts for little
    const frameSec = Math.min(sinceLast, 1)
    rideSec += frameSec
    const limit = canSoften ? SMOOTH_FRAME_SEC : SLOW_FRAME_SEC
    slowSec = Math.max(0, slowSec + (frameSec > limit ? frameSec : -frameSec))
    if (rideSec <= 12 || slowSec <= 5) return
    slowSec = 0
    if (canSoften) {
      softened = true
      // Once this frame is finished; drawing again at once keeps the resized canvas from flashing
      queueMicrotask(() => {
        if (disposed) return
        map.setPixelRatio(softerPixelRatio(map.getPixelRatio()))
        map.redraw()
      })
    } else if (quality === 'full') {
      quality = 'no-shadows'
      atmosphere.dropShadows(renderer)
    } else {
      quality = 'small-city'
      blocks.reduce()
      traffic.setLimits(TRAFFIC_LIMITS.small)
    }
  }

  const applyLighting = (mode: RideLightingMode, renderer: THREE.WebGLRenderer) => {
    if (mode === lighting) return
    lighting = mode
    const light = RIDE_LIGHTS[mode]
    hemi.color.setHex(light.hemiSky)
    hemi.groundColor.setHex(light.hemiGround)
    hemi.intensity = light.hemiIntensity
    sun.color.setHex(light.sunColor)
    sun.intensity = light.sunIntensity
    sun.position.set(...light.sunPos)
    fill.color.setHex(light.hemiSky)
    fill.intensity = light.fillIntensity
    groundLight.setMode(mode)
    fleet.setLighting(mode)
    renderer.resetState()
    atmosphere.setMode(mode, renderer)
  }

  return {
    group,
    blocks: blocks.group,
    lights: { hemi, sun, fill },
    atmosphere,
    hasShadows: () => quality === 'full',
    update(frame) {
      const { renderer, frameOrigin, frameMetres, dtSec, eye, baseZ, rise } = frame
      applyLighting(frame.lighting, renderer)
      watchSpeed(frame.frameSec, renderer)
      const visible = rise > 0.02
      group.visible = visible
      group.scale.z = Math.max(0.02, rise)
      atmosphere.setGroundVisible(visible)
      atmosphere.follow(frameOrigin, frameMetres, baseZ)
      if (!visible) return

      const scale = CITY_ANCHOR.metres / frameMetres
      const left = (CITY_ANCHOR.x - frameOrigin.x) / frameMetres
      const bottom = (frameOrigin.y - CITY_ANCHOR.y) / frameMetres
      const focus = { x: -left / scale, y: -bottom / scale }
      keepAround(fromCityPoint(focus.x, focus.y))
      blocks.update(frameOrigin, frameMetres, frame.lighting)
      surface.update({ frameOrigin, frameMetres, lighting: frame.lighting, snowy: frame.snowy })

      const live = frame.live.map(({ lat, lon, bearing, speedMps, length, width }): LiveVehicle => {
        const angle = (bearing * Math.PI) / 180
        return {
          ...toCityPoint(lat, lon),
          dx: Math.sin(angle),
          dy: Math.cos(angle),
          speed: speedMps,
          length,
          width,
        }
      })
      traffic.step({ focus, dt: frame.still ? 0 : dtSec, live, busy: BUSY[frame.lighting] })
      fleet.begin(eye)
      for (const vehicle of traffic.vehicles) {
        fleet.add({
          kind: vehicle.kind,
          paint: vehicle.paint,
          x: left + vehicle.x * scale,
          y: bottom + vehicle.y * scale,
          z: 0.02,
          dx: vehicle.dx,
          dy: vehicle.dy,
          rolled: vehicle.rolled,
          steer: vehicle.steer,
          braking: vehicle.braking,
        })
      }
      frame.draw?.(fleet)
      fleet.end()
    },
    dispose() {
      disposed = true
      // Without a ratio of its own, the map follows the screen's again; its types leave that out
      if (softened) map?.setPixelRatio(undefined as unknown as number)
      unsubscribe?.()
      if (fallback) {
        fallback.dispose()
        tiles.setFallback(undefined)
      }
      blocks.dispose()
      surface.dispose()
      fleet.dispose()
      atmosphere.dispose()
      group.removeFromParent()
    },
  }
}
