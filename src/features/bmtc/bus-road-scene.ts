import * as THREE from 'three'
import { MercatorCoordinate, type Map as MapInstance } from 'maplibre-gl'
import {
  createMeshBatcher,
  createThreeResourceTracker,
  type SightlineClip,
} from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import type { TrackElevationSampler } from '../metro/metro-elevation.ts'
import {
  buildCurvedBandGeometry,
  buildTrackFrameSampler,
  createAvenueTreeCanopyGeometry,
  createMetroUrbanEnvironment,
  createStationSignTexture,
  createTreeTrunkGeometry,
  type LocalPoint,
  type TrackFrameSample,
  type TrackFrameSampler,
} from '../metro/metro-environment3d.ts'
import { createMetroTrafficSystem } from '../metro/metro-traffic3d.ts'
import { BUS_LANE_OFFSET_METERS, toLatLon, type RoadPath } from './bus-road-path.ts'

export type BusRoadStop = { name: string; lat: number; lon: number }
/** The road a bus drives on; a new object means a new road. */
export type BusRoad = { path: RoadPath; stops: readonly BusRoadStop[] }

const ROAD_HALF_WIDTH = 7.4
const FOOTPATH_HALF_WIDTH = 10.4
const CHUNK_METERS = 200
const SAMPLE_METERS = 5
const MAX_STOP_DISTANCE_METERS = 90

const COLORS: Record<
  RideLightingMode,
  {
    asphalt: number
    marking: number
    footpath: number
    kerb: number
    canopy: number
    trunk: number
    pole: number
    shelter: number
    lamp: number
    pool: number
  }
> = {
  day: {
    asphalt: 0x4b535c,
    marking: 0xe9ecee,
    footpath: 0xb9b6ae,
    kerb: 0xd9d6cc,
    canopy: 0x457d47,
    trunk: 0x5c4a3a,
    pole: 0x6b7681,
    shelter: 0x2368a8,
    lamp: 0.1,
    pool: 0,
  },
  sunset: {
    asphalt: 0x3d4149,
    marking: 0xd8cdbf,
    footpath: 0x948a84,
    kerb: 0xb5a99f,
    canopy: 0x375f39,
    trunk: 0x493b30,
    pole: 0x555b66,
    shelter: 0x2a5788,
    lamp: 1.3,
    pool: 0.14,
  },
  night: {
    asphalt: 0x202932,
    marking: 0x9fb0bf,
    footpath: 0x36424e,
    kerb: 0x4a5866,
    canopy: 0x1e3829,
    trunk: 0x2d2620,
    pole: 0x33404c,
    shelter: 0x234a72,
    lamp: 2.4,
    pool: 0.3,
  },
}

const FLAT_ROAD: TrackElevationSampler = {
  lineId: 'bmtc',
  totalLengthMeters: 0,
  knots: [],
  hasDoubleDecker: false,
  hasElevated: false,
  hasUnderground: false,
  sampleAt: () => ({
    metroZ: 0,
    pitchRad: 0,
    structure: 'at_grade',
    roadWidthMeters: ROAD_HALF_WIDTH * 2,
    viaductWidthMeters: 0,
    pillarSpacingMeters: 0,
  }),
}

/** Same numbers in the same place every time, so the street does not change as chunks reload. */
function hash(seed: number): number {
  const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453
  return value - Math.floor(value)
}

function createLightPoolTexture(): THREE.Texture {
  const size = 64
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.hypot(x - size / 2 + 0.5, y - size / 2 + 0.5) / (size / 2)
      const glow = Math.max(0, 1 - distance) ** 1.7
      data.set([255, 214, 150, Math.round(255 * glow)], (y * size + x) * 4)
    }
  }
  const texture = new THREE.DataTexture(data, size, size)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

export type BusRoadLeg = {
  lineId: string
  group: THREE.Group
  anchor: MercatorCoordinate
  metres: number
  frameSampler: TrackFrameSampler
  elevSampler: TrackElevationSampler
  stationCenters: number[]
}

export type BusRoadScene = {
  group: THREE.Group
  cityGroup: THREE.Group
  /** The road as the Christmas sleigh's flight path. */
  leg?: BusRoadLeg
  update: (frame: {
    origin: MercatorCoordinate
    metres: number
    lon: number
    lat: number
    lighting: RideLightingMode
    snowy: boolean
    timeSec: number
  }) => void
  dispose: () => void
}

type Chunk = { group: THREE.Group; dispose: () => void }

/** The street around a bus: its own road in detail, moving traffic, and the real buildings. */
export function createBusRoadScene(options: {
  map: MapInstance
  road?: BusRoad
  lighting: RideLightingMode
  compact: boolean
  sightline: SightlineClip
}): BusRoadScene {
  const { map, road, compact, sightline } = options
  const tracker = createThreeResourceTracker()
  const { trackGeo, trackMat, trackTex } = tracker
  const group = new THREE.Group()
  const roadCoords = (road?.path.xs ?? []).map((x, i): [number, number] => {
    const { lat, lon } = toLatLon(x, road!.path.ys[i]!)
    return [lon, lat]
  })

  const city = createMetroUrbanEnvironment({
    map,
    tracks: roadCoords.length
      ? [{ coords: roadCoords, stationCoords: [], totalLengthMeters: road!.path.length }]
      : [],
    tracker,
    isDark: options.lighting === 'night',
    compact,
    corridor: {
      clearMeters: FOOTPATH_HALF_WIDTH + 0.8,
      treeClearMeters: FOOTPATH_HALF_WIDTH + 1.6,
      // Low fronts along the street and taller blocks behind keep the outside cameras clear
      heightLimit: (distance) => Math.max(8, (distance - 6) * 1.3),
    },
    prepareMaterial: sightline.apply,
  })
  group.add(city.group)

  if (!road || road.path.xs.length < 2) {
    return {
      group,
      cityGroup: city.group,
      update: ({ origin, metres, lon, lat, lighting }) =>
        city.update(origin, metres, lon, lat, lighting),
      dispose() {
        city.dispose()
        tracker.disposeAll()
        group.removeFromParent()
      },
    }
  }

  const anchor = MercatorCoordinate.fromLngLat(roadCoords[0]!)
  const metres = anchor.meterInMercatorCoordinateUnits()
  const toLocal = (lon: number, lat: number): LocalPoint => {
    const point = MercatorCoordinate.fromLngLat([lon, lat])
    return { x: (point.x - anchor.x) / metres, y: (anchor.y - point.y) / metres }
  }
  const sampler = buildTrackFrameSampler(roadCoords.map(([lon, lat]) => toLocal(lon, lat)))
  const roadGroup = new THREE.Group()
  group.add(roadGroup)

  const traffic = createMetroTrafficSystem({
    tracker,
    initialMode: options.lighting,
    compact,
  })
  traffic.addRoadDeck({
    anchor,
    metres,
    sampler,
    zAtDist: () => 0.04,
    widthMeters: ROAD_HALF_WIDTH * 2,
    role: 'ground_arterial',
    // The left lane belongs to the buses
    laneOffsets: [
      { lat: -1.75, dir: 1 },
      { lat: 1.75, dir: -1 },
      { lat: BUS_LANE_OFFSET_METERS, dir: -1 },
    ],
    vehicleSpacingMeters: compact ? 95 : 62,
    withoutBuses: true,
  })
  traffic.finalize()
  group.add(traffic.group)

  const paint = (roughness: number) =>
    trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness }))
  // Painted flat on the ground, before anything that stands on it
  const decal = <T extends THREE.Material>(material: T): T => {
    material.depthWrite = false
    return trackMat(material)
  }
  const asphalt = decal(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.94 }))
  const marking = decal(new THREE.MeshBasicMaterial({ color: 0xffffff }))
  const footpath = paint(0.95)
  const kerb = paint(0.9)
  const canopy = paint(0.88)
  canopy.flatShading = true
  const trunk = paint(0.92)
  const pole = paint(0.6)
  const shelter = paint(0.5)
  const shelterGlass = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x9fc4d4,
      roughness: 0.15,
      metalness: 0.2,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
    }),
  )
  const lamp = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xfff3d6, emissive: 0xffd99a, roughness: 0.4 }),
  )
  const pool = decal(
    new THREE.MeshBasicMaterial({
      map: trackTex(createLightPoolTexture()),
      transparent: true,
      blending: THREE.AdditiveBlending,
    }),
  )
  for (const material of [canopy, trunk, pole, shelter, shelterGlass, lamp]) {
    sightline.apply(material)
  }

  const canopyGeo = trackGeo(createAvenueTreeCanopyGeometry())
  const trunkGeo = trackGeo(createTreeTrunkGeometry())
  const poleGeo = trackGeo(new THREE.CylinderGeometry(0.07, 0.12, 8, 7))
  poleGeo.rotateX(Math.PI / 2)
  poleGeo.translate(0, 0, 4)
  const armGeo = trackGeo(new THREE.BoxGeometry(2.6, 0.09, 0.09))
  armGeo.translate(1.3, 0, 7.95)
  const lampGeo = trackGeo(new THREE.BoxGeometry(0.8, 0.26, 0.1))
  lampGeo.translate(2.5, 0, 7.88)
  const poolGeo = trackGeo(new THREE.PlaneGeometry(17, 17))
  poolGeo.translate(4.5, 0, 0.08)

  // Stops follow each other along the road; searching onward keeps loops in order
  const stops: { along: number; name: string }[] = []
  for (const stop of road.stops) {
    const local = toLocal(stop.lon, stop.lat)
    let best: { along: number; distance: number } | undefined
    const from = stops.at(-1)?.along ?? 0
    for (let along = from; along <= sampler.totalLength; along += 12) {
      const at = sampler.sampleAt(along)
      const distance = Math.hypot(at.x - local.x, at.y - local.y)
      if (!best || distance < best.distance) best = { along, distance }
      else if (best.distance < 30 && along - best.along > 400) break
    }
    if (best && best.distance < MAX_STOP_DISTANCE_METERS)
      stops.push({ along: best.along, name: stop.name })
  }

  const buildChunk = (index: number): Chunk => {
    const start = index * CHUNK_METERS
    const end = Math.min(sampler.totalLength, start + CHUNK_METERS)
    const chunkGroup = new THREE.Group()
    const chunkTracker = createThreeResourceTracker()
    const samples: TrackFrameSample[] = []
    const count = Math.max(1, Math.ceil((end - start) / SAMPLE_METERS))
    for (let i = 0; i <= count; i++)
      samples.push(sampler.sampleAt(start + ((end - start) * i) / count))

    const flat = createMeshBatcher(chunkGroup, chunkTracker)
    const band = (from: number, to: number, bottom: number, top: number, part = samples) =>
      buildCurvedBandGeometry(part, from, to, bottom, top, 1)
    flat.add(band(-ROAD_HALF_WIDTH, ROAD_HALF_WIDTH, 0.02, 0.02), asphalt)
    for (const lat of [-7.05, -0.17, 0.17, 7.05]) {
      flat.add(band(lat - 0.06, lat + 0.06, 0.03, 0.03), marking)
    }
    for (let d = Math.ceil(start / 9) * 9; d + 3 <= end; d += 9) {
      const dash = [sampler.sampleAt(d), sampler.sampleAt(d + 3)]
      for (const lat of [-3.45, 3.45])
        flat.add(band(lat - 0.07, lat + 0.07, 0.03, 0.03, dash), marking)
    }
    flat.flush()
    for (const child of chunkGroup.children) {
      child.renderOrder = (child as THREE.Mesh).material === asphalt ? -12 : -11
    }

    const solid = createMeshBatcher(chunkGroup, chunkTracker)
    for (const side of [-1, 1] as const) {
      const strip = (from: number, to: number, top: number) =>
        buildCurvedBandGeometry(samples, from, to, 0, top, side)
      solid.add(strip(ROAD_HALF_WIDTH, ROAD_HALF_WIDTH + 0.25, 0.14), kerb)
      solid.add(strip(ROAD_HALF_WIDTH + 0.25, FOOTPATH_HALF_WIDTH, 0.14), footpath)
    }

    const chunkStops = stops.filter(({ along }) => along >= start && along < end)
    for (const stop of chunkStops) {
      const at = sampler.sampleAt(stop.along)
      const place = new THREE.Matrix4()
        .makeRotationZ(at.angle)
        .setPosition(at.x - at.nx * 9.2, at.y - at.ny * 9.2, 0.14)
      const box = (
        material: THREE.Material,
        [w, l, h]: [number, number, number],
        [x, y, z]: [number, number, number],
      ) => {
        const geometry = new THREE.BoxGeometry(w, l, h)
        geometry.translate(x, y, z)
        solid.add(geometry.applyMatrix4(place).deleteAttribute('uv'), material)
      }
      box(shelter, [2, 6.4, 0.14], [0.1, 0, 2.66])
      box(shelter, [0.08, 6.4, 0.34], [1.08, 0, 2.62])
      for (const y of [-3, 3]) box(pole, [0.09, 0.09, 2.6], [-0.7, y, 1.3])
      box(pole, [0.42, 4.6, 0.07], [-0.4, 0, 0.5])
      box(shelterGlass, [0.03, 5.9, 1.7], [-0.75, 0, 1.45])
      box(pole, [0.1, 0.1, 3.5], [0.7, -4.6, 1.75])

      const sign = chunkTracker.trackTex(createStationSignTexture(stop.name, undefined, '#1c5fae'))
      const signGeo = chunkTracker.trackGeo(new THREE.PlaneGeometry(2.7, 1.01))
      signGeo.rotateX(Math.PI / 2)
      const signMat = chunkTracker.trackMat(new THREE.MeshBasicMaterial({ map: sign }))
      for (const facing of [0, Math.PI]) {
        const board = new THREE.Mesh(signGeo, signMat)
        const offset = facing === 0 ? -0.04 : 0.04
        board.position.set(0.7, -4.6 + offset, 3.9).applyMatrix4(place)
        board.rotation.z = at.angle + facing
        chunkGroup.add(board)
      }
    }
    solid.flush()

    const matrix = new THREE.Matrix4()
    const instances = (
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      places: readonly THREE.Matrix4[],
    ) => {
      if (places.length === 0) return undefined
      const mesh = new THREE.InstancedMesh(geometry, material, places.length)
      places.forEach((place, i) => mesh.setMatrixAt(i, place))
      mesh.computeBoundingSphere()
      chunkGroup.add(mesh)
      return mesh
    }
    const isFree = (along: number, side: 1 | -1, x: number, y: number) =>
      (side === 1 || chunkStops.every((stop) => Math.abs(stop.along - along) > 9)) &&
      // The road may pass this spot a second time, on a loop or its way back
      sampler.minDistanceOutsideRange(x, y, along - 40, along + 40) > FOOTPATH_HALF_WIDTH

    const lights: THREE.Matrix4[] = []
    const trees: { place: THREE.Matrix4; tone: number }[] = []
    for (let d = Math.ceil(start / 17) * 17; d < end; d += 17) {
      const at = sampler.sampleAt(d)
      const step = Math.round(d / 17)
      for (const side of [-1, 1] as const) {
        const lat = side * 9.1
        const x = at.x + at.nx * lat
        const y = at.y + at.ny * lat
        if (!isFree(d, side, x, y)) continue
        if ((step + (side === 1 ? 1 : 0)) % 2 === 0) {
          // The lamp arm reaches over the road
          lights.push(
            new THREE.Matrix4()
              .makeRotationZ(at.angle + (side === 1 ? Math.PI : 0))
              .setPosition(x, y, 0.14),
          )
        } else if (hash(step * 2 + side) > 0.22) {
          const size = 0.62 + hash(step * 3 + side) * 0.36
          matrix.makeRotationZ(hash(step + side * 7) * Math.PI * 2)
          trees.push({
            place: matrix
              .clone()
              .scale(new THREE.Vector3(size, size, size))
              .setPosition(x, y, 0.1),
            tone: 0.8 + hash(step * 5 + side) * 0.35,
          })
        }
      }
    }
    instances(poleGeo, pole, lights)
    instances(armGeo, pole, lights)
    instances(lampGeo, lamp, lights)
    const pools = instances(poolGeo, pool, lights)
    if (pools) pools.renderOrder = -10
    const treePlaces = trees.map(({ place }) => place)
    instances(trunkGeo, trunk, treePlaces)
    const canopies = instances(canopyGeo, canopy, treePlaces)
    const tone = new THREE.Color()
    trees.forEach((tree, i) => canopies?.setColorAt(i, tone.setScalar(tree.tone)))

    roadGroup.add(chunkGroup)
    return {
      group: chunkGroup,
      dispose() {
        chunkGroup.removeFromParent()
        for (const child of chunkGroup.children) {
          if (child instanceof THREE.InstancedMesh) child.dispose()
        }
        chunkTracker.disposeAll()
      },
    }
  }

  const chunkCenters = Array.from(
    { length: Math.max(1, Math.ceil(sampler.totalLength / CHUNK_METERS)) },
    (_, i) => sampler.sampleAt((i + 0.5) * CHUNK_METERS),
  )
  const chunks = new Map<number, Chunk>()
  const visibleRadius = compact ? 480 : 680
  let painted = ''

  const paintScene = (lighting: RideLightingMode, snowy: boolean) => {
    const key = `${lighting}:${snowy}`
    if (key === painted) return
    painted = key
    const colors = COLORS[lighting]
    const snow = new THREE.Color(lighting === 'night' ? 0xa9bdd4 : 0xf6f9fd)
    const frost = (material: { color: THREE.Color }, color: number, amount: number) =>
      material.color.setHex(color).lerp(snow, snowy ? amount : 0)
    frost(asphalt, colors.asphalt, 0.16)
    frost(marking, colors.marking, 0)
    frost(footpath, colors.footpath, 0.88)
    frost(kerb, colors.kerb, 0.7)
    frost(canopy, colors.canopy, 0.55)
    frost(trunk, colors.trunk, 0.1)
    frost(pole, colors.pole, 0.1)
    frost(shelter, colors.shelter, 0.35)
    lamp.emissiveIntensity = colors.lamp
    pool.opacity = colors.pool
    pool.visible = colors.pool > 0
  }

  return {
    group,
    cityGroup: city.group,
    leg: {
      lineId: 'bmtc',
      group: roadGroup,
      anchor,
      metres,
      frameSampler: sampler,
      elevSampler: { ...FLAT_ROAD, totalLengthMeters: sampler.totalLength },
      stationCenters: [],
    },
    update({ origin, metres: frameMetres, lon, lat, lighting, snowy, timeSec }) {
      paintScene(lighting, snowy)
      city.update(origin, frameMetres, lon, lat, lighting)
      traffic.update(origin, frameMetres, lighting, timeSec)

      roadGroup.position.set(
        (anchor.x - origin.x) / frameMetres,
        (origin.y - anchor.y) / frameMetres,
        0,
      )
      roadGroup.scale.setScalar(metres / frameMetres)

      const bus = toLocal(lon, lat)
      let nearest: { index: number; distance: number } | undefined
      chunkCenters.forEach((center, index) => {
        const distance = Math.hypot(center.x - bus.x, center.y - bus.y)
        const chunk = chunks.get(index)
        if (chunk && distance > visibleRadius * 1.5) {
          chunk.dispose()
          chunks.delete(index)
        } else if (
          !chunk &&
          distance < visibleRadius &&
          distance < (nearest?.distance ?? Infinity)
        ) {
          nearest = { index, distance }
        }
      })
      // One piece of street per frame keeps the ride smooth while the rest fills in
      if (nearest) chunks.set(nearest.index, buildChunk(nearest.index))
    },
    dispose() {
      for (const chunk of chunks.values()) chunk.dispose()
      chunks.clear()
      traffic.dispose()
      city.dispose()
      tracker.disposeAll()
      group.removeFromParent()
    },
  }
}
