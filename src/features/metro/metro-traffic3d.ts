import type { MercatorCoordinate } from 'maplibre-gl'
import type { FleetVehicle } from '../city/city-fleet3d.ts'
import { VEHICLES, type VehicleKind } from '../city/vehicles/vehicle-types.ts'
import type { TrackElevationSampler } from './metro-elevation.ts'
import type { TrackFrameSampler } from './metro-environment3d.ts'

type LaneSample = { x: number; y: number; z: number; dx: number; dy: number; pitch: number }

type Lane = {
  anchor: MercatorCoordinate
  metres: number
  samples: LaneSample[]
  /** Metres from the start of the lane at each sample. */
  along: number[]
  length: number
  speedMps: number
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
  vehicles: { kind: VehicleKind; paint: number; start: number; sway: number; aside: number }[]
}

/** Traffic on the road decks that the Metro's own viaducts carry, which the city map lies below. */
export type DeckTraffic = {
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
  }) => void
  /** Hands every vehicle near the frame's origin to `add`, in the frame's coordinates. */
  draw: (
    add: (vehicle: FleetVehicle) => void,
    frameOrigin: MercatorCoordinate,
    frameMetres: number,
    timeSec: number,
  ) => void
}

const STEP_M = 12
const VISIBLE_M = 620
const DECK_MIX: VehicleKind[] = [
  'motorcycle',
  'hatchback',
  'scooter',
  'suv',
  'motorcycle',
  'sedan',
  'auto',
  'hatchback',
  'minitruck',
  'scooter',
  'van',
  'sedan',
  'truck',
  'motorcycle',
  'hatchback',
  'coach',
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

export function createDeckTraffic(params: { compact: boolean }): DeckTraffic {
  const { compact } = params
  const lanes: Lane[] = []

  /** `right` is the lane's distance right of the deck's middle; traffic keeps left. */
  const addLane = (
    deck: { anchor: MercatorCoordinate; metres: number; sampler: TrackFrameSampler },
    distances: readonly number[],
    zAt: (distance: number) => number,
    right: number,
    direction: 1 | -1,
    speedMps: number,
  ) => {
    const samples = distances.map((d): LaneSample => {
      const at = deck.sampler.sampleAt(d)
      const slope = (zAt(d + 6) - zAt(d - 6)) / 12
      return {
        x: at.x + at.nx * right,
        y: at.y + at.ny * right,
        z: zAt(d),
        dx: at.dx * direction,
        dy: at.dy * direction,
        pitch: Math.atan(slope) * direction,
      }
    })
    if (direction < 0) samples.reverse()
    const along = [0]
    for (let i = 1; i < samples.length; i++) {
      const [a, b] = [samples[i - 1]!, samples[i]!]
      along.push(along[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y))
    }
    const length = along.at(-1)!
    if (length < 60) return
    const random = seededRand(
      Math.round((deck.anchor.x + deck.anchor.y) * 1e6) + Math.round(right * 41 + length),
    )
    const spacing = compact ? 58 : 34
    const count = Math.max(1, Math.floor(length / spacing))
    lanes.push({
      anchor: deck.anchor,
      metres: deck.metres,
      samples,
      along,
      length,
      speedMps,
      bounds: {
        minX: Math.min(...samples.map((s) => s.x)),
        maxX: Math.max(...samples.map((s) => s.x)),
        minY: Math.min(...samples.map((s) => s.y)),
        maxY: Math.max(...samples.map((s) => s.y)),
      },
      vehicles: Array.from({ length: count }, (_, i) => {
        const kind = DECK_MIX[Math.floor(random() * DECK_MIX.length)]!
        const { paints } = VEHICLES[kind]
        const isNarrow = kind === 'motorcycle' || kind === 'scooter'
        return {
          kind,
          paint: paints[Math.floor(random() * paints.length)]!,
          // Room for the longest vehicle and its sway, whoever drives behind
          start: ((i + random() * 0.35) * length) / count,
          sway: random() * Math.PI * 2,
          aside: isNarrow ? (random() - 0.5) * 1.6 : (random() - 0.5) * 0.3,
        }
      }),
    })
  }

  return {
    addCorridor({ anchor, metres, sampler, elevSampler }) {
      const zAt = (d: number) =>
        elevSampler.sampleAt(Math.max(0, Math.min(sampler.totalLength, d))).roadFlyoverZ ?? 0
      let span: number[] = []
      const flush = () => {
        if (span.length >= 3) {
          for (const right of [2.8, 5.8]) {
            addLane({ anchor, metres, sampler }, span, zAt, -right, 1, right > 4 ? 12 : 14.5)
            addLane({ anchor, metres, sampler }, span, zAt, right, -1, right > 4 ? 12 : 14.5)
          }
        }
        span = []
      }
      for (let d = 0; d <= sampler.totalLength; d += STEP_M) {
        if (zAt(d) > 0.25) span.push(d)
        else flush()
      }
      flush()
    },
    addRoadDeck({ anchor, metres, sampler, zAtDist, widthMeters, role }) {
      // Streets on the ground belong to the city's own traffic
      if (role === 'ground_arterial' || sampler.totalLength < 60) return
      const distances: number[] = []
      for (let d = 0; d <= sampler.totalLength; d += STEP_M) distances.push(d)
      const zAt = (d: number) => zAtDist(Math.max(0, Math.min(sampler.totalLength, d)))
      const deck = { anchor, metres, sampler }
      if (widthMeters >= 14) {
        addLane(deck, distances, zAt, -widthMeters * 0.24, 1, 13)
        addLane(deck, distances, zAt, widthMeters * 0.24, -1, 13)
      } else {
        addLane(deck, distances, zAt, 0, 1, 11)
      }
    },
    draw(add, frameOrigin, frameMetres, timeSec) {
      for (const lane of lanes) {
        const scale = lane.metres / frameMetres
        const left = (lane.anchor.x - frameOrigin.x) / frameMetres
        const bottom = (frameOrigin.y - lane.anchor.y) / frameMetres
        const { minX, maxX, minY, maxY } = lane.bounds
        const nearX = Math.max(left + minX * scale, Math.min(0, left + maxX * scale))
        const nearY = Math.max(bottom + minY * scale, Math.min(0, bottom + maxY * scale))
        if (Math.hypot(nearX, nearY) > VISIBLE_M) continue
        for (const { kind, paint, start, sway, aside } of lane.vehicles) {
          // Everybody keeps the lane's speed and drifts a little, so that nobody drives through another
          const driven = timeSec * lane.speedMps + 3.5 * Math.sin(timeSec * 0.11 + sway)
          const at = (((start + driven) % lane.length) + lane.length) % lane.length
          let low = 0
          let high = lane.along.length - 2
          while (low < high) {
            const middle = (low + high + 1) >> 1
            if (lane.along[middle]! <= at) low = middle
            else high = middle - 1
          }
          const a = lane.samples[low]!
          const b = lane.samples[low + 1]!
          const t = (at - lane.along[low]!) / (lane.along[low + 1]! - lane.along[low]!)
          const mix = (k: keyof LaneSample) => a[k] + (b[k] - a[k]) * t
          const turn = Math.hypot(mix('dx'), mix('dy')) || 1
          const dx = mix('dx') / turn
          const dy = mix('dy') / turn
          const x = left + (mix('x') - dy * aside) * scale
          const y = bottom + (mix('y') + dx * aside) * scale
          if (Math.hypot(x, y) > VISIBLE_M) continue
          add({
            kind,
            paint,
            x,
            y,
            z: mix('z') * scale,
            dx,
            dy,
            pitch: mix('pitch'),
            rolled: driven,
            steer: 0,
            braking: 0,
          })
        }
      }
    },
  }
}
