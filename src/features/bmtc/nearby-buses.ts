import { geoDistanceMeters } from '../../core/tracking.ts'
import type { Vehicle } from '../../types.ts'
import { createBusMotionEngine, type BusMotionEngine } from './bus-motion.ts'
import type { BusRoads } from './bus-roads.ts'

type Place = { lat: number; lon: number }

/** Two buses reported at one spot would be drawn inside each other. */
const MIN_GAP_METERS = 15
const POLL_MS = 20_000
/** Reports older than this say little about where a bus is now. */
const MAX_AGE_SEC = 240
/** Buses this close get the road shapes of their route, so that they drive around corners. */
const ROADS_WITHIN_METERS = 1_500

/** The live buses around a place, nearest first, leaving out those on top of another. */
export function nearestBuses(
  vehicles: readonly Vehicle[],
  motion: Pick<BusMotionEngine, 'poseAt'>,
  place: Place,
  options: { radius: number; most: number; nowMs: number; except?: string },
): Vehicle[] {
  const { radius, most, nowMs, except } = options
  const near: { vehicle: Vehicle; pose: Place; distance: number }[] = []
  for (const vehicle of vehicles) {
    if (vehicle.id === except) continue
    const pose = motion.poseAt(vehicle.id, nowMs)
    const distance = pose ? geoDistanceMeters(pose, place) : Infinity
    if (pose && distance <= radius) near.push({ vehicle, pose, distance })
  }
  near.sort((a, b) => a.distance - b.distance)
  const kept: typeof near = []
  for (const bus of near) {
    if (kept.length >= most) break
    if (except !== undefined && bus.distance < MIN_GAP_METERS) continue
    if (kept.some(({ pose }) => geoDistanceMeters(pose, bus.pose) < MIN_GAP_METERS)) continue
    kept.push(bus)
  }
  return kept.map(({ vehicle }) => vehicle)
}

export type LiveBusFollower = {
  motion: BusMotionEngine
  vehicles: () => readonly Vehicle[]
  /** Fetches the roads of the buses around this place. */
  lookAround: (place: Place, nowMs: number) => void
  stop: () => void
}

/**
 * Follows the live bus positions while the Metro ride shows them. It keeps to itself: the BMTC
 * mode's own feed, history and error messages are not touched.
 */
export function followLiveBuses(options: {
  load: (signal: AbortSignal) => Promise<{ vehicles: Vehicle[] }>
  /** Asked anew each time: the bus routes may still be loading when the ride starts. */
  roads: () => BusRoads
}): LiveBusFollower {
  const { load, roads } = options
  const motion = createBusMotionEngine({
    roadOf: (...bus) => roads().roadOf(...bus),
    budgetMs: 2,
  })
  const controller = new AbortController()
  let vehicles: readonly Vehicle[] = []

  const poll = async () => {
    if (document.visibilityState !== 'visible') return
    try {
      const result = await load(controller.signal)
      if (controller.signal.aborted) return
      const now = Date.now() / 1000
      vehicles = result.vehicles.filter(
        ({ timestamp }) => now - timestamp <= MAX_AGE_SEC && timestamp <= now + 60,
      )
      motion.update(vehicles, performance.now())
    } catch {
      // The ride goes on without buses until a later poll succeeds
    }
  }
  void poll()
  const timer = window.setInterval(() => void poll(), POLL_MS)

  return {
    motion,
    vehicles: () => vehicles,
    lookAround(place, nowMs) {
      const near = nearestBuses(vehicles, motion, place, {
        radius: ROADS_WITHIN_METERS,
        most: 40,
        nowMs,
      })
      roads().request(new Set(near.map(({ routeId }) => routeId)), () => {
        if (!controller.signal.aborted)
          motion.replan(
            performance.now(),
            near.map(({ id }) => id),
          )
      })
    },
    stop() {
      window.clearInterval(timer)
      controller.abort()
      vehicles = []
    },
  }
}
