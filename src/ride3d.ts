import * as THREE from 'three'
import { MercatorCoordinate, type CustomLayerInterface, type Map as MapInstance } from 'maplibre-gl'
import {
  createMapLibreThreeRenderer,
  createSightlineClip,
  createThreeResourceTracker,
} from './core/ride3d-utils.ts'
import type { RideCamera, RideLightingMode } from './core/tracking.ts'
import { createBusFactory, type BusModel } from './features/bmtc/bus-model3d.ts'
import {
  createBusRoadScene,
  type BusRoad,
  type BusRoadScene,
} from './features/bmtc/bus-road-scene.ts'
import type { ChristmasRideScene } from './features/christmas/christmas-ride-scene.ts'
import type { ServiceType } from './vehicleMarkers.ts'

export type RideBusPoint = {
  lat: number
  lon: number
  bearing?: number
  speedMps?: number
  service?: ServiceType
  routeNumber?: string
  destination?: string
}

export type RideBusState = RideBusPoint & {
  camera?: RideCamera
  lighting?: RideLightingMode
  /** The road being driven on; 'loading' holds the street back until its shape has arrived. */
  road?: BusRoad | 'loading'
  /** Other live buses close by. */
  others?: readonly (RideBusPoint & { id: string })[]
  christmasMode?: boolean
}

const MAX_OTHER_BUSES = 10
const LIGHTS: Record<
  RideLightingMode,
  {
    sky: number
    ground: number
    ambient: number
    sun: number
    sunlight: number
    from: [number, number, number]
  }
> = {
  day: {
    sky: 0xf1f7ff,
    ground: 0x576659,
    ambient: 2.25,
    sun: 0xfffaf2,
    sunlight: 2.4,
    from: [-35, -40, 68],
  },
  sunset: {
    sky: 0xffe2c6,
    ground: 0x4c4054,
    ambient: 1.95,
    sun: 0xffc691,
    sunlight: 2.25,
    from: [-65, -18, 26],
  },
  night: {
    sky: 0x6e8cb8,
    ground: 0x1a2430,
    ambient: 1.38,
    sun: 0xa4c3ff,
    sunlight: 1.2,
    from: [-25, -35, 55],
  },
}

type BusInScene = { model: BusModel; service?: ServiceType; board?: string; seen: boolean }

/** The 3D street of a BMTC ride: the ridden bus, its road, traffic, buildings and other buses. */
export function createRideBusLayer(
  getState: () => RideBusState | undefined,
  onInitError?: (error: unknown) => void,
): CustomLayerInterface {
  const scene = new THREE.Scene()
  const world = new THREE.Group()
  scene.add(world)
  const tracker = createThreeResourceTracker()
  const factory = createBusFactory(tracker, 'day')
  const sightline = createSightlineClip()

  const ambient = new THREE.HemisphereLight()
  const sun = new THREE.DirectionalLight()
  scene.add(ambient, sun)
  let lighting: RideLightingMode | undefined
  const applyLighting = (next: RideLightingMode) => {
    if (next === lighting) return
    lighting = next
    const light = LIGHTS[next]
    ambient.color.setHex(light.sky)
    ambient.groundColor.setHex(light.ground)
    ambient.intensity = light.ambient
    sun.color.setHex(light.sun)
    sun.intensity = light.sunlight
    sun.position.set(...light.from)
    factory.setLighting(next)
  }
  applyLighting('day')

  const compact =
    typeof window !== 'undefined' &&
    (window.innerWidth <= 720 || (navigator.hardwareConcurrency ?? 4) <= 2)
  const motionQuery =
    typeof window !== 'undefined'
      ? window.matchMedia?.('(prefers-reduced-motion: reduce)')
      : undefined

  const camera = new THREE.Camera()
  const translate = new THREE.Matrix4()
  const scale = new THREE.Matrix4()
  const eye = new THREE.Vector3()
  const buses = new Map<string, BusInScene>()
  let map: MapInstance | undefined
  let renderer: THREE.WebGLRenderer | undefined
  let street: { road?: BusRoad; scene: BusRoadScene } | undefined
  let christmas: ChristmasRideScene | undefined
  let christmasModule: typeof import('./features/christmas/christmas-ride-scene.ts') | undefined
  let christmasRequested = false
  let lastRenderMs = 0

  const loadChristmas = () => {
    if (christmasRequested) return
    christmasRequested = true
    import('./features/christmas/christmas-ride-scene.ts').then(
      (module) => (christmasModule = module),
      (error: unknown) => console.warn('Christmas Mode could not be loaded in 3D:', error),
    )
  }

  const placeBus = (
    id: string,
    bus: RideBusPoint,
    position: { x: number; y: number; scale: number },
    frame: { dtSec: number; reducedMotion: boolean; festive: boolean },
  ) => {
    let entry = buses.get(id)
    if (!entry) {
      entry = { model: factory.spawn(), seen: true }
      buses.set(id, entry)
      world.add(entry.model.root)
    }
    entry.seen = true
    const { model } = entry
    const service = bus.service ?? 'ordinary'
    if (entry.service !== service) model.setService((entry.service = service))
    const board = `${bus.routeNumber ?? ''}|${bus.destination ?? ''}`
    if (entry.board !== board) {
      entry.board = board
      model.setBoard(bus.routeNumber ?? 'BMTC', bus.destination ?? 'Bengaluru')
    }
    model.root.position.set(position.x, position.y, 0)
    model.root.scale.setScalar(position.scale)
    model.root.rotation.z = -((bus.bearing ?? 0) * Math.PI) / 180
    model.setFestive(frame.festive)
    model.animate({
      speedMps: bus.speedMps ?? 0,
      bearing: bus.bearing ?? 0,
      dtSec: frame.dtSec,
      reducedMotion: frame.reducedMotion,
    })
  }

  return {
    id: 'bmtc-ride-bus',
    type: 'custom',
    renderingMode: '3d',
    onAdd(mapInstance, gl) {
      map = mapInstance
      try {
        renderer = createMapLibreThreeRenderer(mapInstance, gl)
      } catch (error) {
        console.warn('The 3D bus model could not be initialized:', error)
        onInitError?.(error)
      }
    },
    render(_gl, args) {
      const state = getState()
      if (!state || !renderer || !map || state.camera === 'map') return

      const nowMs = performance.now()
      const dtSec = lastRenderMs
        ? Math.min(0.1, Math.max(0.001, (nowMs - lastRenderMs) / 1000))
        : 1 / 60
      lastRenderMs = nowMs
      const reducedMotion = motionQuery?.matches === true
      const mode = state.lighting ?? 'day'
      applyLighting(mode)

      // The bus is the origin of the scene, which keeps coordinates small and exact
      const origin = MercatorCoordinate.fromLngLat([state.lon, state.lat])
      const metres = origin.meterInMercatorCoordinateUnits()
      const festive = state.christmasMode === true

      if (state.road !== 'loading' && (!street || (state.road && street.road !== state.road))) {
        christmas?.dispose()
        christmas = undefined
        street?.scene.dispose()
        street = {
          road: state.road,
          scene: createBusRoadScene({ map, road: state.road, lighting: mode, compact, sightline }),
        }
        world.add(street.scene.group)
      }
      street?.scene.update({
        origin,
        metres,
        lon: state.lon,
        lat: state.lat,
        lighting: mode,
        snowy: festive,
        timeSec: reducedMotion ? 0 : nowMs / 1000,
      })

      for (const entry of buses.values()) entry.seen = false
      const frame = { dtSec, reducedMotion, festive }
      placeBus('ridden', state, { x: 0, y: 0, scale: 1 }, frame)
      for (const other of (state.others ?? []).slice(0, MAX_OTHER_BUSES)) {
        const at = MercatorCoordinate.fromLngLat([other.lon, other.lat])
        const position = {
          x: (at.x - origin.x) / metres,
          y: (origin.y - at.y) / metres,
          scale: at.meterInMercatorCoordinateUnits() / metres,
        }
        placeBus(other.id, other, position, frame)
      }
      for (const [id, entry] of buses) {
        if (entry.seen) continue
        entry.model.dispose()
        buses.delete(id)
      }

      translate.makeTranslation(origin.x, origin.y, origin.z)
      scale.makeScale(metres, -metres, metres)
      camera.projectionMatrix
        .fromArray(args.defaultProjectionData.mainMatrix)
        .multiply(translate)
        .multiply(scale)
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()

      // The middle of the near plane is close enough to the eye
      eye.set(0, 0, -1).applyMatrix4(camera.projectionMatrixInverse)
      const outside = state.camera !== 'front' && state.camera !== 'window'
      sightline.aim(eye, outside)

      if (!festive || !street) {
        christmas?.dispose()
        christmas = undefined
      } else if (!christmasModule) {
        loadChristmas()
      } else {
        const { leg, cityGroup } = street.scene
        christmas ??= christmasModule.createChristmasRideScene({
          renderer,
          scene,
          camera,
          worldGroup: world,
          legs: leg ? [leg] : [],
          cityGroup,
          lighting: mode,
          reducedMotion,
          compact,
          trackSnow: false,
        })
      }
      christmas?.update({
        timeSec: nowMs / 1000,
        dtSec,
        lighting: mode,
        reducedMotion,
        frameOrigin: origin,
        frameMetres: metres,
        baseZMeters: 0,
        focus: { x: 0, y: 0, bearing: state.bearing ?? 0 },
        surfaceVisible: true,
        trainsVisible: true,
        cars: [],
        consists: [],
        projectLonLat: (lon, lat) => {
          const point = MercatorCoordinate.fromLngLat([lon, lat])
          return { x: (point.x - origin.x) / metres, y: (origin.y - point.y) / metres }
        },
        projection: camera.projectionMatrix,
        viewportWidth: renderer.domElement.width,
        viewportHeight: renderer.domElement.height,
      })

      renderer.resetState()
      renderer.clearDepth()
      renderer.render(scene, camera)
    },
    onRemove() {
      christmas?.dispose()
      christmas = undefined
      street?.scene.dispose()
      street = undefined
      for (const { model } of buses.values()) model.dispose()
      buses.clear()
      tracker.disposeAll()
      renderer?.dispose()
      renderer = undefined
    },
  }
}
