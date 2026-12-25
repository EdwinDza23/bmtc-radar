import * as THREE from 'three'
import { MercatorCoordinate } from 'maplibre-gl'
import {
  createMeshBatcher,
  createThreeResourceTracker,
  type SightlineClip,
} from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import { CITY_ANCHOR, roadPose, toCityPoint, type RoadNetwork } from '../city/city-roads.ts'
import type { TrackElevationSampler } from '../metro/metro-elevation.ts'
import {
  buildTrackFrameSampler,
  createStationSignTexture,
  type TrackFrameSampler,
} from '../metro/metro-environment3d.ts'
import { toLatLon, type RoadPath } from './bus-road-path.ts'

export type BusRoadStop = { name: string; lat: number; lon: number }
/** The road a bus drives on; a new object means a new road. */
export type BusRoad = { path: RoadPath; stops: readonly BusRoadStop[] }

const MAX_STOP_DISTANCE_METERS = 90
const STOP_VISIBLE_METERS = 420
/** Smaller streets have no room for a shelter, only for a pole. */
const LAST_KIND_WITH_SHELTER = 4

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
    roadWidthMeters: 12,
    viaductWidthMeters: 0,
    pillarSpacingMeters: 0,
  }),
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
  /** The road as the Christmas sleigh's flight path. */
  leg?: BusRoadLeg
  update: (frame: {
    origin: MercatorCoordinate
    metres: number
    lighting: RideLightingMode
  }) => void
  dispose: () => void
}

/** Stops in the order of the route, with their distance along it. */
function stopsAlong(
  road: BusRoad,
  sampler: TrackFrameSampler,
  toLocal: (stop: BusRoadStop) => { x: number; y: number },
) {
  const stops: { along: number; stop: BusRoadStop }[] = []
  for (const stop of road.stops) {
    const local = toLocal(stop)
    let best: { along: number; distance: number } | undefined
    // Searching onward keeps loops in order
    const from = stops.at(-1)?.along ?? 0
    for (let along = from; along <= sampler.totalLength; along += 12) {
      const at = sampler.sampleAt(along)
      const distance = Math.hypot(at.x - local.x, at.y - local.y)
      if (!best || distance < best.distance) best = { along, distance }
      else if (best.distance < 30 && along - best.along > 400) break
    }
    if (best && best.distance < MAX_STOP_DISTANCE_METERS) stops.push({ along: best.along, stop })
  }
  return stops
}

/** What belongs to the ridden route rather than to the city: its stops, beside the real road. */
export function createBusRoadScene(options: {
  road?: BusRoad
  network: RoadNetwork
  sightline: SightlineClip
}): BusRoadScene {
  const { road, network, sightline } = options
  const group = new THREE.Group()
  if (!road || road.path.xs.length < 2) {
    return { group, update: () => {}, dispose: () => group.removeFromParent() }
  }

  const tracker = createThreeResourceTracker()
  const anchor = new MercatorCoordinate(CITY_ANCHOR.x, CITY_ANCHOR.y, 0)
  const { metres } = CITY_ANCHOR
  const sampler = buildTrackFrameSampler(
    road.path.xs.map((x, i) => {
      const { lat, lon } = toLatLon(x, road.path.ys[i]!)
      return toCityPoint(lat, lon)
    }),
  )
  const roadGroup = new THREE.Group()
  group.add(roadGroup)

  const paint = (color: number, roughness: number, metalness = 0) => {
    const material = tracker.trackMat(
      new THREE.MeshStandardMaterial({ color, roughness, metalness }),
    )
    sightline.apply(material)
    return material
  }
  const steel = paint(0xb4b9bd, 0.34, 0.75)
  const roof = paint(0x274d7e, 0.42, 0.1)
  const concrete = paint(0x8f8a80, 0.95)
  const lightBox = paint(0xf2f1ea, 0.5)
  lightBox.emissive.setHex(0xfff2d8)
  const glass = paint(0xa9c3cc, 0.08)
  glass.transparent = true
  glass.opacity = 0.3
  glass.side = THREE.DoubleSide
  const signs: THREE.MeshBasicMaterial[] = []

  type Shelter = { group: THREE.Group; dispose: () => void }
  const buildStop = (name: string, isShelter: boolean): Shelter => {
    const stopGroup = new THREE.Group()
    const own = createThreeResourceTracker()
    const solid = createMeshBatcher(stopGroup, own)
    // x points away from the road, y along it
    const box = (
      material: THREE.Material,
      [w, l, h]: [number, number, number],
      [x, y, z]: [number, number, number],
      lean = 0,
    ) => {
      const geometry = new THREE.BoxGeometry(w, l, h)
      if (lean) geometry.rotateY(lean)
      solid.add(geometry.translate(x, y, z), material)
    }
    const post = (x: number, y: number, height: number, radius = 0.045) =>
      solid.add(
        new THREE.CylinderGeometry(radius, radius, height, 10)
          .rotateX(Math.PI / 2)
          .translate(x, y, height / 2),
        steel,
      )
    if (isShelter) {
      box(concrete, [1.7, 7, 0.16], [0.1, 0, 0.08])
      for (const y of [-3.1, 0, 3.1]) {
        post(0.72, y, 2.75)
        // Ribs carry the roof out towards the road
        box(steel, [1.75, 0.07, 0.09], [0.08, y, 2.62], -0.1)
      }
      box(roof, [1.95, 6.9, 0.06], [0.02, 0, 2.74], -0.1)
      box(roof, [0.05, 6.9, 0.26], [-0.95, 0, 2.62])
      for (const y of [-1.55, 1.55]) {
        box(glass, [0.02, 2.95, 1.65], [0.72, y, 1.45])
        box(steel, [0.05, 3, 0.05], [0.72, y, 2.3])
        box(steel, [0.05, 3, 0.05], [0.72, y, 0.6])
      }
      for (let slat = 0; slat < 4; slat++) {
        box(steel, [0.085, 4.4, 0.03], [0.24 + slat * 0.11, 0.6, 0.6])
      }
      for (const y of [-1.4, 0.6, 2.6]) box(steel, [0.4, 0.05, 0.44], [0.4, y, 0.37])
      // Advertising panel at the far end
      box(steel, [1.3, 0.16, 2], [0.1, 3.35, 1.35])
      box(lightBox, [1.16, 0.18, 1.82], [0.1, 3.35, 1.35])
    }
    post(-0.55, -4.1, 3.1, 0.04)
    solid.flush()

    const sign = own.trackTex(createStationSignTexture(name, undefined, '#1c5fae'))
    const signMaterial = own.trackMat(new THREE.MeshBasicMaterial({ map: sign }))
    sightline.apply(signMaterial)
    signs.push(signMaterial)
    const plate = own.trackGeo(new THREE.PlaneGeometry(1.9, 0.71).rotateX(Math.PI / 2))
    for (const facing of [0, Math.PI]) {
      const board = new THREE.Mesh(plate, signMaterial)
      board.position.set(-0.55, -4.1 + (facing === 0 ? -0.05 : 0.05), 2.95)
      board.rotation.z = facing
      stopGroup.add(board)
    }
    for (const mesh of stopGroup.children) {
      if (!(mesh instanceof THREE.Mesh) || mesh.material === glass) continue
      mesh.castShadow = mesh.receiveShadow = mesh.material instanceof THREE.MeshStandardMaterial
    }
    return {
      group: stopGroup,
      dispose() {
        signs.splice(signs.indexOf(signMaterial), 1)
        stopGroup.removeFromParent()
        own.disposeAll()
      },
    }
  }

  const stops = stopsAlong(road, sampler, ({ lat, lon }) => toCityPoint(lat, lon))
  const built = new Map<number, Shelter>()
  let lastLighting: RideLightingMode | undefined

  return {
    group,
    leg: {
      lineId: 'bmtc',
      group: roadGroup,
      anchor,
      metres,
      frameSampler: sampler,
      elevSampler: { ...FLAT_ROAD, totalLengthMeters: sampler.totalLength },
      stationCenters: [],
    },
    update({ origin, metres: frameMetres, lighting }) {
      const scale = metres / frameMetres
      const left = (anchor.x - origin.x) / frameMetres
      const bottom = (origin.y - anchor.y) / frameMetres
      roadGroup.position.set(left, bottom, 0)
      roadGroup.scale.setScalar(scale)

      stops.forEach(({ along, stop }, i) => {
        const at = sampler.sampleAt(along)
        const away = Math.hypot(left + at.x * scale, bottom + at.y * scale)
        let shelter = built.get(i)
        if (away > STOP_VISIBLE_METERS * 1.3) {
          shelter?.dispose()
          built.delete(i)
          return
        }
        if (!shelter && away < STOP_VISIBLE_METERS) {
          // The kerb is only known once the streets here are loaded
          const match = network.match(at, at)
          if (!match) return
          const isShelter = match.road.kind <= LAST_KIND_WITH_SHELTER
          shelter = buildStop(stop.name, isShelter)
          const place = roadPose(
            match.road,
            match.forward,
            match.along,
            match.road.width / 2 + (isShelter ? 1.25 : 0),
          )
          shelter.group.position.set(place.x - at.x, place.y - at.y, 0)
          shelter.group.rotation.z = Math.atan2(place.dx, -place.dy)
          built.set(i, shelter)
          group.add(shelter.group)
          shelter.group.userData.offset = shelter.group.position.clone()
        }
        if (!shelter) return
        const offset = shelter.group.userData.offset as THREE.Vector3
        shelter.group.position.set(
          left + (at.x + offset.x) * scale,
          bottom + (at.y + offset.y) * scale,
          0.02,
        )
      })

      if (lighting !== lastLighting) {
        lastLighting = lighting
        lightBox.emissiveIntensity = { day: 0, sunset: 0.6, night: 1.1 }[lighting]
      }
      const shine = { day: 1, sunset: 0.85, night: 0.6 }[lighting]
      for (const sign of signs) sign.color.setScalar(shine)
    },
    dispose() {
      for (const shelter of built.values()) shelter.dispose()
      built.clear()
      tracker.disposeAll()
      group.removeFromParent()
    },
  }
}
