import { decodePolyline } from '../../core/polyline.ts'
import {
  buildLineDoubleTrackPair,
  buildLineTerminalLayouts,
  cleanMetroGeoCenterline,
  METRO_TRACK_HALF_SPACING_METERS,
  offsetGeoPolyline,
  type MetroDoubleTrackPair,
  type MetroLineTerminalLayouts,
  type MetroTerminalTrackLayout,
} from './metro-track-geometry.ts'
import type { MetroInfrastructureSnapshot } from './metro-infrastructure.types.ts'
import type {
  MetroFeedDiagnostic,
  MetroLiveTrainRecord,
  MetroTrainConsistCarPose,
  MetroTrainFeedProvider,
  MetroTrainFeedResult,
  MetroTrainReversalPhase,
  MetroTrainTrackRole,
} from './metro-live.ts'
import { loadMetroInfrastructure, loadMetroNetwork, loadMetroSchedules, loadMetroShapes } from './metro-network.ts'
import { getMetroCarOffsets, getMetroMotionSpec } from './metro-line-profiles.ts'
import { createTrackRuns, planSegmentRun, type MetroSegmentRun } from './metro-motion.ts'
import { getActiveMetroServiceIds, getIstDateAndTimeSec } from './metro-routing.ts'
import {
  buildCumulativeDistances,
  nearestCoordIndexRange,
  sampleTrackPolyline,
} from './metro-tracking.ts'
import type {
  MetroFrequency,
  MetroNetworkSnapshot,
  MetroPattern,
  MetroScheduleSnapshot,
  MetroShapesMap,
  MetroStation,
  MetroTrip,
} from './metro.types.ts'

export type MetroScheduleProviderData = {
  network: MetroNetworkSnapshot
  schedules: MetroScheduleSnapshot
  shapes: MetroShapesMap
  infrastructure?: MetroInfrastructureSnapshot
}

export type MetroTerminalTimingConfig = {
  platformDwellSec: number
  crossoverOutSec: number
  reversingPauseSec: number
  crossoverInSec: number
  returnDwellSec: number
}

export type MetroScheduleProviderOptions = {
  /**
   * When true, simulates persistent cycling trainsets across continuous
   * GO -> terminal dwell -> crossover -> cab change -> RETURN -> ... cycles.
   * Defaults to false in `createMetroScheduleProvider` for raw single-trip compatibility;
   * enabled by default in `loadMetroScheduleProvider`.
   */
  enableTerminalReversal?: boolean
  terminalTiming?: Partial<MetroTerminalTimingConfig>
}

export const DEFAULT_METRO_TERMINAL_TIMING: MetroTerminalTimingConfig = {
  platformDwellSec: 25,
  crossoverOutSec: 38,
  reversingPauseSec: 8,
  crossoverInSec: 38,
  returnDwellSec: 25,
}

type CachedPatternTrack = {
  pattern: MetroPattern
  coords: [number, number][]
  cumDistMeters: number[]
  totalLengthMeters: number
  stationDistMeters: number[]
  runAt: ReturnType<typeof createTrackRuns>
}

/** Track kept on both sides of a terminal so every car of a stopped train lies on rails. */
const CONSIST_REACH_METERS = 80
const CROSSOVER_MAX_KMH = 30

type CachedCrossoverTrack = {
  layout: MetroTerminalTrackLayout
  outCoords: [number, number][]
  outCumDistMeters: number[]
  outTotalLengthMeters: number
  inCoords: [number, number][]
  inCumDistMeters: number[]
  inTotalLengthMeters: number
  /** Incoming track tail prepended to outCoords so trailing cars stay on curved approach rails. */
  outWithApproachCoords: [number, number][]
  outWithApproachCumDist: number[]
  outApproachOffsetMeters: number
  /** Outgoing track head appended to inCoords so lead cars stay straight on departure rails. */
  inWithPocketCoords: [number, number][]
  inWithPocketCumDist: number[]
  outRun: MetroSegmentRun
  inRun: MetroSegmentRun
  timing: MetroTerminalTimingConfig
  totalDurationSec: number
}

type CyclicLineServiceConfig = {
  lineId: string
  serviceId: string
  goTrack: CachedPatternTrack
  retTrack: CachedPatternTrack
  goStopTimes: ValidatedStopTimes
  retStopTimes: ValidatedStopTimes
  goTripId: string
  retTripId: string
  startCrossover: CachedCrossoverTrack
  endCrossover: CachedCrossoverTrack
  serviceStartSec: number
  serviceEndSec: number
  headwaySec: number
  trainCount: number
  spacingSec: number
  cycleDurationSec: number
}

const SECONDS_PER_DAY = 86_400
const SCHEDULE_PROVIDER_ID = 'metro-gtfs-schedule'

function previousGtfsDate(dateStr: string): string {
  const year = Number(dateStr.slice(0, 4))
  const month = Number(dateStr.slice(4, 6)) - 1
  const day = Number(dateStr.slice(6, 8))
  const prev = new Date(Date.UTC(year, month, day - 1))
  const y = String(prev.getUTCFullYear()).padStart(4, '0')
  const m = String(prev.getUTCMonth() + 1).padStart(2, '0')
  const d = String(prev.getUTCDate()).padStart(2, '0')
  return `${y}${m}${d}`
}

function buildPatternTrackCache(
  data: MetroScheduleProviderData,
  diagnostics: MetroFeedDiagnostic[],
): Map<string, CachedPatternTrack> {
  const stationsById = new Map<string, MetroStation>(
    data.network.stations.map((station) => [station.id, station]),
  )
  const doubleTrackPairsByLine = new Map<string, MetroDoubleTrackPair>()
  for (const line of data.network.lines) {
    const pair = buildLineDoubleTrackPair(line, data.shapes, { filletCurves: true })
    if (pair) doubleTrackPairsByLine.set(line.id, pair)
  }
  const cache = new Map<string, CachedPatternTrack>()

  for (const pattern of data.schedules.patterns) {
    if (!pattern.id || !pattern.lineId || pattern.stationIds.length < 2) {
      diagnostics.push({
        code: 'INVALID_PATTERN',
        message: `Pattern ${String(pattern.id)} has insufficient station data.`,
        patternId: pattern.id,
        shapeId: pattern.shapeId,
      })
      continue
    }

    const encoded = pattern.shapeId ? data.shapes[pattern.shapeId] : undefined
    if (!encoded) {
      diagnostics.push({
        code: 'INVALID_SHAPE',
        message: `Missing shape polyline "${pattern.shapeId}" for pattern "${pattern.id}".`,
        patternId: pattern.id,
        shapeId: pattern.shapeId,
      })
      continue
    }

    const pair = doubleTrackPairsByLine.get(pattern.lineId)
    let coords: [number, number][] = []
    if (pair) {
      const dirTrack = pattern.direction === '1' ? pair.returnTrack : pair.goTrack
      coords = dirTrack.coords
    } else {
      const decoded = decodePolyline(encoded)
      const fallbackRaw =
        decoded.length >= 2
          ? decoded
          : pattern.stationIds
              .map((sid) => stationsById.get(sid))
              .filter((s): s is MetroStation => Boolean(s))
              .map((s) => [s.lon, s.lat] as [number, number])
      const cleaned = cleanMetroGeoCenterline(fallbackRaw, { filletCurves: true })
      coords = offsetGeoPolyline(cleaned, -METRO_TRACK_HALF_SPACING_METERS)
    }

    if (coords.length < 2) {
      diagnostics.push({
        code: 'INVALID_SHAPE',
        message: `Shape polyline "${pattern.shapeId}" decoded to fewer than 2 points.`,
        patternId: pattern.id,
        shapeId: pattern.shapeId,
      })
      continue
    }

    const cumDistMeters = buildCumulativeDistances(coords)
    const totalLengthMeters = cumDistMeters[cumDistMeters.length - 1] ?? 0
    const stationDistMeters: number[] = []
    let searchFrom = 0
    let missingStation = false

    for (let i = 0; i < pattern.stationIds.length; i++) {
      if (i === 0) {
        stationDistMeters.push(0)
        continue
      }
      if (i === pattern.stationIds.length - 1) {
        stationDistMeters.push(totalLengthMeters)
        continue
      }
      const station = stationsById.get(pattern.stationIds[i]!)
      if (!station) {
        missingStation = true
        break
      }
      const matchedIdx = nearestCoordIndexRange(coords, [station.lon, station.lat], searchFrom)
      searchFrom = matchedIdx
      const dist = Math.max(stationDistMeters[i - 1] ?? 0, cumDistMeters[matchedIdx] ?? 0)
      stationDistMeters.push(dist)
    }

    if (missingStation || stationDistMeters.length !== pattern.stationIds.length) {
      diagnostics.push({
        code: 'INVALID_PATTERN',
        message: `Pattern "${pattern.id}" references a station missing from network.json.`,
        patternId: pattern.id,
        shapeId: pattern.shapeId,
      })
      continue
    }

    cache.set(pattern.id, {
      pattern,
      coords,
      cumDistMeters,
      totalLengthMeters,
      stationDistMeters,
      runAt: createTrackRuns({
        coords,
        cumDistMeters,
        stationDistMeters,
        motion: getMetroMotionSpec(pattern.lineId),
      }),
    })
  }

  return cache
}

type ValidatedStopTimes = {
  arrSec: number[]
  depSec: number[]
  startSec: number
  endSec: number
  durationSec: number
}

function validateTripStopTimes(trip: MetroTrip, expectedLength: number): ValidatedStopTimes | null {
  if (!Array.isArray(trip.times) || trip.times.length !== expectedLength || expectedLength < 2) {
    return null
  }
  const arrSec: number[] = []
  const depSec: number[] = []

  for (let i = 0; i < trip.times.length; i++) {
    const pair = trip.times[i]
    if (!pair) return null
    const rawArr = pair[0] ?? pair[1]
    const rawDep = pair[1] ?? pair[0]
    if (
      rawArr === null ||
      rawDep === null ||
      !Number.isFinite(rawArr) ||
      !Number.isFinite(rawDep)
    ) {
      return null
    }
    const prevDep = i > 0 ? depSec[i - 1]! : -Infinity
    const arr = Math.max(prevDep, rawArr)
    const dep = Math.max(arr, rawDep)
    arrSec.push(arr)
    depSec.push(dep)
  }

  const startSec = depSec[0]!
  const endSec = arrSec[arrSec.length - 1]!
  if (endSec <= startSec) return null

  return { arrSec, depSec, startSec, endSec, durationSec: endSec - startSec }
}

function computeTrainPositionOnTrack(params: {
  id: string
  trip: MetroTrip
  track: CachedPatternTrack
  stopTimes: ValidatedStopTimes
  timeShiftSec: number
  evalSec: number
  serviceDate: string
  observedAtMs: number
}): MetroLiveTrainRecord | null {
  const { id, trip, track, stopTimes, timeShiftSec, evalSec, serviceDate, observedAtMs } = params
  const tripStartSec = stopTimes.startSec + timeShiftSec
  const tripEndSec = stopTimes.endSec + timeShiftSec

  // Half-open interval [start, end)
  if (evalSec < tripStartSec || evalSec >= tripEndSec) {
    return null
  }

  const { stationIds } = track.pattern
  const lastIdx = stationIds.length - 1
  const templateEvalSec = evalSec - timeShiftSec

  let distMeters = 0
  let speedKmh = 0
  let status: MetroLiveTrainRecord['status'] = 'IN_PROGRESS'
  let currentStationId: string | undefined
  let previousStationId: string | undefined
  let nextStationId: string | undefined
  let nextStopDistanceMeters: number | undefined

  // Check if dwelling at a station or travelling between i and i + 1
  for (let i = 0; i <= lastIdx; i++) {
    const arr = stopTimes.arrSec[i]!
    const dep = stopTimes.depSec[i]!
    if (templateEvalSec >= arr && templateEvalSec < dep) {
      distMeters = track.stationDistMeters[i] ?? 0
      speedKmh = 0
      status = 'AT_STATION'
      currentStationId = stationIds[i]
      previousStationId = i > 0 ? stationIds[i - 1] : undefined
      nextStationId = i < lastIdx ? stationIds[i + 1] : undefined
      const nextDist = i < lastIdx ? (track.stationDistMeters[i + 1] ?? distMeters) : distMeters
      nextStopDistanceMeters = Math.max(0, nextDist - distMeters)
      break
    }

    if (i < lastIdx) {
      const nextArr = stopTimes.arrSec[i + 1]!
      if (templateEvalSec >= dep && templateEvalSec < nextArr) {
        const segStartDist = track.stationDistMeters[i] ?? 0
        const segEndDist = track.stationDistMeters[i + 1] ?? segStartDist
        // The feed has no dwell (arrival = departure), so the stop is taken out of the run that
        // follows; at the first station the terminal turnaround already provides one
        const run = track.runAt(i, nextArr - dep, i > 0 && arr === dep)
        const elapsedSec = templateEvalSec - dep
        const motion = run.sampleAt(elapsedSec)
        distMeters = segStartDist + motion.distMeters
        speedKmh = motion.speedKmh
        status = elapsedSec === 0 || elapsedSec < run.dwellSec ? 'AT_STATION' : 'IN_PROGRESS'
        currentStationId = stationIds[i]
        previousStationId = i > 0 ? stationIds[i - 1] : stationIds[i]
        nextStationId = stationIds[i + 1]
        nextStopDistanceMeters = Math.max(0, segEndDist - distMeters)
        break
      }
    }
  }

  const sampled = sampleTrackPolyline(track.coords, track.cumDistMeters, distMeters)
  const progressPercentage =
    track.totalLengthMeters > 0
      ? Number(
          Math.min(
            100,
            Math.max(0, (sampled.clampedMeters / track.totalLengthMeters) * 100),
          ).toFixed(1),
        )
      : 0

  return {
    id,
    tripId: trip.id,
    patternId: track.pattern.id,
    lineId: trip.lineId,
    direction: track.pattern.direction,
    headsign: track.pattern.headsign,
    shapeId: track.pattern.shapeId,
    serviceId: trip.serviceId,
    serviceDate,
    lat: sampled.lat,
    lon: sampled.lon,
    bearing: sampled.bearing,
    speedKmh: Number(speedKmh.toFixed(1)),
    status,
    currentStationId,
    previousStationId,
    nextStationId,
    nextStopDistanceMeters:
      nextStopDistanceMeters !== undefined ? Number(nextStopDistanceMeters.toFixed(1)) : undefined,
    trackDistMeters: Number(sampled.clampedMeters.toFixed(2)),
    progressPercentage,
    tripStartSec,
    tripEndSec,
    observedAtMs,
    isLiveSource: false,
    quality: 'estimated',
    trackingSource: 'ESTIMATED',
    sourceLabel: 'Scheduled / Estimated',
  }
}

function getActiveFrequencyDepartures(
  freq: MetroFrequency,
  durationSec: number,
  evalSec: number,
): number[] {
  if (
    !Number.isFinite(freq.startSec) ||
    !Number.isFinite(freq.endSec) ||
    !Number.isFinite(freq.headwaySecs) ||
    freq.headwaySecs <= 0 ||
    freq.endSec < freq.startSec
  ) {
    return []
  }

  // Only inspect slots k where departureSec <= evalSec && evalSec < departureSec + durationSec
  const earliestNeeded = evalSec - durationSec
  const firstK = Math.max(0, Math.floor((earliestNeeded - freq.startSec) / freq.headwaySecs))
  const departures: number[] = []

  for (let k = firstK; ; k++) {
    const depSec = freq.startSec + k * freq.headwaySecs
    if (depSec > freq.endSec || depSec > evalSec) break
    if (evalSec >= depSec && evalSec < depSec + durationSec) {
      departures.push(depSec)
    }
  }

  return departures
}

function totalTimingSec(t: MetroTerminalTimingConfig): number {
  return (
    t.platformDwellSec +
    t.crossoverOutSec +
    t.reversingPauseSec +
    t.crossoverInSec +
    t.returnDwellSec
  )
}

function buildTailSliceBeforeEnd(
  coords: readonly [number, number][],
  cumDist: readonly number[],
  lengthMeters: number,
): [number, number][] {
  const total = cumDist[cumDist.length - 1] ?? 0
  const startDist = Math.max(0, total - lengthMeters)
  const out: [number, number][] = []
  const startSample = sampleTrackPolyline(coords, cumDist, startDist)
  out.push([startSample.lon, startSample.lat])
  for (let i = 0; i < coords.length - 1; i++) {
    if ((cumDist[i] ?? 0) > startDist + 0.5) {
      out.push(coords[i]!)
    }
  }
  return out
}

function buildHeadSliceFromStart(
  coords: readonly [number, number][],
  cumDist: readonly number[],
  lengthMeters: number,
): [number, number][] {
  const out: [number, number][] = []
  for (let i = 1; i < coords.length; i++) {
    const d = cumDist[i] ?? 0
    if (d < lengthMeters) out.push(coords[i]!)
    else break
  }
  const endSample = sampleTrackPolyline(coords, cumDist, lengthMeters)
  out.push([endSample.lon, endSample.lat])
  return out
}

function buildCachedCrossover(
  layout: MetroTerminalTrackLayout,
  incomingTrack: CachedPatternTrack,
  outgoingTrack: CachedPatternTrack,
  baseTiming: MetroTerminalTimingConfig,
): CachedCrossoverTrack {
  const outCoords = layout.primaryCrossover.outCoords
  const outCumDistMeters = buildCumulativeDistances(outCoords)
  const outTotalLengthMeters = outCumDistMeters[outCumDistMeters.length - 1] ?? 0

  const inCoords = layout.primaryCrossover.inCoords
  const inCumDistMeters = buildCumulativeDistances(inCoords)
  const inTotalLengthMeters = inCumDistMeters[inCumDistMeters.length - 1] ?? 0

  const approachLead = buildTailSliceBeforeEnd(
    incomingTrack.coords,
    incomingTrack.cumDistMeters,
    CONSIST_REACH_METERS,
  )
  const outWithApproachCoords = [...approachLead, ...outCoords]
  const outWithApproachCumDist = buildCumulativeDistances(outWithApproachCoords)
  const outApproachOffsetMeters =
    outWithApproachCumDist[approachLead.length] ?? 0

  const outHeadTail = buildHeadSliceFromStart(
    outgoingTrack.coords,
    outgoingTrack.cumDistMeters,
    CONSIST_REACH_METERS,
  )
  const inWithPocketCoords = [...inCoords, ...outHeadTail]
  const inWithPocketCumDist = buildCumulativeDistances(inWithPocketCoords)

  const timing: MetroTerminalTimingConfig = {
    platformDwellSec: Math.max(0, layout.platformDwellSec ?? baseTiming.platformDwellSec),
    crossoverOutSec: Math.max(6, baseTiming.crossoverOutSec),
    reversingPauseSec: Math.max(0, layout.reversingPauseSec ?? baseTiming.reversingPauseSec),
    crossoverInSec: Math.max(6, baseTiming.crossoverInSec),
    returnDwellSec: Math.max(0, baseTiming.returnDwellSec),
  }

  const motion = {
    ...getMetroMotionSpec(layout.lineId),
    maxSpeedKmh: CROSSOVER_MAX_KMH,
    platformEntryKmh: undefined,
  }

  return {
    layout,
    outCoords,
    outCumDistMeters,
    outTotalLengthMeters,
    inCoords,
    inCumDistMeters,
    inTotalLengthMeters,
    outWithApproachCoords,
    outWithApproachCumDist,
    outApproachOffsetMeters,
    inWithPocketCoords,
    inWithPocketCumDist,
    outRun: planSegmentRun({
      lengthMeters: outTotalLengthMeters,
      durationSec: timing.crossoverOutSec,
      motion,
    }),
    inRun: planSegmentRun({
      lengthMeters: inTotalLengthMeters,
      durationSec: timing.crossoverInSec,
      motion,
    }),
    timing,
    totalDurationSec: totalTimingSec(timing),
  }
}

function sampleConsistOnPolyline(
  coords: readonly [number, number][],
  cumDist: readonly number[],
  middleDistMeters: number,
  lineId: string,
): MetroTrainConsistCarPose[] {
  return getMetroCarOffsets(lineId).map((offset) => {
    const { lat, lon, bearing } = sampleTrackPolyline(coords, cumDist, middleDistMeters + offset, {
      allowExtrapolation: true,
    })
    return { lat, lon, bearing, lineId }
  })
}

function lerpBearingSmooth(fromDeg: number, toDeg: number, u: number): number {
  let delta = ((toDeg - fromDeg + 540) % 360) - 180
  // Always rotate cleanly across 180° for cab changeovers without oscillation.
  if (Math.abs(delta) < 1e-3 && Math.abs(toDeg - fromDeg) > 170) delta = 180
  const eased = 0.5 * (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, u))))
  return (fromDeg + delta * eased + 360) % 360
}

function evaluateCrossoverPhase(params: {
  id: string
  lineId: string
  serviceId: string
  serviceDate: string
  cycleIndex: number
  elapsedInTurnSec: number
  crossover: CachedCrossoverTrack
  incomingTrack: CachedPatternTrack
  outgoingTrack: CachedPatternTrack
  incomingTripId: string
  outgoingTripId: string
  tripStartSec: number
  tripEndSec: number
  observedAtMs: number
}): MetroLiveTrainRecord {
  const {
    id,
    lineId,
    serviceId,
    serviceDate,
    cycleIndex,
    elapsedInTurnSec,
    crossover,
    incomingTrack,
    outgoingTrack,
    incomingTripId,
    outgoingTripId,
    tripStartSec,
    tripEndSec,
    observedAtMs,
  } = params
  const { timing, totalDurationSec, layout } = crossover
  const tDwellEnd = timing.platformDwellSec
  const tOutEnd = tDwellEnd + timing.crossoverOutSec
  const tPauseEnd = tOutEnd + timing.reversingPauseSec
  const tInEnd = tPauseEnd + timing.crossoverInSec

  const reversalProgress =
    totalDurationSec > 0
      ? Number(Math.max(0, Math.min(1, elapsedInTurnSec / totalDurationSec)).toFixed(3))
      : 1

  const incomingDir = incomingTrack.pattern.direction
  const outgoingDir = outgoingTrack.pattern.direction
  const incomingRole: MetroTrainTrackRole = incomingDir === '1' ? 'return' : 'go'
  const outgoingRole: MetroTrainTrackRole = outgoingDir === '1' ? 'return' : 'go'
  const terminalId = layout.stationId
  const prevStationBeforeTerminal = incomingTrack.pattern.stationIds.at(-2)
  const firstNextAfterTerminal = outgoingTrack.pattern.stationIds[1]

  let reversalPhase: MetroTrainReversalPhase
  let direction = incomingDir
  let trackRole: MetroTrainTrackRole = incomingRole
  let headsign = incomingTrack.pattern.headsign
  let patternId = incomingTrack.pattern.id
  let shapeId = incomingTrack.pattern.shapeId
  let tripId = incomingTripId
  let status: MetroLiveTrainRecord['status'] = 'AT_STATION'
  let speedKmh = 0
  let lat = 0
  let lon = 0
  let bearing = 0
  let consistCars: MetroTrainConsistCarPose[] = []
  let progressPercentage = 100
  let nextStationId: string | undefined
  let nextStopDistanceMeters: number | undefined

  if (elapsedInTurnSec < tDwellEnd) {
    // 1. Arrival dwell at terminal platform on incoming track
    reversalPhase = 'platform_dwell'
    const sample = sampleTrackPolyline(
      incomingTrack.coords,
      incomingTrack.cumDistMeters,
      incomingTrack.totalLengthMeters,
    )
    lat = sample.lat
    lon = sample.lon
    bearing = sample.bearing
    consistCars = sampleConsistOnPolyline(
      incomingTrack.coords,
      incomingTrack.cumDistMeters,
      incomingTrack.totalLengthMeters,
      lineId,
    )
    progressPercentage = 100
    nextStationId = undefined
    nextStopDistanceMeters = 0
  } else if (elapsedInTurnSec < tOutEnd) {
    // 2. Smooth S-curve crossover forward from incoming track into reversing pocket on opposite track
    reversalPhase = 'crossover_out'
    trackRole = 'crossover'
    status = 'IN_PROGRESS'
    const motion = crossover.outRun.sampleAt(elapsedInTurnSec - tDwellEnd)
    const sample = sampleTrackPolyline(
      crossover.outWithApproachCoords,
      crossover.outWithApproachCumDist,
      crossover.outApproachOffsetMeters + motion.distMeters,
    )
    lat = sample.lat
    lon = sample.lon
    bearing = sample.bearing
    speedKmh = motion.speedKmh
    consistCars = sampleConsistOnPolyline(
      crossover.outWithApproachCoords,
      crossover.outWithApproachCumDist,
      crossover.outApproachOffsetMeters + motion.distMeters,
      lineId,
    )
    progressPercentage = 100
    nextStationId = terminalId
    nextStopDistanceMeters = Math.max(0, crossover.outTotalLengthMeters - motion.distMeters)
  } else if (elapsedInTurnSec < tPauseEnd) {
    // 3. Reversing pocket stop & active cab changeover (no car moves)
    reversalPhase = 'reversing_pause'
    trackRole = 'crossover'
    status = 'AT_STATION'
    const u =
      timing.reversingPauseSec > 0
        ? Math.max(0, Math.min(1, (elapsedInTurnSec - tOutEnd) / timing.reversingPauseSec))
        : 1

    const apexSampleOut = sampleTrackPolyline(
      crossover.outCoords,
      crossover.outCumDistMeters,
      crossover.outTotalLengthMeters,
    )
    const apexSampleIn = sampleTrackPolyline(
      crossover.inCoords,
      crossover.inCumDistMeters,
      0,
    )
    const physicalCarsOut = sampleConsistOnPolyline(
      crossover.outWithApproachCoords,
      crossover.outWithApproachCumDist,
      crossover.outApproachOffsetMeters + crossover.outTotalLengthMeters,
      lineId,
    )
    const newCabCars = [...physicalCarsOut].reverse().map((car) => ({
      ...car,
      bearing: apexSampleIn.bearing,
    }))

    if (u >= 0.5) {
      // Cab switch completed: flip metadata & swap lead/tail car assignment in place.
      direction = outgoingDir
      headsign = outgoingTrack.pattern.headsign
      patternId = outgoingTrack.pattern.id
      shapeId = outgoingTrack.pattern.shapeId
      tripId = outgoingTripId
      progressPercentage = 0
      nextStationId = terminalId
      nextStopDistanceMeters = crossover.inTotalLengthMeters
      consistCars = newCabCars
    } else {
      progressPercentage = 100
      nextStationId = terminalId
      nextStopDistanceMeters = 0
      consistCars = physicalCarsOut
    }

    // The train stands still: only the end it is driven from, and so its heading, changes
    lat = apexSampleOut.lat
    lon = apexSampleOut.lon
    bearing = lerpBearingSmooth(apexSampleOut.bearing, apexSampleIn.bearing, u)
  } else if (elapsedInTurnSec < tInEnd) {
    // 4. Straight return approach from reversing pocket back into terminal platform on opposite track
    reversalPhase = 'crossover_in'
    direction = outgoingDir
    trackRole = 'crossover'
    headsign = outgoingTrack.pattern.headsign
    patternId = outgoingTrack.pattern.id
    shapeId = outgoingTrack.pattern.shapeId
    tripId = outgoingTripId
    status = 'IN_PROGRESS'
    const motion = crossover.inRun.sampleAt(elapsedInTurnSec - tPauseEnd)
    const sample = sampleTrackPolyline(
      crossover.inWithPocketCoords,
      crossover.inWithPocketCumDist,
      motion.distMeters,
    )
    lat = sample.lat
    lon = sample.lon
    bearing = sample.bearing
    speedKmh = motion.speedKmh
    consistCars = sampleConsistOnPolyline(
      crossover.inWithPocketCoords,
      crossover.inWithPocketCumDist,
      motion.distMeters,
      lineId,
    )
    progressPercentage = 0
    nextStationId = terminalId
    nextStopDistanceMeters = Math.max(0, crossover.inTotalLengthMeters - motion.distMeters)
  } else {
    // 5. Boarding dwell on opposite directional platform before departing on full return trip
    reversalPhase = 'return_dwell'
    direction = outgoingDir
    trackRole = outgoingRole
    headsign = outgoingTrack.pattern.headsign
    patternId = outgoingTrack.pattern.id
    shapeId = outgoingTrack.pattern.shapeId
    tripId = outgoingTripId
    status = 'AT_STATION'
    const sample = sampleTrackPolyline(outgoingTrack.coords, outgoingTrack.cumDistMeters, 0)
    lat = sample.lat
    lon = sample.lon
    bearing = sample.bearing
    consistCars = sampleConsistOnPolyline(
      crossover.inWithPocketCoords,
      crossover.inWithPocketCumDist,
      crossover.inTotalLengthMeters,
      lineId,
    )
    progressPercentage = 0
    nextStationId = firstNextAfterTerminal
    nextStopDistanceMeters = outgoingTrack.stationDistMeters[1] ?? 0
  }

  return {
    id,
    tripId,
    patternId,
    lineId,
    direction,
    headsign,
    shapeId,
    serviceId,
    serviceDate,
    lat,
    lon,
    bearing,
    speedKmh: Number(speedKmh.toFixed(1)),
    status,
    currentStationId: terminalId,
    previousStationId: prevStationBeforeTerminal,
    nextStationId,
    nextStopDistanceMeters:
      nextStopDistanceMeters !== undefined ? Number(nextStopDistanceMeters.toFixed(1)) : undefined,
    progressPercentage,
    tripStartSec,
    tripEndSec,
    trackRole,
    isReversing: true,
    reversalPhase,
    reversalTerminalId: terminalId,
    reversalProgress,
    cycleIndex,
    consistCars,
    observedAtMs,
    isLiveSource: false,
    quality: 'estimated',
    trackingSource: 'ESTIMATED',
    sourceLabel: 'Scheduled / Estimated',
  }
}

function buildCyclicLineConfigs(params: {
  data: MetroScheduleProviderData
  patternCache: Map<string, CachedPatternTrack>
  validatedTimesByTrip: Map<string, ValidatedStopTimes>
  baseTiming: MetroTerminalTimingConfig
}): CyclicLineServiceConfig[] {
  const { data, patternCache, validatedTimesByTrip, baseTiming } = params
  const configs: CyclicLineServiceConfig[] = []

  const doubleTrackPairs = new Map<string, MetroDoubleTrackPair>()
  const terminalLayoutsByLine = new Map<string, MetroLineTerminalLayouts>()
  for (const line of data.network.lines) {
    const pair = buildLineDoubleTrackPair(line, data.shapes, { filletCurves: true })
    if (!pair) continue
    doubleTrackPairs.set(line.id, pair)
    const corridorProfile = data.infrastructure?.corridors.find((c) => c.lineId === line.id)
    const layouts = buildLineTerminalLayouts(line, data.shapes, { pair, corridorProfile })
    if (layouts) terminalLayoutsByLine.set(line.id, layouts)
  }

  const serviceIds = new Set(data.schedules.trips.map((t) => t.serviceId))
  for (const line of data.network.lines) {
    if (!line.isVisible || !line.isJourneyEnabled) continue
    const layouts = terminalLayoutsByLine.get(line.id)
    if (!layouts) continue

    const goPattern = data.schedules.patterns.find(
      (p) => p.lineId === line.id && p.direction === '0',
    )
    const retPattern = data.schedules.patterns.find(
      (p) => p.lineId === line.id && p.direction === '1',
    )
    if (!goPattern || !retPattern) continue
    const goTrack = patternCache.get(goPattern.id)
    const retTrack = patternCache.get(retPattern.id)
    if (!goTrack || !retTrack) continue

    for (const serviceId of serviceIds) {
      const goTrips = data.schedules.trips.filter(
        (t) => t.patternId === goPattern.id && t.serviceId === serviceId && validatedTimesByTrip.has(t.id),
      )
      const retTrips = data.schedules.trips.filter(
        (t) => t.patternId === retPattern.id && t.serviceId === serviceId && validatedTimesByTrip.has(t.id),
      )
      if (!goTrips.length || !retTrips.length) continue

      const repGoTrip = goTrips.find((t) => t.frequencies?.length) ?? goTrips[0]!
      const repRetTrip = retTrips.find((t) => t.frequencies?.length) ?? retTrips[0]!
      const goStopTimes = validatedTimesByTrip.get(repGoTrip.id)!
      const retStopTimes = validatedTimesByTrip.get(repRetTrip.id)!

      let serviceStartSec = Infinity
      let serviceEndSec = -Infinity
      const explicitGoDeps: number[] = []
      let freqHeadway: number | undefined

      for (const trip of [...goTrips, ...retTrips]) {
        const st = validatedTimesByTrip.get(trip.id)!
        if (trip.frequencies?.length) {
          for (const freq of trip.frequencies) {
            if (!Number.isFinite(freq.startSec) || !Number.isFinite(freq.endSec)) continue
            serviceStartSec = Math.min(serviceStartSec, freq.startSec)
            serviceEndSec = Math.max(serviceEndSec, freq.endSec + st.durationSec)
            if (trip.patternId === goPattern.id && freq.headwaySecs > 0 && !freqHeadway) {
              freqHeadway = freq.headwaySecs
            }
          }
        } else {
          serviceStartSec = Math.min(serviceStartSec, st.startSec)
          serviceEndSec = Math.max(serviceEndSec, st.endSec)
          if (trip.patternId === goPattern.id) {
            explicitGoDeps.push(st.startSec)
          }
        }
      }
      if (!Number.isFinite(serviceStartSec) || !Number.isFinite(serviceEndSec) || serviceEndSec <= serviceStartSec) {
        continue
      }

      let headwaySec = freqHeadway ?? 600
      if (!freqHeadway && explicitGoDeps.length >= 2) {
        explicitGoDeps.sort((a, b) => a - b)
        const gaps: number[] = []
        for (let i = 1; i < explicitGoDeps.length; i++) {
          const g = explicitGoDeps[i]! - explicitGoDeps[i - 1]!
          if (g > 0) gaps.push(g)
        }
        if (gaps.length > 0) {
          gaps.sort((a, b) => a - b)
          headwaySec = Math.max(300, Math.min(1200, gaps[Math.floor(gaps.length / 2)]!))
        }
      }

      const endCrossover = buildCachedCrossover(layouts.end, goTrack, retTrack, baseTiming)
      const startCrossover = buildCachedCrossover(layouts.start, retTrack, goTrack, baseTiming)
      const cycleDurationSec =
        goStopTimes.durationSec +
        endCrossover.totalDurationSec +
        retStopTimes.durationSec +
        startCrossover.totalDurationSec

      // Guarantee minimum terminal block separation so two trains can never overlap at a terminal.
      const minSafeSpacing = Math.max(endCrossover.totalDurationSec, startCrossover.totalDurationSec) + 30
      const maxSafeTrains = Math.max(2, Math.floor(cycleDurationSec / minSafeSpacing))
      const desiredTrains = Math.max(2, Math.round(cycleDurationSec / headwaySec))
      const trainCount = Math.min(maxSafeTrains, desiredTrains)
      const spacingSec = cycleDurationSec / trainCount

      configs.push({
        lineId: line.id,
        serviceId,
        goTrack,
        retTrack,
        goStopTimes,
        retStopTimes,
        goTripId: repGoTrip.id,
        retTripId: repRetTrip.id,
        startCrossover,
        endCrossover,
        serviceStartSec,
        serviceEndSec,
        headwaySec,
        trainCount,
        spacingSec,
        cycleDurationSec,
      })
    }
  }

  return configs
}

export function createMetroScheduleProvider(
  data: MetroScheduleProviderData,
  options?: MetroScheduleProviderOptions,
): MetroTrainFeedProvider {
  const enableTerminalReversal = options?.enableTerminalReversal ?? false
  const baseTiming: MetroTerminalTimingConfig = {
    ...DEFAULT_METRO_TERMINAL_TIMING,
    ...options?.terminalTiming,
  }
  const staticDiagnostics: MetroFeedDiagnostic[] = []
  const patternCache = buildPatternTrackCache(data, staticDiagnostics)
  const tripsByServiceId = new Map<string, MetroTrip[]>()
  const seenExplicitTripIds = new Set<string>()
  const validatedTimesByTrip = new Map<string, ValidatedStopTimes>()

  for (const trip of data.schedules.trips) {
    if (!trip.id || !trip.patternId || !trip.serviceId || !trip.lineId) {
      staticDiagnostics.push({
        code: 'INVALID_TIMES',
        message: `Skipped malformed trip record: ${String(trip?.id)}`,
        tripId: trip?.id,
        patternId: trip?.patternId,
      })
      continue
    }

    if (seenExplicitTripIds.has(trip.id)) {
      staticDiagnostics.push({
        code: 'DUPLICATE_TRAIN',
        message: `Skipped duplicate trip definition: ${trip.id}`,
        tripId: trip.id,
        patternId: trip.patternId,
      })
      continue
    }
    seenExplicitTripIds.add(trip.id)

    const track = patternCache.get(trip.patternId)
    if (!track) {
      // Pattern/shape diagnostic already recorded in buildPatternTrackCache (or missing pattern ref)
      if (!data.schedules.patterns.some((p) => p.id === trip.patternId)) {
        staticDiagnostics.push({
          code: 'INVALID_PATTERN',
          message: `Trip "${trip.id}" references missing pattern "${trip.patternId}".`,
          tripId: trip.id,
          patternId: trip.patternId,
        })
      }
      continue
    }

    const stopTimes = validateTripStopTimes(trip, track.pattern.stationIds.length)
    if (!stopTimes) {
      staticDiagnostics.push({
        code: 'INVALID_TIMES',
        message: `Trip "${trip.id}" has missing, misaligned, or non-increasing stop times.`,
        tripId: trip.id,
        patternId: trip.patternId,
      })
      continue
    }

    validatedTimesByTrip.set(trip.id, stopTimes)
    const list = tripsByServiceId.get(trip.serviceId) ?? []
    list.push(trip)
    tripsByServiceId.set(trip.serviceId, list)
  }

  const cyclicConfigs = enableTerminalReversal
    ? buildCyclicLineConfigs({ data, patternCache, validatedTimesByTrip, baseTiming })
    : []
  const cyclicConfigsByServiceId = new Map<string, CyclicLineServiceConfig[]>()
  for (const cfg of cyclicConfigs) {
    const list = cyclicConfigsByServiceId.get(cfg.serviceId) ?? []
    list.push(cfg)
    cyclicConfigsByServiceId.set(cfg.serviceId, list)
  }

  const evaluateCyclicServiceWindow = (
    serviceDate: string,
    evalSec: number,
    observedAtMs: number,
    trains: MetroLiveTrainRecord[],
    emittedIds: Set<string>,
  ): { activeIds: string[]; skipped: number } => {
    const activeServiceIds = getActiveMetroServiceIds(data.network, serviceDate)
    const activeTerminalOccupancy = new Set<string>()
    let skipped = 0

    for (const serviceId of activeServiceIds) {
      const configs = cyclicConfigsByServiceId.get(serviceId)
      if (!configs) continue

      for (const cfg of configs) {
        if (evalSec < cfg.serviceStartSec || evalSec >= cfg.serviceEndSec) continue

        const goDur = cfg.goStopTimes.durationSec
        const endTurnStart = goDur
        const retStart = endTurnStart + cfg.endCrossover.totalDurationSec
        const startTurnStart = retStart + cfg.retStopTimes.durationSec

        for (let k = 0; k < cfg.trainCount; k++) {
          const trainId = `${cfg.lineId}-${cfg.serviceId}-T${String(k + 1).padStart(2, '0')}`
          if (emittedIds.has(trainId)) {
            skipped++
            continue
          }

          const elapsed = evalSec - cfg.serviceStartSec + k * cfg.spacingSec
          const cycleIndex = Math.max(0, Math.floor(elapsed / cfg.cycleDurationSec))
          const tau = ((elapsed % cfg.cycleDurationSec) + cfg.cycleDurationSec) % cfg.cycleDurationSec
          const cycleStartSec = cfg.serviceStartSec + cycleIndex * cfg.cycleDurationSec - k * cfg.spacingSec

          let record: MetroLiveTrainRecord | null = null
          if (tau < endTurnStart) {
            const legStartSec = cycleStartSec
            record = computeTrainPositionOnTrack({
              id: trainId,
              trip: {
                id: cfg.goTripId,
                patternId: cfg.goTrack.pattern.id,
                lineId: cfg.lineId,
                serviceId: cfg.serviceId,
                times: [],
              },
              track: cfg.goTrack,
              stopTimes: cfg.goStopTimes,
              timeShiftSec: legStartSec - cfg.goStopTimes.startSec,
              evalSec: legStartSec + tau,
              serviceDate,
              observedAtMs,
            })
            if (record) {
              record.trackRole = 'go'
              record.isReversing = false
              record.cycleIndex = cycleIndex
            }
          } else if (tau < retStart) {
            const termKey = `${cfg.lineId}:${cfg.endCrossover.layout.stationId}`
            if (activeTerminalOccupancy.has(termKey)) {
              // Hold safely at platform dwell if an unexpected custom spacing collided
              record = evaluateCrossoverPhase({
                id: trainId,
                lineId: cfg.lineId,
                serviceId: cfg.serviceId,
                serviceDate,
                cycleIndex,
                elapsedInTurnSec: 0,
                crossover: cfg.endCrossover,
                incomingTrack: cfg.goTrack,
                outgoingTrack: cfg.retTrack,
                incomingTripId: cfg.goTripId,
                outgoingTripId: cfg.retTripId,
                tripStartSec: cycleStartSec,
                tripEndSec: cycleStartSec + goDur,
                observedAtMs,
              })
            } else {
              activeTerminalOccupancy.add(termKey)
              record = evaluateCrossoverPhase({
                id: trainId,
                lineId: cfg.lineId,
                serviceId: cfg.serviceId,
                serviceDate,
                cycleIndex,
                elapsedInTurnSec: tau - endTurnStart,
                crossover: cfg.endCrossover,
                incomingTrack: cfg.goTrack,
                outgoingTrack: cfg.retTrack,
                incomingTripId: cfg.goTripId,
                outgoingTripId: cfg.retTripId,
                tripStartSec: cycleStartSec,
                tripEndSec: cycleStartSec + goDur,
                observedAtMs,
              })
            }
          } else if (tau < startTurnStart) {
            const legStartSec = cycleStartSec + retStart
            record = computeTrainPositionOnTrack({
              id: trainId,
              trip: {
                id: cfg.retTripId,
                patternId: cfg.retTrack.pattern.id,
                lineId: cfg.lineId,
                serviceId: cfg.serviceId,
                times: [],
              },
              track: cfg.retTrack,
              stopTimes: cfg.retStopTimes,
              timeShiftSec: legStartSec - cfg.retStopTimes.startSec,
              evalSec: legStartSec + (tau - retStart),
              serviceDate,
              observedAtMs,
            })
            if (record) {
              record.trackRole = 'return'
              record.isReversing = false
              record.cycleIndex = cycleIndex
            }
          } else {
            const termKey = `${cfg.lineId}:${cfg.startCrossover.layout.stationId}`
            if (activeTerminalOccupancy.has(termKey)) {
              record = evaluateCrossoverPhase({
                id: trainId,
                lineId: cfg.lineId,
                serviceId: cfg.serviceId,
                serviceDate,
                cycleIndex,
                elapsedInTurnSec: 0,
                crossover: cfg.startCrossover,
                incomingTrack: cfg.retTrack,
                outgoingTrack: cfg.goTrack,
                incomingTripId: cfg.retTripId,
                outgoingTripId: cfg.goTripId,
                tripStartSec: cycleStartSec + retStart,
                tripEndSec: cycleStartSec + startTurnStart,
                observedAtMs,
              })
            } else {
              activeTerminalOccupancy.add(termKey)
              record = evaluateCrossoverPhase({
                id: trainId,
                lineId: cfg.lineId,
                serviceId: cfg.serviceId,
                serviceDate,
                cycleIndex,
                elapsedInTurnSec: tau - startTurnStart,
                crossover: cfg.startCrossover,
                incomingTrack: cfg.retTrack,
                outgoingTrack: cfg.goTrack,
                incomingTripId: cfg.retTripId,
                outgoingTripId: cfg.goTripId,
                tripStartSec: cycleStartSec + retStart,
                tripEndSec: cycleStartSec + startTurnStart,
                observedAtMs,
              })
            }
          }

          if (!record) continue
          emittedIds.add(record.id)
          trains.push(record)
        }
      }
    }

    return { activeIds: [...activeServiceIds], skipped }
  }

  const evaluateServiceWindow = (
    serviceDate: string,
    evalSec: number,
    observedAtMs: number,
    trains: MetroLiveTrainRecord[],
    emittedIds: Set<string>,
    explicitOccupiedKeys: Set<string>,
    diagnostics: MetroFeedDiagnostic[],
  ): { activeIds: string[]; skipped: number } => {
    const activeServiceIds = getActiveMetroServiceIds(data.network, serviceDate)
    let skipped = 0

    for (const serviceId of activeServiceIds) {
      const trips = tripsByServiceId.get(serviceId)
      if (!trips) continue

      // First pass: explicit (non-frequency) trips so frequency slots can avoid duplicating them.
      for (const trip of trips) {
        if (trip.frequencies && trip.frequencies.length > 0) continue
        const track = patternCache.get(trip.patternId)
        const stopTimes = validatedTimesByTrip.get(trip.id)
        if (!track || !stopTimes) {
          skipped++
          continue
        }
        const record = computeTrainPositionOnTrack({
          id: trip.id,
          trip,
          track,
          stopTimes,
          timeShiftSec: 0,
          evalSec,
          serviceDate,
          observedAtMs,
        })
        if (!record) continue
        if (emittedIds.has(record.id)) {
          skipped++
          diagnostics.push({
            code: 'DUPLICATE_TRAIN',
            message: `Skipped duplicate active train instance: ${record.id}`,
            tripId: trip.id,
            patternId: trip.patternId,
            shapeId: track.pattern.shapeId,
          })
          continue
        }
        emittedIds.add(record.id)
        explicitOccupiedKeys.add(`${serviceDate}|${trip.patternId}|${stopTimes.startSec}`)
        trains.push(record)
      }

      // Second pass: frequency-based trips expanded deterministically.
      for (const trip of trips) {
        if (!trip.frequencies || trip.frequencies.length === 0) continue
        const track = patternCache.get(trip.patternId)
        const stopTimes = validatedTimesByTrip.get(trip.id)
        if (!track || !stopTimes) {
          skipped++
          continue
        }

        for (const freq of trip.frequencies) {
          const departures = getActiveFrequencyDepartures(freq, stopTimes.durationSec, evalSec)
          for (const depSec of departures) {
            const instanceId = `${trip.id}@${depSec}`
            const dupKey = `${serviceDate}|${trip.patternId}|${depSec}`
            if (emittedIds.has(instanceId) || explicitOccupiedKeys.has(dupKey)) {
              skipped++
              diagnostics.push({
                code: 'DUPLICATE_TRAIN',
                message: `Skipped duplicate frequency train instance: ${instanceId}`,
                tripId: trip.id,
                patternId: trip.patternId,
                shapeId: track.pattern.shapeId,
              })
              continue
            }
            const record = computeTrainPositionOnTrack({
              id: instanceId,
              trip,
              track,
              stopTimes,
              timeShiftSec: depSec - stopTimes.startSec,
              evalSec,
              serviceDate,
              observedAtMs,
            })
            if (!record) continue
            emittedIds.add(instanceId)
            trains.push(record)
          }
        }
      }
    }

    return { activeIds: [...activeServiceIds], skipped }
  }

  const computeServiceWindowSec = (
    serviceDate: string,
  ): { serviceStartSec: number; serviceEndSec: number } | undefined => {
    const activeServiceIds = getActiveMetroServiceIds(data.network, serviceDate)
    let start = Infinity
    let end = -Infinity

    for (const serviceId of activeServiceIds) {
      const trips = tripsByServiceId.get(serviceId)
      if (!trips) continue

      for (const trip of trips) {
        const stopTimes = validatedTimesByTrip.get(trip.id)
        if (!stopTimes) continue

        if (trip.frequencies && trip.frequencies.length > 0) {
          for (const freq of trip.frequencies) {
            if (
              !Number.isFinite(freq.startSec) ||
              !Number.isFinite(freq.endSec) ||
              freq.endSec < freq.startSec
            ) {
              continue
            }
            start = Math.min(start, freq.startSec)
            end = Math.max(end, freq.endSec + stopTimes.durationSec)
          }
          continue
        }

        start = Math.min(start, stopTimes.startSec)
        end = Math.max(end, stopTimes.endSec)
      }
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return undefined
    return { serviceStartSec: start, serviceEndSec: end }
  }

  const getTrainsAt = (nowMs = Date.now()): MetroTrainFeedResult => {
    const { dateStr, timeSec } = getIstDateAndTimeSec(nowMs)
    // Preserve sub-second precision for smooth 60fps/120fps train motion while keeping
    // `serviceTimeSec` as whole integer seconds for timetable display compatibility.
    const fractionalSec = (((nowMs % 1000) + 1000) % 1000) / 1000
    const evalTimeSec = timeSec + fractionalSec
    const prevDateStr = previousGtfsDate(dateStr)

    const trains: MetroLiveTrainRecord[] = []
    const emittedIds = new Set<string>()
    const explicitOccupiedKeys = new Set<string>()
    const diagnostics: MetroFeedDiagnostic[] = [...staticDiagnostics]

    const todayResult = enableTerminalReversal
      ? evaluateCyclicServiceWindow(dateStr, evalTimeSec, nowMs, trains, emittedIds)
      : evaluateServiceWindow(
          dateStr,
          evalTimeSec,
          nowMs,
          trains,
          emittedIds,
          explicitOccupiedKeys,
          diagnostics,
        )
    const prevResult = enableTerminalReversal
      ? evaluateCyclicServiceWindow(
          prevDateStr,
          evalTimeSec + SECONDS_PER_DAY,
          nowMs,
          trains,
          emittedIds,
        )
      : evaluateServiceWindow(
          prevDateStr,
          evalTimeSec + SECONDS_PER_DAY,
          nowMs,
          trains,
          emittedIds,
          explicitOccupiedKeys,
          diagnostics,
        )

    const prevActiveFromTrains = new Set(
      trains.filter((train) => train.serviceDate === prevDateStr).map((train) => train.serviceId),
    )
    const activeServiceIds = [...new Set([...todayResult.activeIds, ...prevActiveFromTrains])]

    trains.sort((a, b) => a.lineId.localeCompare(b.lineId) || a.id.localeCompare(b.id))

    return {
      status: 'ok',
      trains,
      evaluatedAtMs: nowMs,
      serviceDate: dateStr,
      serviceTimeSec: timeSec,
      ...computeServiceWindowSec(dateStr),
      activeServiceIds,
      isLiveSource: false,
      quality: 'estimated',
      sourceLabel: 'Scheduled / Estimated',
      skippedCount: todayResult.skipped + prevResult.skipped,
      diagnostics,
    }
  }

  return {
    id: SCHEDULE_PROVIDER_ID,
    isLiveSource: false,
    quality: 'estimated',
    sourceLabel: 'Scheduled / Estimated',
    getTrainsAt,
  }
}

export async function loadMetroScheduleProvider(
  signal?: AbortSignal,
): Promise<MetroTrainFeedProvider> {
  const [network, schedules, shapes, infrastructure] = await Promise.all([
    loadMetroNetwork(signal),
    loadMetroSchedules(signal),
    loadMetroShapes(signal),
    loadMetroInfrastructure(signal),
  ])
  return createMetroScheduleProvider(
    { network, schedules, shapes, infrastructure },
    { enableTerminalReversal: true },
  )
}
