import type { Vehicle } from '../../types.ts'
import {
  headingDifference,
  headingOf,
  projectToRoad,
  sampleRoad,
  toLatLon,
  toMapPoint,
  type MapPoint,
  type RoadPath,
} from './bus-road-path.ts'

export type BusPose = {
  lat: number
  lon: number
  bearing: number
  /** Speed of the drawn bus, estimated from its GPS positions. */
  speedMps: number
}

/** GPS wanders by a few metres while a bus stands still. */
const GPS_NOISE_METERS = 7
/** A bus further than this from the route's road is not on it (diversion, depot, wrong route). */
const ON_ROAD_METERS = 55
/** Faster than any city bus: a jump in the data, not a drive. */
const MAX_SPEED_MPS = 27
/** Slowest pace worth drawing; a bus with less to cover drives, then waits, as at a stop. */
const SLOW_MPS = 2.5
/** Fastest pace a bus keeps while its next position is late. */
const CRUISE_MPS = 8.5
const MIN_GLIDE_SEC = 4
/**
 * The feed moves a bus about every 66 s (median). A drive takes as long as the bus's own reports
 * are apart, up to this, so one drive joins up with the next.
 */
const FIX_GAP_SEC = 66
const MIN_FIX_GAP_SEC = 15
/** A bus drawn behind its position catches up at this average pace, or a little over its own. */
const CATCH_UP_MPS = 9
/** How quickly a bus eases to rest when its next position is late. */
const COAST_SEC = 3.5
const TURN_SEC = 1.4
const FORGET_AFTER_MS = 240_000
/** After a gap this long (hidden tab, lost feed) a bus appears where it is instead of racing there. */
const STALE_AFTER_MS = 90_000

/** One drive from where the bus is drawn to its latest GPS position. */
type Drive = {
  startMs: number
  seconds: number
  meters: number
  startSpeed: number
  endSpeed: number
  /** Ends the coast after the drive; 0 stops exactly at the target. */
  coastSec: number
  startHeading: number
  /** Heading of a drive without a road. */
  heading: number
  origin: MapPoint
  road?: { path: RoadPath; from: number; side: MapPoint; settleSec: number }
}

type BusState = {
  fix: MapPoint
  fixMs: number
  /** Expected time between two positions; undefined until two changes have been seen. */
  gapSec?: number
  /** Pace between its last two positions. */
  paceMps?: number
  heading?: number
  drive: Drive
  seenMs: number
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

/** Distance covered and speed `t` seconds into a drive. Never moves backwards, never jumps. */
function progressOf(drive: Drive, t: number): { meters: number; speed: number } {
  const { seconds, meters, startSpeed, endSpeed, coastSec } = drive
  if (t >= seconds) {
    if (coastSec <= 0) return { meters, speed: 0 }
    const left = Math.exp(-(t - seconds) / coastSec)
    return { meters: meters + endSpeed * coastSec * (1 - left), speed: endSpeed * left }
  }
  const h = Math.max(0, t) / seconds
  const h2 = h * h
  const h3 = h2 * h
  return {
    meters:
      meters * (3 * h2 - 2 * h3) +
      startSpeed * seconds * (h3 - 2 * h2 + h) +
      endSpeed * seconds * (h3 - h2),
    speed: Math.max(
      0,
      (meters * (6 * h - 6 * h2)) / seconds +
        startSpeed * (3 * h2 - 4 * h + 1) +
        endSpeed * (3 * h2 - 2 * h),
    ),
  }
}

function poseOf(drive: Drive, nowMs: number): MapPoint & { heading: number; speed: number } {
  const t = Math.max(0, (nowMs - drive.startMs) / 1000)
  const { meters, speed } = progressOf(drive, t)
  let { x, y } = drive.origin
  let heading = drive.heading
  if (drive.road) {
    const { path, from, side, settleSec } = drive.road
    const place = sampleRoad(path, from + meters)
    const off = 1 - smoothstep(t / settleSec)
    x = place.x + side.x * off
    y = place.y + side.y * off
    heading = place.heading
  } else {
    x += Math.sin((heading * Math.PI) / 180) * meters
    y += Math.cos((heading * Math.PI) / 180) * meters
  }
  const turn = ((((heading - drive.startHeading) % 360) + 540) % 360) - 180
  return {
    x,
    y,
    heading: (drive.startHeading + turn * smoothstep(t / TURN_SEC) + 360) % 360,
    speed,
  }
}

function standing(point: MapPoint, heading: number, nowMs: number): Drive {
  return {
    startMs: nowMs,
    seconds: 1,
    meters: 0,
    startSpeed: 0,
    endSpeed: 0,
    coastSec: 0,
    startHeading: heading,
    heading,
    origin: point,
  }
}

/** Fits a drive of `meters` to a start speed, so that the bus never has to overshoot or reverse. */
function planPace(
  meters: number,
  startSpeed: number,
  seconds: number,
): Pick<Drive, 'meters' | 'seconds' | 'startSpeed' | 'endSpeed'> {
  if (meters < Math.max(1.5, startSpeed)) {
    // Already there, or too close to stop in time: brake over a short, natural distance
    return startSpeed < 0.3
      ? { meters: Math.max(0, meters), seconds: 2, startSpeed: 0, endSpeed: 0 }
      : { meters: startSpeed, seconds: 3, startSpeed, endSpeed: 0 }
  }
  // Above three times the average speed the curve would run past its end and come back
  const allowed = startSpeed > 0 ? Math.min(seconds, (3 * meters) / startSpeed) : seconds
  const average = meters / allowed
  return {
    meters,
    seconds: allowed,
    startSpeed,
    endSpeed: allowed < seconds ? 0 : Math.min(average, CRUISE_MPS),
  }
}

export type BusMotionEngine = {
  /**
   * Takes the latest positions. `stepSec` is set during history playback, where every position is
   * already interpolated and arrives at that interval.
   */
  update: (vehicles: readonly Vehicle[], nowMs: number, stepSec?: number) => void
  /** Moves known buses onto their roads, `first` ones first; used when road shapes finish loading. */
  replan: (nowMs: number, first?: Iterable<string>) => void
  /** Continues work that did not fit in the budget; call it every frame. */
  settle: (nowMs: number) => void
  poseAt: (vehicleId: string, nowMs: number) => BusPose | undefined
}

/**
 * Turns sparse GPS positions into continuous driving. The feed gives a bus a new position only now
 * and then, so each bus is drawn driving to its latest one along its road, at a steady pace and
 * without a single jump in position or speed.
 */
export function createBusMotionEngine(options: {
  roadOf?: (
    vehicle: Pick<Vehicle, 'id' | 'routeId'>,
    at: MapPoint,
    heading?: number,
  ) => RoadPath | undefined
  /** Finding roads for a whole city takes a while; stop after this long and let `settle` go on. */
  budgetMs?: number
}): BusMotionEngine {
  const buses = new Map<string, BusState>()
  const vehiclesById = new Map<string, Vehicle>()
  const reports = new Map<string, { vehicle: Vehicle; stepSec?: number }>()
  const roadless = new Set<string>()

  const planDrive = (
    vehicle: Vehicle,
    fix: MapPoint,
    fixHeading: number | undefined,
    current: ReturnType<typeof poseOf> | undefined,
    seconds: number | undefined,
    nowMs: number,
    { gapSec = FIX_GAP_SEC, paceMps = 0 }: Pick<BusState, 'gapSec' | 'paceMps'> = {},
  ): Drive => {
    const path = options.roadOf?.(vehicle, fix, fixHeading)
    const end = path && projectToRoad(path, fix, { heading: fixHeading })
    const onRoad = path && end && end.distance <= ON_ROAD_METERS ? { path, end } : undefined

    if (!current) {
      if (!onRoad) return standing(fix, fixHeading ?? 0, nowMs)
      const place = sampleRoad(onRoad.path, onRoad.end.along)
      return {
        ...standing(place, place.heading, nowMs),
        road: {
          path: onRoad.path,
          from: onRoad.end.along,
          side: { x: 0, y: 0 },
          settleSec: 1,
        },
      }
    }

    const straight = Math.hypot(fix.x - current.x, fix.y - current.y)
    const catchUpMps = Math.max(CATCH_UP_MPS, paceMps * 1.2)
    const paceFor = (meters: number) =>
      seconds ??
      Math.max(
        MIN_GLIDE_SEC,
        Math.min(gapSec, meters / SLOW_MPS),
        Math.min(FIX_GAP_SEC, meters / catchUpMps),
      )
    const shared = {
      startMs: nowMs,
      startHeading: current.heading,
      coastSec: seconds === undefined ? COAST_SEC : 0.4,
      origin: { x: current.x, y: current.y },
    }

    if (onRoad) {
      // Look for the bus on the stretch leading up to its new position
      const start = projectToRoad(onRoad.path, current, {
        heading: current.heading,
        from: onRoad.end.along - straight * 2.5 - 120,
        to: onRoad.end.along + 120,
      })
      if (start && start.distance <= Math.max(ON_ROAD_METERS, straight * 0.5)) {
        const place = sampleRoad(onRoad.path, start.along)
        const side = { x: current.x - place.x, y: current.y - place.y }
        // A position behind the drawn bus means it is moving slowly, so it waits instead
        const meters = Math.max(0, onRoad.end.along - start.along)
        return {
          ...shared,
          ...planPace(meters, current.speed, paceFor(meters)),
          heading: place.heading,
          road: {
            path: onRoad.path,
            from: start.along,
            side,
            settleSec: Math.max(2.5, Math.hypot(side.x, side.y) / 5),
          },
        }
      }
    }

    const heading =
      straight > GPS_NOISE_METERS
        ? headingOf(fix.x - current.x, fix.y - current.y)
        : (fixHeading ?? current.heading)
    // Without a road there is no "behind" to wait for except turning on the spot; stay put instead
    const reverses = straight < 60 && headingDifference(heading, current.heading) > 120
    const meters = reverses || straight <= GPS_NOISE_METERS ? 0 : straight
    return {
      ...shared,
      ...planPace(meters, current.speed, paceFor(meters)),
      heading: meters === 0 ? current.heading : heading,
    }
  }

  const applyReport = (vehicle: Vehicle, nowMs: number, stepSec?: number) => {
    const fix = toMapPoint(vehicle.lat, vehicle.lon)
    const known = buses.get(vehicle.id)
    if (!known || nowMs - known.seenMs > STALE_AFTER_MS) {
      buses.set(vehicle.id, {
        fix,
        fixMs: nowMs,
        heading: vehicle.bearing,
        drive: planDrive(vehicle, fix, vehicle.bearing, undefined, stepSec, nowMs),
        seenMs: nowMs,
      })
      return
    }
    known.seenMs = nowMs
    const moved = Math.hypot(fix.x - known.fix.x, fix.y - known.fix.y)
    // Most reports repeat the previous position; only a new one starts a drive
    if (moved < 0.5) return
    const current = poseOf(known.drive, nowMs)
    const ahead = Math.hypot(fix.x - current.x, fix.y - current.y)
    const sinceFixSec = (nowMs - known.fixMs) / 1000
    if (known.paceMps !== undefined) {
      const gap = Math.max(MIN_FIX_GAP_SEC, Math.min(FIX_GAP_SEC, sinceFixSec))
      known.gapSec = known.gapSec === undefined ? gap : (known.gapSec + gap) / 2
    }
    // The first position may have been old when first seen, so assume the usual time for it
    known.paceMps =
      moved / (known.paceMps === undefined ? Math.max(FIX_GAP_SEC, sinceFixSec) : sinceFixSec)
    const elapsedSec = stepSec ?? Math.max(FIX_GAP_SEC, sinceFixSec)
    const jumped =
      stepSec === undefined ? moved / elapsedSec > MAX_SPEED_MPS || ahead > 2_500 : ahead > 500
    known.fix = fix
    known.fixMs = nowMs
    known.heading = vehicle.bearing
    known.drive = planDrive(
      vehicle,
      fix,
      vehicle.bearing,
      jumped ? undefined : current,
      stepSec,
      nowMs,
      known,
    )
  }

  const findRoad = (id: string, nowMs: number) => {
    const bus = buses.get(id)
    const vehicle = vehiclesById.get(id)
    if (!bus || !vehicle || bus.drive.road) return
    if (!options.roadOf?.(vehicle, bus.fix, bus.heading)) return
    const current = poseOf(bus.drive, nowMs)
    bus.drive = planDrive(vehicle, bus.fix, bus.heading, current, undefined, nowMs, bus)
  }

  const settle = (nowMs: number) => {
    const until = performance.now() + (options.budgetMs ?? Infinity)
    for (const [id, { vehicle, stepSec }] of reports) {
      reports.delete(id)
      applyReport(vehicle, nowMs, stepSec)
      if (performance.now() >= until) return
    }
    for (const id of roadless) {
      roadless.delete(id)
      findRoad(id, nowMs)
      if (performance.now() >= until) return
    }
  }

  return {
    update(vehicles, nowMs, stepSec) {
      for (const vehicle of vehicles) {
        vehiclesById.set(vehicle.id, vehicle)
        reports.set(vehicle.id, { vehicle, stepSec })
      }
      settle(nowMs)
      for (const [id, bus] of buses) {
        if (reports.has(id) || nowMs - bus.seenMs <= FORGET_AFTER_MS) continue
        buses.delete(id)
        vehiclesById.delete(id)
      }
    },
    replan(nowMs, first = []) {
      const waiting = [...roadless]
      roadless.clear()
      for (const id of [...first, ...waiting, ...buses.keys()]) roadless.add(id)
      settle(nowMs)
    },
    settle,
    poseAt(vehicleId, nowMs) {
      const bus = buses.get(vehicleId)
      if (!bus) return undefined
      const { x, y, heading, speed } = poseOf(bus.drive, nowMs)
      return { ...toLatLon(x, y), bearing: heading, speedMps: speed }
    },
  }
}
