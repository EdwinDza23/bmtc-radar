import type { MetroMotionSpec } from './metro-line-profiles.ts'

/**
 * Train movement between two stops: accelerate, cruise, brake, stand at the platform.
 *
 * Distances refer to the middle of the train. The cruise speed is solved so that the run ends
 * exactly on the timetable; the result is a simulation, not a measured or signalled speed.
 */
const GRID_METERS = 10
const SAMPLE_SEC = 0.5
/** Half the baseline used to read a curve radius off the mapped route. */
const CURVE_BASE_METERS = 60
/** Sideways acceleration passengers may feel plus what track cant takes up (assumed). */
const CURVE_ACCEL_MPS2 = 1.0
/** Above this speed traction is power-limited, so acceleration fades (assumed). */
const FULL_TRACTION_MPS = 10
/** Shortest station stop worth keeping when the timetable is tight. */
const SHORTEST_DWELL_SEC = 15
/** Middle of the train to its end plus a small margin, for limits that hold for its full length. */
const HALF_TRAIN_METERS = 63 + 15
const PLATFORM_APPROACH_METERS = 130

export type MetroSegmentRun = {
  durationSec: number
  /** Part of `durationSec` spent standing at the first station. */
  dwellSec: number
  peakSpeedKmh: number
  /** False when the timetable is only reachable by easing the estimated curve and platform limits. */
  withinLimits: boolean
  sampleAt: (elapsedSec: number) => { distMeters: number; speedKmh: number }
}

/** Speed limit in m/s every GRID_METERS along a track, read from its curves. */
export function buildTrackSpeedLimits(
  coords: readonly [number, number][],
  cumDistMeters: readonly number[],
  motion: MetroMotionSpec,
): Float64Array {
  const total = cumDistMeters.at(-1) ?? 0
  const count = Math.ceil(total / GRID_METERS) + 1
  const mLat = 111_320
  const mLon = mLat * Math.cos(((coords[0]?.[1] ?? 0) * Math.PI) / 180)
  const xs = new Float64Array(count)
  const ys = new Float64Array(count)
  let seg = 0
  for (let i = 0; i < count; i++) {
    const d = Math.min(total, i * GRID_METERS)
    while (seg < coords.length - 2 && cumDistMeters[seg + 1]! < d) seg++
    const a = coords[seg]!
    const b = coords[seg + 1] ?? a
    const len = (cumDistMeters[seg + 1] ?? d) - cumDistMeters[seg]!
    const t = len > 0 ? (d - cumDistMeters[seg]!) / len : 0
    xs[i] = (a[0] + (b[0] - a[0]) * t) * mLon
    ys[i] = (a[1] + (b[1] - a[1]) * t) * mLat
  }

  const max = motion.maxSpeedKmh / 3.6
  const min = Math.min(max, motion.minCurveKmh / 3.6)
  const reach = CURVE_BASE_METERS / GRID_METERS
  const atPoint = new Float64Array(count).fill(max)
  for (let i = reach; i < count - reach; i++) {
    const ax = xs[i]! - xs[i - reach]!
    const ay = ys[i]! - ys[i - reach]!
    const bx = xs[i + reach]! - xs[i]!
    const by = ys[i + reach]! - ys[i]!
    const turn = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by))
    if (turn < 1e-3) continue
    const radius = CURVE_BASE_METERS / turn
    atPoint[i] = Math.max(min, Math.min(max, Math.sqrt(CURVE_ACCEL_MPS2 * radius)))
  }

  // The limit applies until the whole train has cleared the curve
  const span = Math.ceil(HALF_TRAIN_METERS / GRID_METERS)
  return atPoint.map((_, i) => {
    let limit = max
    for (let k = Math.max(0, i - span); k <= Math.min(count - 1, i + span); k++) {
      limit = Math.min(limit, atPoint[k]!)
    }
    return limit
  })
}

export function planSegmentRun(params: {
  lengthMeters: number
  durationSec: number
  motion: MetroMotionSpec
  /** Output of `buildTrackSpeedLimits` and where on that track the segment starts. */
  limits?: Float64Array
  startMeters?: number
  /** Stand at the first station before leaving (the timetable has no dwell of its own). */
  dwell?: boolean
}): MetroSegmentRun {
  const { lengthMeters, durationSec, motion, limits, startMeters = 0, dwell = false } = params
  if (lengthMeters <= 0 || durationSec <= 0) {
    return {
      durationSec,
      dwellSec: Math.max(0, durationSec),
      peakSpeedKmh: 0,
      withinLimits: true,
      sampleAt: () => ({ distMeters: 0, speedKmh: 0 }),
    }
  }

  const steps = Math.max(8, Math.ceil(lengthMeters / GRID_METERS))
  const ds = lengthMeters / steps
  const max = motion.maxSpeedKmh / 3.6
  const caps = new Float64Array(steps + 1)
  const setCaps = (easing: number) => {
    for (let k = 0; k <= steps; k++) {
      const at = (startMeters + k * ds) / GRID_METERS
      const last = (limits?.length ?? 1) - 1
      let cap = limits
        ? Math.min(limits[Math.min(last, Math.floor(at))]!, limits[Math.min(last, Math.ceil(at))]!)
        : max
      if (motion.platformEntryKmh && lengthMeters - k * ds <= PLATFORM_APPROACH_METERS) {
        cap = Math.min(cap, motion.platformEntryKmh / 3.6)
      }
      caps[k] = Math.min(max, cap * easing)
    }
  }
  setCaps(1)

  const speeds = new Float64Array(steps + 1)
  const times = new Float64Array(steps + 1)
  /** Fastest run under `cruise`; fills `speeds` and `times` and returns the running time. */
  const solve = (cruise: number): number => {
    speeds[0] = 0
    for (let k = 0; k < steps; k++) {
      const v = speeds[k]!
      const accel =
        v <= FULL_TRACTION_MPS ? motion.accelMps2 : (motion.accelMps2 * FULL_TRACTION_MPS) / v
      speeds[k + 1] = Math.min(cruise, caps[k + 1]!, Math.sqrt(v * v + 2 * accel * ds))
    }
    speeds[steps] = 0
    for (let k = steps - 1; k > 0; k--) {
      const v = speeds[k + 1]!
      speeds[k] = Math.min(speeds[k]!, Math.sqrt(v * v + 2 * motion.brakeMps2 * ds))
    }
    for (let k = 0; k < steps; k++) {
      times[k + 1] = times[k]! + (2 * ds) / (speeds[k]! + speeds[k + 1]!)
    }
    return times[steps]!
  }

  // Averaging speed over this window limits jerk and lengthens the run by exactly the window
  const easeSec = Math.min(motion.accelMps2 / motion.jerkMps3, durationSec / 4)
  let fastest = solve(max) + easeSec
  // The timetable is published and the curve limits are estimates, so the estimates give way;
  // the line's top speed never does
  const neededSec = durationSec - (dwell ? SHORTEST_DWELL_SEC : 0)
  let easing = 1
  while (fastest > neededSec && easing < 2.5) {
    easing *= 1.05
    setCaps(easing)
    fastest = solve(max) + easeSec
  }
  const spare = durationSec - fastest
  const dwellSec = dwell ? Math.max(0, Math.min(motion.dwellSec, spare)) : 0
  const runSec = durationSec - dwellSec
  if (runSec >= fastest) {
    let lo = 0.2
    let hi = max
    for (let i = 0; i < 36; i++) {
      const mid = (lo + hi) / 2
      if (solve(mid) + easeSec > runSec) lo = mid
      else hi = mid
    }
    solve(hi)
  }
  const plannedSec = times[steps]! + easeSec
  // 1 unless the timetable is faster than the limits allow, or slower than walking pace
  const pace = plannedSec / runSec

  let cursor = 0
  const rawDistanceAt = (t: number): number => {
    if (t <= 0) return 0
    if (t >= times[steps]!) return lengthMeters
    while (cursor > 0 && times[cursor]! > t) cursor--
    while (times[cursor + 1]! < t) cursor++
    const dt = t - times[cursor]!
    const span = times[cursor + 1]! - times[cursor]!
    const accel = (speeds[cursor + 1]! - speeds[cursor]!) / span
    return cursor * ds + speeds[cursor]! * dt + 0.5 * accel * dt * dt
  }
  const samples = Math.max(2, Math.ceil(plannedSec / SAMPLE_SEC))
  const dt = plannedSec / samples
  const v = new Float32Array(samples + 1)
  const s = new Float64Array(samples + 1)
  let peak = 0
  for (let j = 1; j <= samples; j++) {
    const t = j * dt
    v[j] = j === samples ? 0 : (rawDistanceAt(t) - rawDistanceAt(t - easeSec)) / easeSec
    s[j] = s[j - 1]! + ((v[j - 1]! + v[j]!) / 2) * dt
    peak = Math.max(peak, v[j]!)
  }
  const fit = lengthMeters / s[samples]!

  return {
    durationSec,
    dwellSec,
    peakSpeedKmh: peak * pace * fit * 3.6,
    withinLimits: easing === 1 && pace <= 1.001,
    sampleAt: (elapsedSec) => {
      const t = (elapsedSec - dwellSec) * pace
      if (t <= 0) return { distMeters: 0, speedKmh: 0 }
      if (t >= plannedSec) return { distMeters: lengthMeters, speedKmh: 0 }
      const j = Math.min(samples - 1, Math.floor(t / dt))
      const u = t - j * dt
      const speed = v[j]! + ((v[j + 1]! - v[j]!) * u) / dt
      return {
        distMeters: Math.min(lengthMeters, (s[j]! + ((v[j]! + speed) / 2) * u) * fit),
        speedKmh: speed * fit * pace * 3.6,
      }
    },
  }
}

/** Plans each station-to-station run of one directional track once and reuses it every frame. */
export function createTrackRuns(track: {
  coords: readonly [number, number][]
  cumDistMeters: readonly number[]
  stationDistMeters: readonly number[]
  motion: MetroMotionSpec
}): (segmentIndex: number, durationSec: number, dwell: boolean) => MetroSegmentRun {
  const runs = new Map<string, MetroSegmentRun>()
  let limits: Float64Array | undefined
  return (segmentIndex, durationSec, dwell) => {
    const key = `${segmentIndex}:${durationSec}:${dwell}`
    let run = runs.get(key)
    if (!run) {
      limits ??= buildTrackSpeedLimits(track.coords, track.cumDistMeters, track.motion)
      const start = track.stationDistMeters[segmentIndex] ?? 0
      run = planSegmentRun({
        lengthMeters: (track.stationDistMeters[segmentIndex + 1] ?? start) - start,
        durationSec,
        motion: track.motion,
        limits,
        startMeters: start,
        dwell,
      })
      runs.set(key, run)
    }
    return run
  }
}
