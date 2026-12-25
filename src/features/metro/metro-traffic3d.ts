import * as THREE from 'three'
import type { MercatorCoordinate } from 'maplibre-gl'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import type { TrackElevationSampler } from './metro-elevation.ts'
import type { TrackFrameSampler } from './metro-environment3d.ts'

export type TrafficLaneSample = {
  x: number
  y: number
  z: number
  angle: number
  pitch: number
  dist: number
}

export type TrafficLane = {
  anchor: MercatorCoordinate
  metres: number
  samples: TrafficLaneSample[]
  cumDist: number[]
  totalLength: number
  direction: 1 | -1
  speedMps: number
  isFlyover: boolean
  minX: number
  maxX: number
  minY: number
  maxY: number
  vehicles: {
    phaseMeters: number
    speedFactor: number
    width: number
    length: number
    height: number
    colorHex: number
    isBus: boolean
  }[]
}

export type MetroRoadTrafficSystem = {
  group: THREE.Group
  addCorridor: (params: {
    anchor: MercatorCoordinate
    metres: number
    sampler: TrackFrameSampler
    elevSampler: TrackElevationSampler
  }) => void
  addRoadDeck: (params: {
    anchor: MercatorCoordinate
    metres: number
    sampler: TrackFrameSampler
    zAtDist: (d: number) => number
    widthMeters: number
    role: 'ground_arterial' | 'flyover_main' | 'flyover_ramp'
    /** Lanes by distance right of the centreline; by default derived from the width. */
    laneOffsets?: readonly { lat: number; dir: 1 | -1 }[]
    /** Fills a lane of any length evenly instead of capping its vehicles. */
    vehicleSpacingMeters?: number
    /** Leaves buses out, for scenes that draw the real ones. */
    withoutBuses?: boolean
  }) => void
  finalize: () => void
  update: (
    frameOrigin: MercatorCoordinate,
    frameMetres: number,
    lighting: RideLightingMode,
    timeSec: number,
  ) => void
  dispose: () => void
}

const CAR_COLORS = [
  0xeef2f5, // white
  0xc8d0d8, // silver
  0x6b7785, // gunmetal
  0x2c3744, // dark slate
  0xd9483b, // red hatchback
  0x2d6aa6, // blue sedan
  0xd8b448, // auto-rickshaw / taxi yellow
  0x337a5b, // green/teal auto
]

const BUS_COLORS = [
  0x1d70b8, // BMTC blue
  0x158567, // BMTC Vayu Vajra / electric teal
  0xc65c28, // orange city bus
]

function seededRand(seed: number): () => number {
  let s = (seed ^ 0x9e3779b9) >>> 0
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function createVehicleBodyGeometry(): THREE.BufferGeometry {
  // Stepped low-poly car/bus hull: unit width X (-0.5..0.5), unit length Y (-0.5..0.5), z (0..1)
  const lower = new THREE.BoxGeometry(1.0, 1.0, 0.52)
  lower.translate(0, 0, 0.26)
  const upper = new THREE.BoxGeometry(0.86, 0.64, 0.44)
  upper.translate(0, -0.04, 0.74)

  const pos: number[] = []
  const norm: number[] = []
  const idx: number[] = []
  let off = 0
  for (const g of [lower, upper]) {
    const ni = g.index ? g.toNonIndexed() : g
    const p = ni.getAttribute('position')
    const n = ni.getAttribute('normal')
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i))
      norm.push(n.getX(i), n.getY(i), n.getZ(i))
      idx.push(off + i)
    }
    off += p.count
    if (ni !== g) ni.dispose()
    g.dispose()
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3))
  geo.setIndex(idx)
  geo.computeBoundingSphere()
  return geo
}

function sampleLaneAt(lane: TrafficLane, dist: number): TrafficLaneSample {
  const { samples, cumDist, totalLength } = lane
  if (samples.length === 0) {
    return { x: 0, y: 0, z: 0, angle: 0, pitch: 0, dist: 0 }
  }
  const d = Math.max(0, Math.min(totalLength, dist))
  let lo = 0
  let hi = cumDist.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (cumDist[mid]! <= d) lo = mid
    else hi = mid - 1
  }
  const d0 = cumDist[lo]!
  const d1 = cumDist[lo + 1]!
  const t = d1 > d0 ? (d - d0) / (d1 - d0) : 0
  const a = samples[lo]!
  const b = samples[lo + 1]!
  // Interpolate angle cleanly along shortest arc
  let dAng = b.angle - a.angle
  while (dAng > Math.PI) dAng -= Math.PI * 2
  while (dAng < -Math.PI) dAng += Math.PI * 2
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    angle: a.angle + dAng * t,
    pitch: a.pitch + (b.pitch - a.pitch) * t,
    dist: d,
  }
}

function buildLaneCumDist(samples: readonly TrafficLaneSample[]): number[] {
  const cum = new Array<number>(samples.length).fill(0)
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!
    const b = samples[i]!
    cum[i] = cum[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y)
  }
  return cum
}

/**
 * Renders animated ground arterial and elevated flyover road traffic using 4 shared
 * InstancedMesh batches with Indian left-hand traffic orientation and distance culling.
 */
export function createMetroTrafficSystem(params: {
  tracker: ThreeResourceTracker
  initialMode: RideLightingMode
  compact: boolean
}): MetroRoadTrafficSystem {
  const { tracker, initialMode, compact } = params
  const group = new THREE.Group()

  const bodyGeo = tracker.trackGeo(createVehicleBodyGeometry())
  const cabinGeo = tracker.trackGeo(new THREE.BoxGeometry(0.9, 0.58, 0.26))
  const lampGeo = tracker.trackGeo(new THREE.BoxGeometry(0.74, 0.035, 0.12))

  const bodyMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.45,
      metalness: 0.25,
    }),
  )
  const cabinMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: initialMode === 'night' ? 0x162432 : 0x203242,
      roughness: 0.18,
      metalness: 0.35,
    }),
  )
  const headlightMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xfff8dc,
      emissive: 0xffe59c,
      emissiveIntensity: initialMode === 'night' ? 2.1 : initialMode === 'sunset' ? 1.3 : 0.25,
    }),
  )
  const taillightMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xff4242,
      emissive: 0xe62020,
      emissiveIntensity: initialMode === 'night' ? 1.85 : initialMode === 'sunset' ? 1.15 : 0.2,
    }),
  )

  const lanes: TrafficLane[] = []
  let maxCapacity = 0
  let bodyInst: THREE.InstancedMesh | undefined
  let cabinInst: THREE.InstancedMesh | undefined
  let headInst: THREE.InstancedMesh | undefined
  let tailInst: THREE.InstancedMesh | undefined
  let lastLighting: RideLightingMode = initialMode

  const populateLaneVehicles = (
    lane: TrafficLane,
    seedVal: number,
    spacing?: number,
    withoutBuses = false,
  ) => {
    if (lane.totalLength < 60) return
    const spacingMeters = compact ? (lane.isFlyover ? 110 : 130) : lane.isFlyover ? 72 : 88
    const count = spacing
      ? Math.max(1, Math.floor(lane.totalLength / spacing))
      : Math.min(28, Math.max(2, Math.floor(lane.totalLength / spacingMeters)))
    const rng = seededRand(seedVal)
    const step = lane.totalLength / count
    for (let i = 0; i < count; i++) {
      const roll = rng()
      const isBus = !withoutBuses && !lane.isFlyover && roll > 0.86
      const width = isBus ? 2.4 : roll > 0.55 ? 1.92 : 1.72
      const length = isBus ? 10.2 : roll > 0.55 ? 4.6 : roll < 0.16 ? 3.1 : 4.2
      const height = isBus ? 3.05 : roll > 0.55 ? 1.78 : 1.52
      const colorHex = isBus
        ? BUS_COLORS[Math.floor(rng() * BUS_COLORS.length)]!
        : CAR_COLORS[Math.floor(rng() * CAR_COLORS.length)]!
      lane.vehicles.push({
        phaseMeters: i * step + rng() * (step * 0.45),
        speedFactor: isBus ? 0.72 : 0.88 + rng() * 0.28,
        width,
        length,
        height,
        colorHex,
        isBus,
      })
    }
    maxCapacity += lane.vehicles.length
  }

  const pushSpanLane = (params: {
    anchor: MercatorCoordinate
    metres: number
    samples: TrafficLaneSample[]
    direction: 1 | -1
    speedMps: number
    isFlyover: boolean
    seedVal: number
    vehicleSpacingMeters?: number
    withoutBuses?: boolean
  }) => {
    if (params.samples.length < 3) return
    const cumDist = buildLaneCumDist(params.samples)
    const totalLength = cumDist[cumDist.length - 1] ?? 0
    if (totalLength < 60) return
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const s of params.samples) {
      if (s.x < minX) minX = s.x
      if (s.x > maxX) maxX = s.x
      if (s.y < minY) minY = s.y
      if (s.y > maxY) maxY = s.y
    }
    const lane: TrafficLane = {
      anchor: params.anchor,
      metres: params.metres,
      samples: params.samples,
      cumDist,
      totalLength,
      direction: params.direction,
      speedMps: params.speedMps,
      isFlyover: params.isFlyover,
      minX,
      maxX,
      minY,
      maxY,
      vehicles: [],
    }
    populateLaneVehicles(lane, params.seedVal, params.vehicleSpacingMeters, params.withoutBuses)
    if (lane.vehicles.length > 0) lanes.push(lane)
  }

  const addCorridor: MetroRoadTrafficSystem['addCorridor'] = ({
    anchor,
    metres,
    sampler,
    elevSampler,
  }) => {
    const step = compact ? 18 : 14
    const total = sampler.totalLength
    const groundConfigs: { side: -1 | 1; latFactor: number; dir: 1 | -1 }[] = [
      // Left-hand traffic: -1 lateral moves forward (+1), +1 lateral moves backward (-1)
      { side: -1, latFactor: -4.2, dir: 1 },
      { side: -1, latFactor: -7.6, dir: 1 },
      { side: 1, latFactor: 4.2, dir: -1 },
      { side: 1, latFactor: 7.6, dir: -1 },
    ]
    const flyoverConfigs: { side: -1 | 1; latOff: number; dir: 1 | -1 }[] = [
      { side: -1, latOff: -2.8, dir: 1 },
      { side: -1, latOff: -5.8, dir: 1 },
      { side: 1, latOff: 2.8, dir: -1 },
      { side: 1, latOff: 5.8, dir: -1 },
    ]

    // Split contiguous ground road spans (where viaducts exist)
    for (const cfg of groundConfigs) {
      let span: TrafficLaneSample[] = []
      const flush = (idxSeed: number) => {
        if (span.length >= 3) {
          pushSpanLane({
            anchor,
            metres,
            samples: span,
            direction: cfg.dir,
            speedMps: 9.5,
            isFlyover: false,
            seedVal: Math.round(anchor.x * 1e6) + idxSeed,
          })
        }
        span = []
      }
      for (let d = 0; d <= total; d += step) {
        const e = elevSampler.sampleAt(d)
        if (e.metroZ > 1.8) {
          const f = sampler.sampleAt(d)
          span.push({
            x: f.x + f.nx * cfg.latFactor,
            y: f.y + f.ny * cfg.latFactor,
            z: 0.04,
            angle: cfg.dir === 1 ? f.angle : f.angle + Math.PI,
            pitch: 0,
            dist: d,
          })
        } else {
          flush(Math.round(d) + cfg.latFactor * 17)
        }
      }
      flush(Math.round(total) + cfg.latFactor * 31)
    }

    // Split contiguous elevated flyover spans (e.g. Ragigudda -> Central Silk Board 8m deck)
    for (const cfg of flyoverConfigs) {
      let span: TrafficLaneSample[] = []
      const flush = (idxSeed: number) => {
        if (span.length >= 3) {
          pushSpanLane({
            anchor,
            metres,
            samples: span,
            direction: cfg.dir,
            speedMps: 14.5,
            isFlyover: true,
            seedVal: Math.round(anchor.y * 1e6) + idxSeed,
          })
        }
        span = []
      }
      for (let d = 0; d <= total; d += step) {
        const e = elevSampler.sampleAt(d)
        if (e.roadFlyoverZ !== undefined && e.roadFlyoverZ > 0.25) {
          const eAhead = elevSampler.sampleAt(Math.min(total, d + 6))
          const eBack = elevSampler.sampleAt(Math.max(0, d - 6))
          const zBack = eBack.roadFlyoverZ ?? e.roadFlyoverZ
          const zAhead = eAhead.roadFlyoverZ ?? e.roadFlyoverZ
          const spanD = Math.max(1, Math.min(total, d + 6) - Math.max(0, d - 6))
          const pitch = Math.atan((zAhead - zBack) / spanD) * cfg.dir
          const f = sampler.sampleAt(d)
          span.push({
            x: f.x + f.nx * cfg.latOff,
            y: f.y + f.ny * cfg.latOff,
            z: e.roadFlyoverZ,
            angle: cfg.dir === 1 ? f.angle : f.angle + Math.PI,
            pitch,
            dist: d,
          })
        } else {
          flush(Math.round(d) + cfg.latOff * 41)
        }
      }
      flush(Math.round(total) + cfg.latOff * 53)
    }
  }

  const addRoadDeck: MetroRoadTrafficSystem['addRoadDeck'] = ({
    anchor,
    metres,
    sampler,
    zAtDist,
    widthMeters,
    role,
    laneOffsets: customLanes,
    vehicleSpacingMeters,
    withoutBuses,
  }) => {
    const total = sampler.totalLength
    if (total < 60) return
    const step = 12
    const laneOffsets: readonly { lat: number; dir: 1 | -1 }[] =
      customLanes ??
      (widthMeters >= 14
        ? [
            { lat: -widthMeters * 0.24, dir: 1 },
            { lat: widthMeters * 0.24, dir: -1 },
          ]
        : [{ lat: 0, dir: 1 }])

    for (const cfg of laneOffsets) {
      const samples: TrafficLaneSample[] = []
      for (let d = 0; d <= total; d += step) {
        const f = sampler.sampleAt(d)
        const z = zAtDist(d)
        const zBack = zAtDist(Math.max(0, d - 6))
        const zAhead = zAtDist(Math.min(total, d + 6))
        const pitch = Math.atan((zAhead - zBack) / 12) * cfg.dir
        samples.push({
          x: f.x + f.nx * cfg.lat,
          y: f.y + f.ny * cfg.lat,
          z,
          angle: cfg.dir === 1 ? f.angle : f.angle + Math.PI,
          pitch,
          dist: d,
        })
      }
      pushSpanLane({
        anchor,
        metres,
        samples,
        direction: cfg.dir,
        speedMps: role === 'ground_arterial' ? 9.2 : 13.0,
        isFlyover: role !== 'ground_arterial',
        seedVal: Math.round((anchor.x + anchor.y) * 1e6) + Math.round(cfg.lat * 19),
        vehicleSpacingMeters,
        withoutBuses,
      })
    }
  }

  const finalize = () => {
    if (maxCapacity === 0 || bodyInst) return
    const cap = Math.min(compact ? 140 : 280, maxCapacity)
    bodyInst = new THREE.InstancedMesh(bodyGeo, bodyMat, cap)
    cabinInst = new THREE.InstancedMesh(cabinGeo, cabinMat, cap)
    headInst = new THREE.InstancedMesh(lampGeo, headlightMat, cap)
    tailInst = new THREE.InstancedMesh(lampGeo, taillightMat, cap)
    for (const inst of [bodyInst, cabinInst, headInst, tailInst]) {
      inst.count = 0
      inst.frustumCulled = false
    }
    group.add(bodyInst, cabinInst, headInst, tailInst)
  }

  const dummy = new THREE.Object3D()
  const tmpColor = new THREE.Color()
  const maxVisibleRadius = compact ? 480 : 680
  const maxVisibleRadiusSq = maxVisibleRadius * maxVisibleRadius

  const update: MetroRoadTrafficSystem['update'] = (
    frameOrigin,
    frameMetres,
    lighting,
    timeSec,
  ) => {
    if (lighting !== lastLighting) {
      lastLighting = lighting
      cabinMat.color.setHex(lighting === 'night' ? 0x162432 : 0x203242)
      headlightMat.emissiveIntensity =
        lighting === 'night' ? 2.1 : lighting === 'sunset' ? 1.3 : 0.25
      taillightMat.emissiveIntensity =
        lighting === 'night' ? 1.85 : lighting === 'sunset' ? 1.15 : 0.2
    }

    if (!bodyInst || !cabinInst || !headInst || !tailInst) return

    let visibleCount = 0
    const cap = bodyInst.instanceMatrix.count

    for (const lane of lanes) {
      if (visibleCount >= cap) break
      const scaleFactor = lane.metres / frameMetres
      const offsetX = (lane.anchor.x - frameOrigin.x) / frameMetres
      const offsetY = (frameOrigin.y - lane.anchor.y) / frameMetres

      // O(1) bounding-box cull against origin before sampling any vehicle on this lane
      const bMinX = offsetX + lane.minX * scaleFactor
      const bMaxX = offsetX + lane.maxX * scaleFactor
      const bMinY = offsetY + lane.minY * scaleFactor
      const bMaxY = offsetY + lane.maxY * scaleFactor
      const nearX = Math.max(bMinX, Math.min(0, bMaxX))
      const nearY = Math.max(bMinY, Math.min(0, bMaxY))
      if (nearX * nearX + nearY * nearY > maxVisibleRadiusSq) continue

      for (const v of lane.vehicles) {
        if (visibleCount >= cap) break
        const rawTravel =
          (v.phaseMeters + timeSec * lane.speedMps * v.speedFactor) % lane.totalLength
        const dist = lane.direction === 1 ? rawTravel : lane.totalLength - rawTravel
        const pose = sampleLaneAt(lane, dist)
        const wx = offsetX + pose.x * scaleFactor
        const wy = offsetY + pose.y * scaleFactor
        if (wx * wx + wy * wy > maxVisibleRadiusSq) continue
        const wz = pose.z * scaleFactor

        const w = v.width * scaleFactor
        const l = v.length * scaleFactor
        const h = v.height * scaleFactor

        dummy.position.set(wx, wy, wz)
        dummy.rotation.order = 'ZXY'
        dummy.rotation.set(pose.pitch, 0, pose.angle)
        dummy.scale.set(w, l, h)
        dummy.updateMatrix()
        bodyInst.setMatrixAt(visibleCount, dummy.matrix)
        tmpColor.setHex(v.colorHex)
        bodyInst.setColorAt(visibleCount, tmpColor)

        const sinA = Math.sin(pose.angle)
        const cosA = Math.cos(pose.angle)
        const fwdX = -sinA
        const fwdY = cosA

        // Cabin glass strip protruding slightly past upper hull
        dummy.position.set(
          wx + fwdX * (-0.04 * l),
          wy + fwdY * (-0.04 * l),
          wz + (v.isBus ? 0.72 : 0.75) * h,
        )
        dummy.scale.set(w * 0.98, l * (v.isBus ? 0.94 : 0.66), h)
        dummy.updateMatrix()
        cabinInst.setMatrixAt(visibleCount, dummy.matrix)

        // Headlights at front (+0.5 * l) & taillights at rear (-0.5 * l)
        dummy.position.set(wx + fwdX * (0.502 * l), wy + fwdY * (0.502 * l), wz + 0.32 * h)
        dummy.scale.set(w, l, h)
        dummy.updateMatrix()
        headInst.setMatrixAt(visibleCount, dummy.matrix)

        dummy.position.set(wx - fwdX * (0.502 * l), wy - fwdY * (0.502 * l), wz + 0.34 * h)
        dummy.scale.set(w, l, h)
        dummy.updateMatrix()
        tailInst.setMatrixAt(visibleCount, dummy.matrix)

        visibleCount++
      }
    }

    bodyInst.count = visibleCount
    cabinInst.count = visibleCount
    headInst.count = visibleCount
    tailInst.count = visibleCount
    if (visibleCount > 0) {
      bodyInst.instanceMatrix.needsUpdate = true
      if (bodyInst.instanceColor) bodyInst.instanceColor.needsUpdate = true
      cabinInst.instanceMatrix.needsUpdate = true
      headInst.instanceMatrix.needsUpdate = true
      tailInst.instanceMatrix.needsUpdate = true
    }
  }

  const dispose = () => {
    bodyInst?.dispose()
    cabinInst?.dispose()
    headInst?.dispose()
    tailInst?.dispose()
    bodyInst = undefined
    cabinInst = undefined
    headInst = undefined
    tailInst = undefined
    group.clear()
  }

  return { group, addCorridor, addRoadDeck, finalize, update, dispose }
}
