import { decodePolyline } from '../../core/polyline.ts'
import {
  advanceGeoPosition,
  dampAngle,
  dampScalar,
  geoBearingBetween,
  geoDistanceMeters,
} from '../../core/tracking.ts'
import type { MetroLiveTrainRecord } from './metro-live.ts'
import { buildTrackElevationSampler } from './metro-elevation.ts'
import type { MetroInfrastructureSnapshot } from './metro-infrastructure.types.ts'
import {
  buildLineDoubleTrackPair,
  cleanMetroGeoCenterline,
  METRO_DOUBLE_TRACK_SPACING_METERS,
  METRO_TRACK_HALF_SPACING_METERS,
  offsetGeoPolyline,
} from './metro-track-geometry.ts'
import { isLineVisible } from './metro-network.ts'
import {
  buildCumulativeDistances,
  nearestCoordIndexRange,
  sampleTrackPolyline,
  type MetroInfrastructureGrade,
  type MetroLegTrackGeometry,
} from './metro-tracking.ts'
import type {
  MetroLine,
  MetroNetworkSnapshot,
  MetroShapesMap,
  MetroStation,
} from './metro.types.ts'

export type InterpolatedFleetTrain = {
  record: MetroLiveTrainRecord
  lat: number
  lon: number
  bearing: number
  distMeters?: number
  cars: { lat: number; lon: number; bearing: number; lineId: string }[]
}

export type MetroFleetMotionEngine = {
  updateSnapshot: (params: {
    trains: readonly MetroLiveTrainRecord[]
    shapes: MetroShapesMap
    lines?: readonly MetroLine[]
    evaluatedAtMs: number
    status: 'ok' | 'error'
    nowMs?: number
  }) => void
  /**
   * Optional synchronous deterministic evaluator (e.g. GTFS timetable simulation).
   * When set, `sampleAt(nowMs)` computes exact track-aligned poses directly from
   * simulation time — eliminating snapshot polling lag, straight-line crossover drift,
   * and frame-rate-dependent interpolation error.
   */
  setDeterministicEvaluator: (
    evaluator:
      | ((nowMs: number) => {
          status: 'ok' | 'error'
          trains: readonly MetroLiveTrainRecord[]
          evaluatedAtMs: number
        })
      | undefined,
    shapes?: MetroShapesMap,
    lines?: readonly MetroLine[],
  ) => void
  sampleAt: (nowMs: number, dtSec: number) => InterpolatedFleetTrain[]
  getTrainById: (trainId: string, nowMs?: number) => InterpolatedFleetTrain | undefined
  isStale: (nowMs?: number) => boolean
  clear: () => void
}

type DecodedShapeTrack = {
  coords: [number, number][]
  cumDistMeters: number[]
  totalLengthMeters: number
}

type TrainMotionState = {
  record: MetroLiveTrainRecord
  shapeId: string
  targetDistMeters?: number
  currentDistMeters?: number
  targetLat: number
  targetLon: number
  targetBearing: number
  currentLat: number
  currentLon: number
  currentBearing: number
  lastUpdatedAtMs: number
}

const DEFAULT_STALE_AFTER_MS = 120_000
const MAX_EXTRAPOLATION_SEC = 2.5
const DISCONTINUITY_SNAP_METERS = 500
const MAX_TRACK_SNAP_DISTANCE_METERS = 400

function projectPointOntoTrack(
  coords: readonly [number, number][],
  cumDistMeters: readonly number[],
  lon: number,
  lat: number,
): { distMeters: number; perpMeters: number } | undefined {
  if (coords.length < 2) return undefined
  const cosLat = Math.cos((lat * Math.PI) / 180)
  const metersPerDegLat = 111_320
  const metersPerDegLon = metersPerDegLat * cosLat

  let bestDistSq = Infinity
  let bestTrackDist = 0

  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]!
    const b = coords[i + 1]!
    const ax = (a[0] - lon) * metersPerDegLon
    const ay = (a[1] - lat) * metersPerDegLat
    const bx = (b[0] - lon) * metersPerDegLon
    const by = (b[1] - lat) * metersPerDegLat
    const abx = bx - ax
    const aby = by - ay
    const lenSq = abx * abx + aby * aby

    let t = 0
    if (lenSq > 1e-6) {
      t = Math.max(0, Math.min(1, -(ax * abx + ay * aby) / lenSq))
    }
    const cx = ax + abx * t
    const cy = ay + aby * t
    const dSq = cx * cx + cy * cy
    if (dSq < bestDistSq) {
      bestDistSq = dSq
      const segStart = cumDistMeters[i] ?? 0
      const segEnd = cumDistMeters[i + 1] ?? segStart
      bestTrackDist = segStart + (segEnd - segStart) * t
    }
  }

  const perpMeters = Math.sqrt(bestDistSq)
  if (perpMeters > MAX_TRACK_SNAP_DISTANCE_METERS) return undefined
  return { distMeters: bestTrackDist, perpMeters }
}

/**
 * Maintains smooth 60fps track-aligned interpolation and 3-car consist geometry
 * for all active Metro trains returned by a MetroTrainFeedProvider.
 */
export function createMetroFleetMotionEngine(options?: {
  staleAfterMs?: number
}): MetroFleetMotionEngine {
  const staleAfterMs = options?.staleAfterMs ?? DEFAULT_STALE_AFTER_MS
  const shapeCache = new Map<string, DecodedShapeTrack>()
  const canonicalTracksByShapeId = new Map<string, DecodedShapeTrack>()
  const trainsById = new Map<string, TrainMotionState>()
  let lastSnapshotMs = 0
  let lastStatus: 'ok' | 'error' = 'ok'
  let registeredShapes: MetroShapesMap | undefined
  let registeredLines: readonly MetroLine[] | undefined
  let deterministicEvaluator:
    | ((nowMs: number) => {
        status: 'ok' | 'error'
        trains: readonly MetroLiveTrainRecord[]
        evaluatedAtMs: number
      })
    | undefined
  let lastEvalMs = -Infinity
  let cachedEvalTrains: InterpolatedFleetTrain[] = []

  const registerCanonicalTracks = (
    shapes: MetroShapesMap,
    lines: readonly MetroLine[] | undefined,
  ) => {
    registeredShapes = shapes
    if (!lines || lines.length === 0) return
    if (lines === registeredLines && canonicalTracksByShapeId.size > 0) return
    registeredLines = lines
    canonicalTracksByShapeId.clear()
    shapeCache.clear()
    for (const line of lines) {
      const pair = buildLineDoubleTrackPair(line, shapes, { filletCurves: true })
      if (!pair) continue
      const goCoords = pair.goTrack.coords
      const goCum = buildCumulativeDistances(goCoords)
      const goEntry: DecodedShapeTrack = {
        coords: goCoords,
        cumDistMeters: goCum,
        totalLengthMeters: goCum[goCum.length - 1] ?? 0,
      }
      const retCoords = pair.returnTrack.coords
      const retCum = buildCumulativeDistances(retCoords)
      const retEntry: DecodedShapeTrack = {
        coords: retCoords,
        cumDistMeters: retCum,
        totalLengthMeters: retCum[retCum.length - 1] ?? 0,
      }
      for (const dir of line.directions) {
        if (!dir.shapeId) continue
        canonicalTracksByShapeId.set(dir.shapeId, dir.direction === '1' ? retEntry : goEntry)
      }
      if (line.shapeIds[0] && !canonicalTracksByShapeId.has(line.shapeIds[0])) {
        canonicalTracksByShapeId.set(line.shapeIds[0], goEntry)
      }
      if (line.shapeIds[1] && !canonicalTracksByShapeId.has(line.shapeIds[1])) {
        canonicalTracksByShapeId.set(line.shapeIds[1], retEntry)
      }
    }
  }

  const getTrack = (shapeId: string, shapes: MetroShapesMap): DecodedShapeTrack | undefined => {
    if (!shapeId) return undefined
    const canonical = canonicalTracksByShapeId.get(shapeId)
    if (canonical) return canonical
    const cached = shapeCache.get(shapeId)
    if (cached) return cached
    const encoded = shapes[shapeId]
    if (!encoded) return undefined
    const decoded = decodePolyline(encoded)
    if (decoded.length < 2) return undefined

    // Fallback when lines metadata is omitted: clean Z-shapes and shift to left-hand track (-2.1m).
    const cleaned = cleanMetroGeoCenterline(decoded, { filletCurves: true })
    const coords: [number, number][] =
      cleaned.length >= 2
        ? offsetGeoPolyline(cleaned, -METRO_TRACK_HALF_SPACING_METERS)
        : decoded

    const cumDistMeters = buildCumulativeDistances(coords)
    const totalLengthMeters = cumDistMeters[cumDistMeters.length - 1] ?? 0
    const entry = { coords, cumDistMeters, totalLengthMeters }
    shapeCache.set(shapeId, entry)
    return entry
  }

  const buildCars = (
    state: TrainMotionState,
    lat: number,
    lon: number,
    bearing: number,
    distMeters: number | undefined,
  ): { lat: number; lon: number; bearing: number; lineId: string }[] => {
    const track = state.shapeId
      ? (canonicalTracksByShapeId.get(state.shapeId) ?? shapeCache.get(state.shapeId))
      : undefined
    if (track && distMeters !== undefined) {
      const cars: { lat: number; lon: number; bearing: number; lineId: string }[] = []
      for (let i = 0; i < 3; i++) {
        const sampled = sampleTrackPolyline(
          track.coords,
          track.cumDistMeters,
          distMeters - i * 16.5,
          { allowExtrapolation: true },
        )
        cars.push({
          lat: sampled.lat,
          lon: sampled.lon,
          bearing: sampled.bearing,
          lineId: state.record.lineId,
        })
      }
      return cars
    }

    const cars: { lat: number; lon: number; bearing: number; lineId: string }[] = []
    const backBearing = (bearing + 180) % 360
    for (let i = 0; i < 3; i++) {
      const pos =
        i === 0 ? { lat, lon } : advanceGeoPosition(lat, lon, backBearing, i * 16.5)
      cars.push({
        lat: pos.lat,
        lon: pos.lon,
        bearing,
        lineId: state.record.lineId,
      })
    }
    return cars
  }

  const buildDeterministicSample = (nowMs: number): InterpolatedFleetTrain[] | undefined => {
    if (!deterministicEvaluator || !registeredShapes) return undefined
    if (nowMs === lastEvalMs) return cachedEvalTrains
    const result = deterministicEvaluator(nowMs)
    if (result.status !== 'ok') {
      lastStatus = 'error'
      return undefined
    }
    lastStatus = 'ok'
    lastSnapshotMs = result.evaluatedAtMs || nowMs
    lastEvalMs = nowMs

    const out: InterpolatedFleetTrain[] = []
    for (const record of result.trains) {
      if (!record.id || !Number.isFinite(record.lat) || !Number.isFinite(record.lon)) continue
      const isReversing = Boolean(record.isReversing)
      if (isReversing && record.consistCars && record.consistCars.length > 0) {
        out.push({
          record,
          lat: record.lat,
          lon: record.lon,
          bearing: record.bearing,
          cars: record.consistCars.map((c) => ({ ...c })),
        })
        continue
      }

      const track = getTrack(record.shapeId, registeredShapes)
      const directDist =
        record.trackDistMeters !== undefined && Number.isFinite(record.trackDistMeters)
          ? Math.max(0, Math.min(track?.totalLengthMeters ?? record.trackDistMeters, record.trackDistMeters))
          : undefined
      const resolvedDist =
        directDist !== undefined
          ? directDist
          : track
            ? projectPointOntoTrack(track.coords, track.cumDistMeters, record.lon, record.lat)?.distMeters
            : undefined
      if (track && resolvedDist !== undefined) {
        const sampled = sampleTrackPolyline(track.coords, track.cumDistMeters, resolvedDist)
        const cars: { lat: number; lon: number; bearing: number; lineId: string }[] = []
        for (let i = 0; i < 3; i++) {
          const carSample = sampleTrackPolyline(
            track.coords,
            track.cumDistMeters,
            resolvedDist - i * 16.5,
            { allowExtrapolation: true },
          )
          cars.push({
            lat: carSample.lat,
            lon: carSample.lon,
            bearing: carSample.bearing,
            lineId: record.lineId,
          })
        }
        out.push({
          record,
          lat: sampled.lat,
          lon: sampled.lon,
          bearing: sampled.bearing,
          distMeters: resolvedDist,
          cars,
        })
      } else {
        const backBearing = (record.bearing + 180) % 360
        const cars = [0, 1, 2].map((i) => {
          const pos =
            i === 0
              ? { lat: record.lat, lon: record.lon }
              : advanceGeoPosition(record.lat, record.lon, backBearing, i * 16.5)
          return { lat: pos.lat, lon: pos.lon, bearing: record.bearing, lineId: record.lineId }
        })
        out.push({
          record,
          lat: record.lat,
          lon: record.lon,
          bearing: record.bearing,
          cars,
        })
      }
    }
    out.sort((a, b) => a.record.lineId.localeCompare(b.record.lineId) || a.record.id.localeCompare(b.record.id))
    cachedEvalTrains = out
    return out
  }

  const updateSnapshot: MetroFleetMotionEngine['updateSnapshot'] = ({
    trains,
    shapes,
    lines,
    evaluatedAtMs,
    status,
    nowMs = Date.now(),
  }) => {
    registerCanonicalTracks(shapes, lines)
    lastStatus = status
    if (evaluatedAtMs > 0) {
      lastSnapshotMs = evaluatedAtMs
    }

    if (status === 'error') {
      // Drop any trains whose individual observations are older than staleAfterMs.
      for (const [id, st] of trainsById) {
        if (nowMs - st.record.observedAtMs > staleAfterMs) {
          trainsById.delete(id)
        }
      }
      return
    }

    const seenIds = new Set<string>()
    for (const record of trains) {
      if (
        !record.id ||
        !Number.isFinite(record.lat) ||
        !Number.isFinite(record.lon) ||
        !Number.isFinite(record.observedAtMs)
      ) {
        continue
      }
      if (nowMs - record.observedAtMs > staleAfterMs) continue

      seenIds.add(record.id)
      const isReversing = Boolean(record.isReversing)
      const track = isReversing ? undefined : getTrack(record.shapeId, shapes)
      const proj = track
        ? projectPointOntoTrack(track.coords, track.cumDistMeters, record.lon, record.lat)
        : undefined
      const targetDistMeters = proj?.distMeters
      const sampledTarget =
        track && targetDistMeters !== undefined
          ? sampleTrackPolyline(track.coords, track.cumDistMeters, targetDistMeters)
          : undefined
      const targetLat = sampledTarget?.lat ?? record.lat
      const targetLon = sampledTarget?.lon ?? record.lon
      const targetBearing = isReversing
        ? Number.isFinite(record.bearing)
          ? record.bearing
          : 0
        : (sampledTarget?.bearing ?? (Number.isFinite(record.bearing) ? record.bearing : 0))

      const existing = trainsById.get(record.id)
      if (!existing) {
        trainsById.set(record.id, {
          record,
          shapeId: record.shapeId,
          targetDistMeters,
          currentDistMeters: targetDistMeters,
          targetLat,
          targetLon,
          targetBearing,
          currentLat: targetLat,
          currentLon: targetLon,
          currentBearing: targetBearing,
          lastUpdatedAtMs: nowMs,
        })
        continue
      }

      const jumpMeters = geoDistanceMeters(
        { lat: existing.currentLat, lon: existing.currentLon },
        { lat: targetLat, lon: targetLon },
      )
      const shapeChanged = existing.shapeId !== record.shapeId
      const switchingReversalMode = Boolean(existing.record.isReversing) !== isReversing
      existing.record = record
      existing.shapeId = record.shapeId
      existing.targetDistMeters = targetDistMeters
      existing.targetLat = targetLat
      existing.targetLon = targetLon
      existing.targetBearing = targetBearing
      existing.lastUpdatedAtMs = nowMs

      if (jumpMeters > DISCONTINUITY_SNAP_METERS || (shapeChanged && !isReversing && !switchingReversalMode)) {
        existing.currentDistMeters = targetDistMeters
        existing.currentLat = targetLat
        existing.currentLon = targetLon
        existing.currentBearing = targetBearing
      } else if (switchingReversalMode || shapeChanged) {
        // When entering/exiting a terminal crossover or flipping GO <-> RETURN, sync track distance
        // softly without resetting the smoothed world-space lat/lon/bearing pose.
        existing.currentDistMeters = targetDistMeters
      }
    }

    for (const id of trainsById.keys()) {
      if (!seenIds.has(id)) {
        trainsById.delete(id)
      }
    }
  }

  const sampleSingle = (
    state: TrainMotionState,
    nowMs: number,
    dtSec: number,
  ): InterpolatedFleetTrain | null => {
    if (nowMs - state.record.observedAtMs > staleAfterMs) {
      trainsById.delete(state.record.id)
      return null
    }

    const isReversing = Boolean(state.record.isReversing)
    const track =
      !isReversing && state.shapeId
        ? (canonicalTracksByShapeId.get(state.shapeId) ?? shapeCache.get(state.shapeId))
        : undefined
    const elapsedSinceObsSec =
      state.record.status === 'IN_PROGRESS' && state.record.speedKmh > 0.5
        ? Math.max(0, Math.min(MAX_EXTRAPOLATION_SEC, (nowMs - state.record.observedAtMs) / 1000))
        : 0
    const rawAdvance = elapsedSinceObsSec * (state.record.speedKmh / 3.6)
    const maxAdvance =
      state.record.nextStopDistanceMeters !== undefined
        ? Math.max(0, state.record.nextStopDistanceMeters)
        : rawAdvance
    const advanceMeters = Math.min(rawAdvance, maxAdvance)

    if (isReversing && state.record.consistCars && state.record.consistCars.length > 0) {
      const predictedPos =
        advanceMeters > 0 && state.record.reversalPhase !== 'reversing_pause'
          ? advanceGeoPosition(state.targetLat, state.targetLon, state.targetBearing, advanceMeters)
          : { lat: state.targetLat, lon: state.targetLon }
      if (dtSec > 0) {
        state.currentLat = dampScalar(state.currentLat, predictedPos.lat, 5.5, dtSec)
        state.currentLon = dampScalar(state.currentLon, predictedPos.lon, 5.5, dtSec)
        state.currentBearing = dampAngle(state.currentBearing, state.targetBearing, 4.2, dtSec)
      } else {
        state.currentLat = predictedPos.lat
        state.currentLon = predictedPos.lon
        state.currentBearing = state.targetBearing
      }

      // Preserve exact canonical rail-locked carbody poses during crossover/cab-change pause
      // so the 3-car consist never twists sideways off the steel rails.
      const dLat = state.currentLat - state.targetLat
      const dLon = state.currentLon - state.targetLon
      const shiftActive =
        state.record.reversalPhase !== 'reversing_pause' &&
        Math.hypot(dLat, dLon) < 0.0005
      const cars = state.record.consistCars.map((car) => ({
        ...car,
        lat: shiftActive ? car.lat + dLat : car.lat,
        lon: shiftActive ? car.lon + dLon : car.lon,
      }))

      return {
        record: state.record,
        lat: state.currentLat,
        lon: state.currentLon,
        bearing: state.currentBearing,
        cars,
      }
    }

    if (
      track &&
      state.targetDistMeters !== undefined &&
      state.currentDistMeters !== undefined
    ) {
      const predictedDist = Math.min(
        track.totalLengthMeters,
        state.targetDistMeters + advanceMeters,
      )
      state.currentDistMeters =
        dtSec > 0 ? dampScalar(state.currentDistMeters, predictedDist, 4.5, dtSec) : predictedDist

      const sampled = sampleTrackPolyline(
        track.coords,
        track.cumDistMeters,
        state.currentDistMeters,
      )
      state.currentLat = sampled.lat
      state.currentLon = sampled.lon
      state.currentBearing = sampled.bearing

      return {
        record: state.record,
        lat: sampled.lat,
        lon: sampled.lon,
        bearing: sampled.bearing,
        distMeters: state.currentDistMeters,
        cars: buildCars(state, sampled.lat, sampled.lon, sampled.bearing, state.currentDistMeters),
      }
    }

    const predictedPos =
      advanceMeters > 0
        ? advanceGeoPosition(state.targetLat, state.targetLon, state.targetBearing, advanceMeters)
        : { lat: state.targetLat, lon: state.targetLon }
    if (dtSec > 0) {
      state.currentLat = dampScalar(state.currentLat, predictedPos.lat, 4.5, dtSec)
      state.currentLon = dampScalar(state.currentLon, predictedPos.lon, 4.5, dtSec)
      state.currentBearing = dampAngle(state.currentBearing, state.targetBearing, 6.0, dtSec)
    } else {
      state.currentLat = predictedPos.lat
      state.currentLon = predictedPos.lon
      state.currentBearing = state.targetBearing
    }

    return {
      record: state.record,
      lat: state.currentLat,
      lon: state.currentLon,
      bearing: state.currentBearing,
      cars: buildCars(state, state.currentLat, state.currentLon, state.currentBearing, undefined),
    }
  }

  const setDeterministicEvaluator: MetroFleetMotionEngine['setDeterministicEvaluator'] = (
    evaluator,
    shapes,
    lines,
  ) => {
    const sameInputs =
      evaluator === deterministicEvaluator &&
      shapes === registeredShapes &&
      lines === registeredLines
    if (sameInputs) return
    deterministicEvaluator = evaluator
    lastEvalMs = -Infinity
    cachedEvalTrains = []
    if (shapes) registerCanonicalTracks(shapes, lines)
  }

  const sampleAt: MetroFleetMotionEngine['sampleAt'] = (nowMs, dtSec) => {
    const direct = buildDeterministicSample(nowMs)
    if (direct) return direct
    const out: InterpolatedFleetTrain[] = []
    for (const state of trainsById.values()) {
      const sampled = sampleSingle(state, nowMs, dtSec)
      if (sampled) out.push(sampled)
    }
    out.sort((a, b) => a.record.lineId.localeCompare(b.record.lineId) || a.record.id.localeCompare(b.record.id))
    return out
  }

  const getTrainById: MetroFleetMotionEngine['getTrainById'] = (
    trainId,
    nowMs = Date.now(),
  ) => {
    const direct = buildDeterministicSample(nowMs)
    if (direct) return direct.find((t) => t.record.id === trainId)
    const state = trainsById.get(trainId)
    if (!state) return undefined
    return sampleSingle(state, nowMs, 0) ?? undefined
  }

  const isStale: MetroFleetMotionEngine['isStale'] = (nowMs = Date.now()) => {
    if (lastStatus === 'error') return true
    if (lastSnapshotMs === 0) return false
    return nowMs - lastSnapshotMs > staleAfterMs
  }

  const clear = () => {
    trainsById.clear()
    shapeCache.clear()
    canonicalTracksByShapeId.clear()
    registeredShapes = undefined
    registeredLines = undefined
    deterministicEvaluator = undefined
    lastEvalMs = -Infinity
    cachedEvalTrains = []
    lastSnapshotMs = 0
    lastStatus = 'ok'
  }

  return {
    updateSnapshot,
    setDeterministicEvaluator,
    sampleAt,
    getTrainById,
    isStale,
    clear,
  }
}

function resolveLineGrade(line: MetroLine, network: MetroNetworkSnapshot): MetroInfrastructureGrade {
  const matchingSeg = network.segments.find((seg) => seg.lineId === line.id) as
    | ((typeof network.segments)[number] & { grade?: string })
    | undefined
  if (matchingSeg?.grade === 'elevated') return 'elevated'
  if (matchingSeg?.grade === 'underground') return 'underground'
  if (
    line.id === 'pink' &&
    line.status === 'PARTIALLY_OPERATIONAL' &&
    line.operationalNote?.toLowerCase().includes('operational elevated section')
  ) {
    return 'elevated'
  }
  return 'neutral'
}

/**
 * Builds one 3D track geometry per operational Metro line using the primary directional shape
 * and station coordinates from network.json + shapes.json.
 */
export function buildMetroNetworkTrackGeometries(
  network: MetroNetworkSnapshot,
  shapes: MetroShapesMap,
  infrastructure?: MetroInfrastructureSnapshot,
): MetroLegTrackGeometry[] {
  const stationsById = new Map<string, MetroStation>(
    network.stations.map((station) => [station.id, station]),
  )
  const tracks: MetroLegTrackGeometry[] = []

  for (const line of network.lines) {
    if (!isLineVisible(line) || !line.isJourneyEnabled) continue

    const primaryDir = line.directions[0]
    const stationIds =
      primaryDir && primaryDir.stationIds.length >= 2 ? primaryDir.stationIds : line.stationIds
    if (stationIds.length < 2) continue

    const doubleTrackPair = buildLineDoubleTrackPair(line, shapes, { filletCurves: true })
    let coords: [number, number][] = []
    let goTrackCoords: [number, number][] | undefined
    let returnTrackCoords: [number, number][] | undefined
    let geometrySource: 'shape' | 'stations' | 'none' = 'none'

    if (doubleTrackPair) {
      coords = doubleTrackPair.centerlineCoords
      goTrackCoords = doubleTrackPair.goTrack.coords
      returnTrackCoords = doubleTrackPair.returnTrack.coords
      geometrySource = 'shape'
    }

    if (coords.length < 2) {
      const fallbackCoords = stationIds
        .map((sid) => stationsById.get(sid))
        .filter((s): s is MetroStation => Boolean(s))
        .map((s) => [s.lon, s.lat] as [number, number])
      if (fallbackCoords.length >= 2) {
        coords = cleanMetroGeoCenterline(fallbackCoords, { filletCurves: true })
        goTrackCoords = offsetGeoPolyline(coords, -METRO_TRACK_HALF_SPACING_METERS)
        returnTrackCoords = offsetGeoPolyline(coords, METRO_TRACK_HALF_SPACING_METERS).reverse()
        geometrySource = 'stations'
      }
    }

    if (coords.length < 2) continue

    const cumDistMeters = buildCumulativeDistances(coords)
    const totalLengthMeters = cumDistMeters[cumDistMeters.length - 1] ?? 0
    const stationIndices: number[] = []
    const stationDistMeters: number[] = []

    let searchFrom = 0
    for (let i = 0; i < stationIds.length; i++) {
      if (i === 0) {
        stationIndices.push(0)
        stationDistMeters.push(0)
        continue
      }
      if (i === stationIds.length - 1) {
        stationIndices.push(coords.length - 1)
        stationDistMeters.push(totalLengthMeters)
        continue
      }
      const st = stationsById.get(stationIds[i]!)
      if (!st) {
        stationIndices.push(searchFrom)
        stationDistMeters.push(stationDistMeters[i - 1] ?? 0)
        continue
      }
      const matchedIdx = nearestCoordIndexRange(coords, [st.lon, st.lat], searchFrom)
      searchFrom = matchedIdx
      const d = Math.max(stationDistMeters[i - 1] ?? 0, cumDistMeters[matchedIdx] ?? 0)
      stationIndices.push(matchedIdx)
      stationDistMeters.push(d)
    }

    const stationCoords = stationIds.map((sid, i) => {
      const st = stationsById.get(sid)
      const d = stationDistMeters[i] ?? 0
      const sampled = sampleTrackPolyline(coords, cumDistMeters, d)
      return {
        stationId: sid,
        name: st?.name ?? sid,
        lat: st?.lat ?? sampled.lat,
        lon: st?.lon ?? sampled.lon,
        distMeters: d,
        bearing: sampled.bearing,
      }
    })

    const baseGrade = resolveLineGrade(line, network)
    const corridorProfile = infrastructure?.corridors.find((c) => c.lineId === line.id)
    const elevationSampler = corridorProfile
      ? buildTrackElevationSampler({
          lineId: line.id,
          coords,
          cumDistMeters,
          stationsById,
          profile: corridorProfile,
          fallbackGrade: baseGrade,
        })
      : undefined
    const grade: MetroInfrastructureGrade = elevationSampler
      ? elevationSampler.hasElevated
        ? 'elevated'
        : baseGrade === 'neutral' &&
            elevationSampler.knots.some((k) => k.structure === 'underground')
          ? 'underground'
          : baseGrade
      : baseGrade

    tracks.push({
      legIndex: tracks.length,
      lineId: line.id,
      color: line.color,
      coords,
      cumDistMeters,
      totalLengthMeters,
      stationIndices,
      stationDistMeters,
      stationCoords,
      geometrySource,
      grade,
      elevationSampler,
      corridorProfile,
      direction: '0',
      trackRole: 'go',
      trackId: `${line.id}-corridor`,
      trackOffsetMeters: 0,
      trackSpacingMeters: METRO_DOUBLE_TRACK_SPACING_METERS,
      centerlineCoords: coords,
      centerlineCumDistMeters: cumDistMeters,
      goTrackCoords,
      returnTrackCoords,
    })
  }

  return tracks
}

export { geoBearingBetween }
