import { decodePolyline } from '../../core/polyline.ts'
import {
  advanceGeoPosition,
  geoBearingBetween,
  geoDistanceMeters,
  type JourneyTrackingState,
  type TrackingSource,
  type TrackingStatus,
} from '../../core/tracking.ts'
import {
  buildTrackElevationSampler,
  type TrackElevationSampler,
} from './metro-elevation.ts'
import {
  buildLineDoubleTrackPair,
  cleanMetroGeoCenterline,
  METRO_DOUBLE_TRACK_SPACING_METERS,
  METRO_TRACK_HALF_SPACING_METERS,
  offsetGeoPolyline,
  type MetroTrackDirection,
  type MetroTrackRole,
} from './metro-track-geometry.ts'
import type {
  MetroCorridorProfile,
  MetroInfrastructureSnapshot,
} from './metro-infrastructure.types.ts'
import {
  getActiveMetroServiceIds,
  type MetroInterchangeInfo,
  type MetroJourneyOption,
  type MetroRouteLeg,
} from './metro-routing.ts'
import type {
  MetroLine,
  MetroNetworkSnapshot,
  MetroScheduleSnapshot,
  MetroShapesMap,
  MetroStation,
} from './metro.types.ts'

export type MetroInfrastructureGrade = 'elevated' | 'underground' | 'neutral'

export type MetroLegTrackGeometry = {
  legIndex: number
  lineId: string
  color: string
  /** Track geometry oriented in the train's travel direction (GO/RETURN offset track for journey legs; centerline for corridor records). */
  coords: [number, number][]
  cumDistMeters: number[]
  totalLengthMeters: number
  stationIndices: number[]
  stationDistMeters: number[]
  stationCoords: {
    stationId: string
    name: string
    lat: number
    lon: number
    distMeters: number
    bearing: number
  }[]
  geometrySource: 'shape' | 'stations' | 'none'
  grade: MetroInfrastructureGrade
  elevationSampler?: TrackElevationSampler
  corridorProfile?: MetroCorridorProfile
  direction?: MetroTrackDirection
  trackRole?: MetroTrackRole
  trackId?: string
  trackOffsetMeters?: number
  trackSpacingMeters?: number
  /** Cleaned Z-shape-free corridor centerline (shared by viaduct, piers, and platforms). */
  centerlineCoords?: [number, number][]
  centerlineCumDistMeters?: number[]
  /** Independent parallel GO track (direction '0', A -> B). */
  goTrackCoords?: [number, number][]
  /** Independent parallel RETURN track (direction '1', B -> A). */
  returnTrackCoords?: [number, number][]
}

export type MetroTrackingState = JourneyTrackingState & {
  mode: 'metro'
  journeyId: string
  originStationId: string
  destinationStationId: string
  currentStationId?: string
  previousStationId?: string
  nextStationId?: string
  nextStopDistanceMeters?: number
  completedStationIds: string[]
  remainingStationIds: string[]
  progressPercentage: number
  estimatedSpeedKmh?: number
  trackingSource: TrackingSource
  status: TrackingStatus
  activeLegIndex: number
  activeLineId?: string
  activeLegDistanceMeters: number
  isTransferring: boolean
  activeInterchange?: MetroInterchangeInfo
  journeyTimeSec: number
  journeyStartSec?: number
  journeyEndSec?: number
  estimatedArrivalSec?: number
  geometrySource: 'shape' | 'stations' | 'none'
  statusMessage: string
  updatedAtMs: number
}

type LegScheduleTimeline = {
  leg: MetroRouteLeg
  track: MetroLegTrackGeometry
  stationArrSec: number[]
  stationDepSec: number[]
  departureSec: number
  arrivalSec: number
  hasEstimatedTiming: boolean
}

export type MetroPositionEstimator = {
  journeyId: string
  isAvailable: boolean
  trackingSource: TrackingSource
  geometrySource: 'shape' | 'stations' | 'none'
  unavailableReason?: string
  journeyStartSec?: number
  journeyEndSec?: number
  totalDistanceMeters: number
  tracks: MetroLegTrackGeometry[]
  estimateAt: (journeyTimeSec: number, updatedAtMs?: number) => MetroTrackingState
  getConsistCarsAt: (
    journeyTimeSec: number,
    carCount?: number,
    carSpacingMeters?: number,
  ) => {
    lat: number
    lon: number
    bearing: number
    lineId: string
    zMeters?: number
    pitchRad?: number
  }[]
}

const MAX_METRO_SPEED_KMH = 90
const MIN_RAMP_FRACTION = 0.14
const MAX_RAMP_FRACTION = 0.32
const TARGET_RAMP_SEC = 22

export function nearestCoordIndexRange(
  coords: readonly [number, number][],
  target: [number, number],
  fromIdx = 0,
): number {
  let bestIdx = Math.max(0, Math.min(coords.length - 1, fromIdx))
  let bestDist = Infinity
  for (let i = bestIdx; i < coords.length; i++) {
    const dx = coords[i]![0] - target[0]
    const dy = coords[i]![1] - target[1]
    const distSq = dx * dx + dy * dy
    if (distSq < bestDist) {
      bestDist = distSq
      bestIdx = i
    }
  }
  return bestIdx
}

export function buildCumulativeDistances(coords: readonly [number, number][]): number[] {
  const cum = new Array<number>(coords.length).fill(0)
  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1]!
    const curr = coords[i]!
    cum[i] =
      cum[i - 1]! +
      geoDistanceMeters({ lat: prev[1], lon: prev[0] }, { lat: curr[1], lon: curr[0] })
  }
  return cum
}

function interpolateCoordAtDistance(
  coords: readonly [number, number][],
  cumDist: readonly number[],
  clampedMeters: number,
): { lat: number; lon: number; segIdx: number } {
  let lo = 0
  let hi = cumDist.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (cumDist[mid]! <= clampedMeters) lo = mid
    else hi = mid - 1
  }
  const d0 = cumDist[lo]!
  const d1 = cumDist[lo + 1]!
  const segLen = d1 - d0
  const a = coords[lo]!
  const b = coords[lo + 1]!
  const t = segLen > 0 ? Math.max(0, Math.min(1, (clampedMeters - d0) / segLen)) : 0
  return {
    lat: a[1] + (b[1] - a[1]) * t,
    lon: a[0] + (b[0] - a[0]) * t,
    segIdx: lo,
  }
}

export function sampleTrackPolyline(
  coords: readonly [number, number][],
  cumDist: readonly number[],
  distanceMeters: number,
  options?: { allowExtrapolation?: boolean },
): { lat: number; lon: number; bearing: number; clampedMeters: number } {
  if (coords.length === 0) {
    return { lat: 0, lon: 0, bearing: 0, clampedMeters: 0 }
  }
  if (coords.length === 1) {
    return { lat: coords[0]![1], lon: coords[0]![0], bearing: 0, clampedMeters: 0 }
  }
  const total = cumDist[cumDist.length - 1] ?? 0
  const clamped = Math.max(0, Math.min(total, distanceMeters))

  if (total <= 0) {
    const first = coords[0]!
    const last = coords[coords.length - 1]!
    return {
      lat: first[1],
      lon: first[0],
      bearing: geoBearingBetween({ lat: first[1], lon: first[0] }, { lat: last[1], lon: last[0] }),
      clampedMeters: 0,
    }
  }

  if (options?.allowExtrapolation && distanceMeters < 0) {
    const start = { lat: coords[0]![1], lon: coords[0]![0] }
    const ahead = interpolateCoordAtDistance(coords, cumDist, Math.min(total, 12))
    let entryBearing = 0
    if (geoDistanceMeters(start, ahead) > 0.2) {
      entryBearing = geoBearingBetween(start, ahead)
    } else {
      const b = coords[1]!
      entryBearing = geoBearingBetween(start, { lat: b[1], lon: b[0] })
    }
    const pos = advanceGeoPosition(
      start.lat,
      start.lon,
      (entryBearing + 180) % 360,
      Math.abs(distanceMeters),
    )
    return { lat: pos.lat, lon: pos.lon, bearing: entryBearing, clampedMeters: 0 }
  }

  if (options?.allowExtrapolation && distanceMeters > total) {
    const endCoord = coords[coords.length - 1]!
    const end = { lat: endCoord[1], lon: endCoord[0] }
    const back = interpolateCoordAtDistance(coords, cumDist, Math.max(0, total - 12))
    let exitBearing = 0
    if (geoDistanceMeters(back, end) > 0.2) {
      exitBearing = geoBearingBetween(back, end)
    } else {
      const a = coords[coords.length - 2]!
      exitBearing = geoBearingBetween({ lat: a[1], lon: a[0] }, end)
    }
    const pos = advanceGeoPosition(end.lat, end.lon, exitBearing, distanceMeters - total)
    return { lat: pos.lat, lon: pos.lon, bearing: exitBearing, clampedMeters: total }
  }

  const center = interpolateCoordAtDistance(coords, cumDist, clamped)
  // Smooth chord tangent over ±12m eliminates abrupt bearing steps at polyline vertices.
  const backDist = Math.max(0, clamped - 12)
  const aheadDist = Math.min(total, clamped + 12)
  const back = interpolateCoordAtDistance(coords, cumDist, backDist)
  const ahead = interpolateCoordAtDistance(coords, cumDist, aheadDist)

  let bearing = 0
  if (geoDistanceMeters(back, ahead) > 0.2) {
    bearing = geoBearingBetween(back, ahead)
  } else {
    const a = coords[center.segIdx]!
    const b = coords[center.segIdx + 1]!
    bearing = geoBearingBetween({ lat: a[1], lon: a[0] }, { lat: b[1], lon: b[0] })
  }

  return { lat: center.lat, lon: center.lon, bearing, clampedMeters: clamped }
}

/** Part of a polyline between two along-track distances, with exact interpolated end points. */
export function sliceGeoPolyline(
  coords: readonly [number, number][],
  cumDist: readonly number[],
  from: number,
  to: number,
): [number, number][] {
  const at = (d: number): [number, number] => {
    const p = sampleTrackPolyline(coords, cumDist, d)
    return [p.lon, p.lat]
  }
  return [
    at(from),
    ...coords.filter((_, i) => cumDist[i]! > from + 0.5 && cumDist[i]! < to - 0.5),
    at(to),
  ]
}

function resolveVerifiedLegGrade(
  line: MetroLine | undefined,
  network: MetroNetworkSnapshot,
  leg: MetroRouteLeg,
): MetroInfrastructureGrade {
  // Only expose elevated/underground infrastructure where verified metadata explicitly confirms it.
  const matchingSeg = network.segments.find(
    (seg) =>
      seg.lineId === leg.lineId && leg.stationIds.every((sid) => seg.stationIds.includes(sid)),
  ) as ((typeof network.segments)[number] & { grade?: string }) | undefined

  if (matchingSeg?.grade === 'elevated') return 'elevated'
  if (matchingSeg?.grade === 'underground') return 'underground'
  if (
    line?.id === 'pink' &&
    line.status === 'PARTIALLY_OPERATIONAL' &&
    line.operationalNote?.toLowerCase().includes('operational elevated section')
  ) {
    return 'elevated'
  }
  return 'neutral'
}

export function buildLegTrackGeometry(
  leg: MetroRouteLeg,
  legIndex: number,
  network: MetroNetworkSnapshot,
  shapes: MetroShapesMap,
  stationsById: Map<string, MetroStation>,
  linesById: Map<string, MetroLine>,
  infrastructure?: MetroInfrastructureSnapshot,
): MetroLegTrackGeometry {
  const line = linesById.get(leg.lineId)
  const color = line?.color ?? '#168567'
  const baseGrade = resolveVerifiedLegGrade(line, network, leg)
  const corridorProfile = infrastructure?.corridors.find((c) => c.lineId === leg.lineId)

  const board = stationsById.get(leg.boardStationId)
  const alight = stationsById.get(leg.alightStationId)
  const encoded = leg.shapeId ? shapes[leg.shapeId] : undefined

  let coords: [number, number][] = []
  let centerlineCoords: [number, number][] = []
  let goTrackCoords: [number, number][] | undefined
  let returnTrackCoords: [number, number][] | undefined
  let trackOffsetMeters = 0
  let geometrySource: 'shape' | 'stations' | 'none' = 'none'
  const direction: MetroTrackDirection = leg.direction === '1' ? '1' : '0'
  const trackRole: MetroTrackRole = direction === '1' ? 'return' : 'go'

  const doubleTrackPair = line ? buildLineDoubleTrackPair(line, shapes, { filletCurves: true }) : null

  if (doubleTrackPair && board && alight) {
    // Slice strictly along the cleaned canonical centerline first, then derive the
    // exact directional track slice (GO = -2.1m, RETURN = +2.1m reversed) so both
    // directions stay aligned to the exact same physical double-track viaduct.
    const fullCenter = doubleTrackPair.centerlineCoords
    const startIdx = nearestCoordIndexRange(fullCenter, [board.lon, board.lat], 0)
    const endIdx = nearestCoordIndexRange(fullCenter, [alight.lon, alight.lat], 0)
    const lo = Math.min(startIdx, endIdx)
    const hi = Math.max(startIdx, endIdx)
    const isForward = startIdx <= endIdx

    if (hi > lo) {
      const centerSliceForward = fullCenter.slice(lo, hi + 1)
      centerlineCoords = isForward ? centerSliceForward : [...centerSliceForward].reverse()

      if (doubleTrackPair.usesSharedCenterline) {
        const goSliceForward = doubleTrackPair.goTrack.coords.slice(lo, hi + 1)
        const retSliceForward = [...doubleTrackPair.returnTrack.coords]
          .reverse()
          .slice(lo, hi + 1)
        goTrackCoords = goSliceForward
        returnTrackCoords = [...retSliceForward].reverse()
        coords = isForward ? goSliceForward : [...retSliceForward].reverse()
        trackOffsetMeters = isForward
          ? -METRO_TRACK_HALF_SPACING_METERS
          : METRO_TRACK_HALF_SPACING_METERS
      } else {
        const dirFull =
          direction === '1' ? doubleTrackPair.returnTrack.coords : doubleTrackPair.goTrack.coords
        const ds = nearestCoordIndexRange(dirFull, [board.lon, board.lat], 0)
        const de = nearestCoordIndexRange(dirFull, [alight.lon, alight.lat], 0)
        coords =
          ds < de
            ? dirFull.slice(ds, de + 1)
            : ds > de
              ? dirFull.slice(de, ds + 1).reverse()
              : []
        goTrackCoords = doubleTrackPair.goTrack.coords
        returnTrackCoords = doubleTrackPair.returnTrack.coords
      }
      if (coords.length >= 2) {
        geometrySource = 'shape'
      }
    }
  }

  if (coords.length < 2 && encoded && board && alight) {
    const decoded = decodePolyline(encoded)
    if (decoded.length >= 2) {
      const startIdx = nearestCoordIndexRange(decoded, [board.lon, board.lat], 0)
      const endIdx = nearestCoordIndexRange(decoded, [alight.lon, alight.lat], 0)
      let sliced: [number, number][] = []
      if (startIdx < endIdx) {
        sliced = decoded.slice(startIdx, endIdx + 1)
      } else if (startIdx > endIdx) {
        sliced = decoded.slice(endIdx, startIdx + 1).reverse()
      }
      if (sliced.length >= 2) {
        centerlineCoords = cleanMetroGeoCenterline(sliced, { filletCurves: true })
        coords = offsetGeoPolyline(centerlineCoords, -METRO_TRACK_HALF_SPACING_METERS)
        trackOffsetMeters = direction === '1' ? METRO_TRACK_HALF_SPACING_METERS : -METRO_TRACK_HALF_SPACING_METERS
        geometrySource = 'shape'
      }
    }
  }

  if (coords.length < 2) {
    const stationPoints = leg.stationIds
      .map((sid) => stationsById.get(sid))
      .filter((st): st is MetroStation => Boolean(st))
      .map((st) => [st.lon, st.lat] as [number, number])
    if (stationPoints.length >= 2) {
      centerlineCoords = cleanMetroGeoCenterline(stationPoints, { filletCurves: true })
      coords = offsetGeoPolyline(centerlineCoords, -METRO_TRACK_HALF_SPACING_METERS)
      trackOffsetMeters = direction === '1' ? METRO_TRACK_HALF_SPACING_METERS : -METRO_TRACK_HALF_SPACING_METERS
      geometrySource = 'stations'
    }
  }

  const cumDistMeters = buildCumulativeDistances(coords)
  const centerlineCumDistMeters =
    centerlineCoords.length >= 2 ? buildCumulativeDistances(centerlineCoords) : cumDistMeters
  const totalLengthMeters = cumDistMeters[cumDistMeters.length - 1] ?? 0
  const stationIndices: number[] = []
  const stationDistMeters: number[] = []

  if (coords.length >= 2) {
    let searchFrom = 0
    for (let i = 0; i < leg.stationIds.length; i++) {
      if (i === 0) {
        stationIndices.push(0)
        stationDistMeters.push(0)
        continue
      }
      if (i === leg.stationIds.length - 1) {
        stationIndices.push(coords.length - 1)
        stationDistMeters.push(totalLengthMeters)
        continue
      }
      const st = stationsById.get(leg.stationIds[i]!)
      if (!st) {
        const prevD = stationDistMeters[i - 1] ?? 0
        stationIndices.push(searchFrom)
        stationDistMeters.push(prevD)
        continue
      }
      const matchedIdx = nearestCoordIndexRange(coords, [st.lon, st.lat], searchFrom)
      searchFrom = matchedIdx
      const d = Math.max(stationDistMeters[i - 1] ?? 0, cumDistMeters[matchedIdx] ?? 0)
      stationIndices.push(matchedIdx)
      stationDistMeters.push(d)
    }
  }

  const stationCoords = leg.stationIds.map((sid, i) => {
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

  const fullLineCoords = doubleTrackPair?.centerlineCoords
  const fullLineCumDistMeters =
    fullLineCoords && fullLineCoords.length >= 2
      ? buildCumulativeDistances(fullLineCoords)
      : undefined

  const elevationSampler = corridorProfile
    ? buildTrackElevationSampler({
        lineId: leg.lineId,
        coords: centerlineCoords.length >= 2 ? centerlineCoords : coords,
        cumDistMeters: centerlineCoords.length >= 2 ? centerlineCumDistMeters : cumDistMeters,
        stationsById,
        profile: corridorProfile,
        fallbackGrade: baseGrade,
        fullLineCoords,
        fullLineCumDistMeters,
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

  return {
    legIndex,
    lineId: leg.lineId,
    color,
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
    direction,
    trackRole,
    trackId: `${leg.lineId}-${trackRole}`,
    trackOffsetMeters,
    trackSpacingMeters: METRO_DOUBLE_TRACK_SPACING_METERS,
    centerlineCoords: centerlineCoords.length >= 2 ? centerlineCoords : coords,
    centerlineCumDistMeters,
    goTrackCoords,
    returnTrackCoords,
  }
}

export function interpolateSegmentMotion(
  elapsedSec: number,
  durationSec: number,
  segmentDistMeters: number,
): { distMeters: number; speedKmh: number } {
  if (durationSec <= 0 || segmentDistMeters <= 0) {
    return { distMeters: elapsedSec >= durationSec ? segmentDistMeters : 0, speedKmh: 0 }
  }
  const u = Math.max(0, Math.min(1, elapsedSec / durationSec))
  if (u <= 0) return { distMeters: 0, speedKmh: 0 }
  if (u >= 1) return { distMeters: segmentDistMeters, speedKmh: 0 }

  // Smooth C1-velocity / C2-position raised-cosine S-curve profile:
  // zero acceleration/jerk discontinuity at station departure, cruise entry, braking, and arrival.
  // Exact integral over [0, 1] equals (1 - r), guaranteeing exact scheduled arrival timing.
  const r =
    durationSec < 12
      ? 0.45
      : Math.max(MIN_RAMP_FRACTION, Math.min(MAX_RAMP_FRACTION, TARGET_RAMP_SEC / durationSec))
  const norm = 1 - r
  const vMaxMs = segmentDistMeters / (durationSec * norm)
  let frac: number
  let speedMs: number

  if (u < r) {
    const theta = (Math.PI * u) / r
    frac = (u * 0.5 - (r / (2 * Math.PI)) * Math.sin(theta)) / norm
    speedMs = vMaxMs * 0.5 * (1 - Math.cos(theta))
  } else if (u <= 1 - r) {
    frac = (u - r * 0.5) / norm
    speedMs = vMaxMs
  } else {
    const w = 1 - u
    const theta = (Math.PI * w) / r
    frac = 1 - (w * 0.5 - (r / (2 * Math.PI)) * Math.sin(theta)) / norm
    speedMs = vMaxMs * 0.5 * (1 - Math.cos(theta))
  }

  return {
    distMeters: segmentDistMeters * Math.max(0, Math.min(1, frac)),
    speedKmh: Math.min(MAX_METRO_SPEED_KMH, Math.max(0, speedMs * 3.6)),
  }
}

function resolveLegStopTimes(
  leg: MetroRouteLeg,
  track: MetroLegTrackGeometry,
  schedules: MetroScheduleSnapshot | undefined,
): {
  valid: boolean
  stationArrSec: number[]
  stationDepSec: number[]
  departureSec: number
  arrivalSec: number
  hasEstimatedTiming: boolean
  reason?: string
} {
  if (!schedules) {
    return {
      valid: false,
      stationArrSec: [],
      stationDepSec: [],
      departureSec: 0,
      arrivalSec: 0,
      hasEstimatedTiming: true,
      reason: 'Metro timetable data is not loaded.',
    }
  }

  if (
    leg.departureSec === undefined ||
    leg.arrivalSec === undefined ||
    !Number.isFinite(leg.departureSec) ||
    !Number.isFinite(leg.arrivalSec) ||
    leg.arrivalSec <= leg.departureSec
  ) {
    return {
      valid: false,
      stationArrSec: [],
      stationDepSec: [],
      departureSec: 0,
      arrivalSec: 0,
      hasEstimatedTiming: true,
      reason: 'Schedule departure and arrival times are missing for this Metro journey.',
    }
  }

  const trip = leg.tripId ? schedules.trips.find((t) => t.id === leg.tripId) : undefined
  const pattern = schedules.patterns.find((p) => p.id === leg.patternId)

  if (trip && pattern) {
    // Locate the contiguous leg.stationIds slice within pattern.stationIds
    let matchStart = -1
    for (let i = 0; i <= pattern.stationIds.length - leg.stationIds.length; i++) {
      let allMatch = true
      for (let j = 0; j < leg.stationIds.length; j++) {
        if (pattern.stationIds[i + j] !== leg.stationIds[j]) {
          allMatch = false
          break
        }
      }
      if (allMatch) {
        matchStart = i
        break
      }
    }

    if (matchStart !== -1) {
      const boardPair = trip.times[matchStart]
      const templateBoardDep = boardPair?.[1] ?? boardPair?.[0]
      if (templateBoardDep !== null && templateBoardDep !== undefined) {
        const deltaSec =
          trip.frequencies && trip.frequencies.length > 0 ? leg.departureSec - templateBoardDep : 0

        const arr: number[] = []
        const dep: number[] = []
        let allPresent = true

        for (let j = 0; j < leg.stationIds.length; j++) {
          const pair = trip.times[matchStart + j]
          if (!pair) {
            allPresent = false
            break
          }
          const rawArr = pair[0] ?? pair[1]
          const rawDep = pair[1] ?? pair[0]
          if (rawArr === null || rawDep === null) {
            allPresent = false
            break
          }
          const shiftedArr = rawArr + deltaSec
          const shiftedDep = Math.max(shiftedArr, rawDep + deltaSec)
          arr.push(shiftedArr)
          dep.push(shiftedDep)
        }

        if (allPresent && arr.length === leg.stationIds.length) {
          // Ensure strictly non-decreasing stop sequence times
          for (let j = 1; j < arr.length; j++) {
            if (arr[j]! < dep[j - 1]!) arr[j] = dep[j - 1]!
            if (dep[j]! < arr[j]!) dep[j] = arr[j]!
          }
          return {
            valid: true,
            stationArrSec: arr,
            stationDepSec: dep,
            departureSec: dep[0]!,
            arrivalSec: arr[arr.length - 1]!,
            hasEstimatedTiming: !leg.isScheduleExact || Boolean(trip.frequencies?.length),
          }
        }
      }
    }
  }

  // Fallback interpolation across stations when leg start/end exist without matching trip stop_times
  const totalDist = track.totalLengthMeters
  const span = leg.arrivalSec - leg.departureSec
  const arr: number[] = []
  const dep: number[] = []
  const count = leg.stationIds.length

  for (let i = 0; i < count; i++) {
    const ratio =
      totalDist > 0
        ? (track.stationDistMeters[i] ?? 0) / totalDist
        : count > 1
          ? i / (count - 1)
          : 0
    const t = Math.round(leg.departureSec + span * ratio)
    arr.push(t)
    dep.push(t)
  }

  return {
    valid: true,
    stationArrSec: arr,
    stationDepSec: dep,
    departureSec: leg.departureSec,
    arrivalSec: leg.arrivalSec,
    hasEstimatedTiming: true,
  }
}

export function createMetroPositionEstimator(params: {
  journey: MetroJourneyOption
  network: MetroNetworkSnapshot
  schedules?: MetroScheduleSnapshot
  shapes: MetroShapesMap
  infrastructure?: MetroInfrastructureSnapshot
  dateStr?: string
}): MetroPositionEstimator {
  const { journey, network, schedules, shapes, infrastructure, dateStr } = params
  const stationsById = new Map(network.stations.map((s) => [s.id, s]))
  const linesById = new Map(network.lines.map((l) => [l.id, l]))

  let unavailableReason: string | undefined

  if (!journey.legs.length || journey.orderedStationIds.length < 2) {
    unavailableReason = 'Selected Metro journey has insufficient route legs or stations.'
  }

  // Enforce GTFS calendar & exception validity when a service date is specified
  if (!unavailableReason && dateStr) {
    const activeServiceIds = getActiveMetroServiceIds(network, dateStr)
    if (activeServiceIds.size === 0) {
      unavailableReason = 'No Metro service calendars are active on this date.'
    } else if (schedules) {
      for (const leg of journey.legs) {
        if (!leg.tripId) continue
        const trip = schedules.trips.find((t) => t.id === leg.tripId)
        if (trip && !activeServiceIds.has(trip.serviceId)) {
          unavailableReason = 'Scheduled Metro trip does not operate on the selected service date.'
          break
        }
      }
    }
  }

  const tracks = journey.legs.map((leg, idx) =>
    buildLegTrackGeometry(leg, idx, network, shapes, stationsById, linesById, infrastructure),
  )

  if (
    !unavailableReason &&
    tracks.some((t) => t.geometrySource === 'none' || t.coords.length < 2)
  ) {
    unavailableReason = 'Reliable route geometry is unavailable for one or more Metro segments.'
  }

  const timelines: LegScheduleTimeline[] = []
  if (!unavailableReason) {
    for (let i = 0; i < journey.legs.length; i++) {
      const leg = journey.legs[i]!
      const track = tracks[i]!
      const resolved = resolveLegStopTimes(leg, track, schedules)
      if (!resolved.valid) {
        unavailableReason = resolved.reason ?? 'Schedule timing is unavailable for this journey.'
        break
      }
      timelines.push({
        leg,
        track,
        stationArrSec: resolved.stationArrSec,
        stationDepSec: resolved.stationDepSec,
        departureSec: resolved.departureSec,
        arrivalSec: resolved.arrivalSec,
        hasEstimatedTiming: resolved.hasEstimatedTiming,
      })
    }
  }

  const totalDistanceMeters = tracks.reduce((sum, t) => sum + t.totalLengthMeters, 0)
  const anyFallbackGeometry = tracks.some((t) => t.geometrySource === 'stations')
  const anyShapeGeometry = tracks.some((t) => t.geometrySource === 'shape')
  const geometrySource: 'shape' | 'stations' | 'none' = unavailableReason
    ? anyShapeGeometry
      ? 'shape'
      : anyFallbackGeometry
        ? 'stations'
        : 'none'
    : anyFallbackGeometry
      ? 'stations'
      : 'shape'

  const anyEstimatedTiming = timelines.some((tl) => tl.hasEstimatedTiming)
  const trackingSource: TrackingSource = unavailableReason
    ? 'UNAVAILABLE'
    : anyEstimatedTiming || anyFallbackGeometry
      ? 'ESTIMATED'
      : 'SCHEDULED'

  const journeyStartSec = timelines[0]?.departureSec
  const journeyEndSec = timelines.at(-1)?.arrivalSec

  const buildUnavailableState = (
    journeyTimeSec: number,
    updatedAtMs: number,
  ): MetroTrackingState => ({
    mode: 'metro',
    journeyId: journey.id,
    originStationId: journey.originStationId,
    destinationStationId: journey.destinationStationId,
    position: undefined,
    currentStopId: undefined,
    currentStationId: undefined,
    previousStationId: undefined,
    nextStopId: undefined,
    nextStationId: undefined,
    nextStopDistanceMeters: undefined,
    completedStationIds: [],
    remainingStationIds: [...journey.orderedStationIds],
    progressPercentage: 0,
    estimatedSpeedKmh: undefined,
    trackingSource: 'UNAVAILABLE',
    status: 'UPCOMING',
    activeLegIndex: 0,
    activeLineId: journey.legs[0]?.lineId,
    activeLegDistanceMeters: 0,
    isTransferring: false,
    journeyTimeSec,
    journeyStartSec,
    journeyEndSec,
    estimatedArrivalSec: journey.arrivalSec,
    geometrySource,
    statusMessage:
      unavailableReason ??
      'Schedule or route geometry data is currently unavailable for this Metro journey.',
    updatedAtMs,
  })

  const estimateAt = (journeyTimeSec: number, updatedAtMs = Date.now()): MetroTrackingState => {
    if (
      unavailableReason ||
      timelines.length === 0 ||
      journeyStartSec === undefined ||
      journeyEndSec === undefined
    ) {
      return buildUnavailableState(journeyTimeSec, updatedAtMs)
    }

    const originStation = journey.originStationId
    const destinationStation = journey.destinationStationId
    const sourceMessage =
      trackingSource === 'SCHEDULED'
        ? 'Position derived from BMRCL GTFS schedule and track geometry (no live train GPS).'
        : anyFallbackGeometry
          ? 'Position estimated from station coordinates and schedule (route shape unavailable).'
          : 'Position estimated from BMRCL service frequencies and track geometry.'

    // 1. Before departure
    if (journeyTimeSec < journeyStartSec) {
      const firstTrack = tracks[0]!
      const startSample = sampleTrackPolyline(firstTrack.coords, firstTrack.cumDistMeters, 0)
      const secondStationId = journey.orderedStationIds[1]
      const firstHopDist = firstTrack.stationDistMeters[1] ?? firstTrack.totalLengthMeters
      return {
        mode: 'metro',
        journeyId: journey.id,
        tripId: timelines[0]!.leg.tripId,
        originStationId: originStation,
        destinationStationId: destinationStation,
        position: {
          lat: startSample.lat,
          lon: startSample.lon,
          bearing: startSample.bearing,
          speedKmh: 0,
        },
        currentStopId: originStation,
        currentStationId: originStation,
        previousStationId: undefined,
        nextStopId: secondStationId,
        nextStationId: secondStationId,
        nextStopDistanceMeters: firstHopDist,
        completedStationIds: [],
        remainingStationIds: journey.orderedStationIds.slice(1),
        progressPercentage: 0,
        estimatedSpeedKmh: 0,
        trackingSource,
        status: 'UPCOMING',
        activeLegIndex: 0,
        activeLineId: timelines[0]!.leg.lineId,
        activeLegDistanceMeters: 0,
        isTransferring: false,
        journeyTimeSec,
        journeyStartSec,
        journeyEndSec,
        estimatedArrivalSec: journeyEndSec,
        geometrySource,
        statusMessage: sourceMessage,
        updatedAtMs,
      }
    }

    // 2. Completed at or after final arrival
    if (journeyTimeSec >= journeyEndSec) {
      const lastIdx = tracks.length - 1
      const lastTrack = tracks[lastIdx]!
      const endSample = sampleTrackPolyline(
        lastTrack.coords,
        lastTrack.cumDistMeters,
        lastTrack.totalLengthMeters,
      )
      return {
        mode: 'metro',
        journeyId: journey.id,
        tripId: timelines[lastIdx]!.leg.tripId,
        originStationId: originStation,
        destinationStationId: destinationStation,
        position: {
          lat: endSample.lat,
          lon: endSample.lon,
          bearing: endSample.bearing,
          speedKmh: 0,
        },
        currentStopId: destinationStation,
        currentStationId: destinationStation,
        previousStationId: journey.orderedStationIds.at(-2),
        nextStopId: undefined,
        nextStationId: undefined,
        nextStopDistanceMeters: 0,
        completedStationIds: [...journey.orderedStationIds],
        remainingStationIds: [],
        progressPercentage: 100,
        estimatedSpeedKmh: 0,
        trackingSource,
        status: 'COMPLETED',
        activeLegIndex: lastIdx,
        activeLineId: timelines[lastIdx]!.leg.lineId,
        activeLegDistanceMeters: lastTrack.totalLengthMeters,
        isTransferring: false,
        journeyTimeSec,
        journeyStartSec,
        journeyEndSec,
        estimatedArrivalSec: journeyEndSec,
        geometrySource,
        statusMessage: sourceMessage,
        updatedAtMs,
      }
    }

    // 3. Locate active leg or interchange transfer window
    let completedDistanceMeters = 0
    for (let legIdx = 0; legIdx < timelines.length; legIdx++) {
      const tl = timelines[legIdx]!
      const track = tl.track

      // Check interchange transfer window between previous leg and this leg
      if (legIdx > 0) {
        const prevTl = timelines[legIdx - 1]!
        if (journeyTimeSec >= prevTl.arrivalSec && journeyTimeSec < tl.departureSec) {
          const ix = journey.interchanges[legIdx - 1]
          const startSample = sampleTrackPolyline(track.coords, track.cumDistMeters, 0)
          const completed = collectCompletedStationsUpToLeg(
            timelines,
            legIdx - 1,
            prevTl.leg.stationIds.length - 1,
          )
          const remaining = collectRemainingStationsFromLeg(timelines, legIdx, 1)
          const nextSid = tl.leg.stationIds[1] ?? tl.leg.alightStationId
          const nextHopDist = track.stationDistMeters[1] ?? track.totalLengthMeters
          const progressPct =
            totalDistanceMeters > 0
              ? Math.min(100, Math.max(0, (completedDistanceMeters / totalDistanceMeters) * 100))
              : Math.min(
                  100,
                  Math.max(
                    0,
                    ((journeyTimeSec - journeyStartSec) /
                      Math.max(1, journeyEndSec - journeyStartSec)) *
                      100,
                  ),
                )

          return {
            mode: 'metro',
            journeyId: journey.id,
            tripId: tl.leg.tripId,
            originStationId: originStation,
            destinationStationId: destinationStation,
            position: {
              lat: startSample.lat,
              lon: startSample.lon,
              bearing: startSample.bearing,
              speedKmh: 0,
            },
            currentStopId: ix?.stationId ?? tl.leg.boardStationId,
            currentStationId: ix?.stationId ?? tl.leg.boardStationId,
            previousStationId: prevTl.leg.stationIds.at(-2) ?? prevTl.leg.boardStationId,
            nextStopId: nextSid,
            nextStationId: nextSid,
            nextStopDistanceMeters: nextHopDist,
            completedStationIds: completed,
            remainingStationIds: remaining,
            progressPercentage: Number(progressPct.toFixed(1)),
            estimatedSpeedKmh: 0,
            trackingSource,
            status: 'AT_STATION',
            activeLegIndex: legIdx,
            activeLineId: tl.leg.lineId,
            activeLegDistanceMeters: 0,
            isTransferring: true,
            activeInterchange: ix,
            journeyTimeSec,
            journeyStartSec,
            journeyEndSec,
            estimatedArrivalSec: journeyEndSec,
            geometrySource,
            statusMessage: sourceMessage,
            updatedAtMs,
          }
        }
      }

      if (journeyTimeSec >= tl.departureSec && journeyTimeSec < tl.arrivalSec) {
        const stationCount = tl.leg.stationIds.length
        for (let k = 0; k < stationCount; k++) {
          const arrK = tl.stationArrSec[k]!
          const depK = tl.stationDepSec[k]!

          // Dwell window or exact departure timestamp at station k
          if ((journeyTimeSec >= arrK && journeyTimeSec < depK) || journeyTimeSec === depK) {
            const legDist = track.stationDistMeters[k] ?? 0
            const sample = sampleTrackPolyline(track.coords, track.cumDistMeters, legDist)
            const nextInLeg = k + 1 < stationCount ? tl.leg.stationIds[k + 1] : undefined
            const nextHopDist = k + 1 < stationCount ? track.stationDistMeters[k + 1]! - legDist : 0
            const travelled = completedDistanceMeters + legDist
            const progressPct =
              totalDistanceMeters > 0
                ? Math.min(100, Math.max(0, (travelled / totalDistanceMeters) * 100))
                : ((journeyTimeSec - journeyStartSec) /
                    Math.max(1, journeyEndSec - journeyStartSec)) *
                  100

            return {
              mode: 'metro',
              journeyId: journey.id,
              tripId: tl.leg.tripId,
              originStationId: originStation,
              destinationStationId: destinationStation,
              position: { lat: sample.lat, lon: sample.lon, bearing: sample.bearing, speedKmh: 0 },
              currentStopId: tl.leg.stationIds[k],
              currentStationId: tl.leg.stationIds[k],
              previousStationId:
                k > 0
                  ? tl.leg.stationIds[k - 1]
                  : legIdx > 0
                    ? timelines[legIdx - 1]!.leg.stationIds.at(-2)
                    : undefined,
              nextStopId: nextInLeg,
              nextStationId: nextInLeg,
              nextStopDistanceMeters: Math.max(0, nextHopDist),
              completedStationIds: collectCompletedStationsUpToLeg(timelines, legIdx, k),
              remainingStationIds: collectRemainingStationsFromLeg(timelines, legIdx, k + 1),
              progressPercentage: Number(progressPct.toFixed(1)),
              estimatedSpeedKmh: 0,
              trackingSource,
              status: 'AT_STATION',
              activeLegIndex: legIdx,
              activeLineId: tl.leg.lineId,
              activeLegDistanceMeters: legDist,
              isTransferring: false,
              journeyTimeSec,
              journeyStartSec,
              journeyEndSec,
              estimatedArrivalSec: journeyEndSec,
              geometrySource,
              statusMessage: sourceMessage,
              updatedAtMs,
            }
          }

          // Moving segment between station k (depK) and station k+1 (arrNext)
          if (k + 1 < stationCount) {
            const arrNext = tl.stationArrSec[k + 1]!
            if (journeyTimeSec >= depK && journeyTimeSec < arrNext) {
              const distStart = track.stationDistMeters[k] ?? 0
              const distEnd = track.stationDistMeters[k + 1] ?? distStart
              const segDist = Math.max(0, distEnd - distStart)
              const motion = interpolateSegmentMotion(
                journeyTimeSec - depK,
                arrNext - depK,
                segDist,
              )
              const legDist = distStart + motion.distMeters
              const sample = sampleTrackPolyline(track.coords, track.cumDistMeters, legDist)
              const travelled = completedDistanceMeters + legDist
              const progressPct =
                totalDistanceMeters > 0
                  ? Math.min(100, Math.max(0, (travelled / totalDistanceMeters) * 100))
                  : ((journeyTimeSec - journeyStartSec) /
                      Math.max(1, journeyEndSec - journeyStartSec)) *
                    100

              const nearestIdx = motion.distMeters <= segDist * 0.5 ? k : k + 1
              return {
                mode: 'metro',
                journeyId: journey.id,
                tripId: tl.leg.tripId,
                originStationId: originStation,
                destinationStationId: destinationStation,
                position: {
                  lat: sample.lat,
                  lon: sample.lon,
                  bearing: sample.bearing,
                  speedKmh: Number(motion.speedKmh.toFixed(1)),
                },
                currentStopId: tl.leg.stationIds[nearestIdx],
                currentStationId: tl.leg.stationIds[nearestIdx],
                previousStationId: tl.leg.stationIds[k],
                nextStopId: tl.leg.stationIds[k + 1],
                nextStationId: tl.leg.stationIds[k + 1],
                nextStopDistanceMeters: Math.max(0, distEnd - legDist),
                completedStationIds: collectCompletedStationsUpToLeg(timelines, legIdx, k),
                remainingStationIds: collectRemainingStationsFromLeg(timelines, legIdx, k + 1),
                progressPercentage: Number(progressPct.toFixed(1)),
                estimatedSpeedKmh: Number(motion.speedKmh.toFixed(1)),
                trackingSource,
                status: 'IN_PROGRESS',
                activeLegIndex: legIdx,
                activeLineId: tl.leg.lineId,
                activeLegDistanceMeters: legDist,
                isTransferring: false,
                journeyTimeSec,
                journeyStartSec,
                journeyEndSec,
                estimatedArrivalSec: journeyEndSec,
                geometrySource,
                statusMessage: sourceMessage,
                updatedAtMs,
              }
            }
          }
        }
      }

      completedDistanceMeters += track.totalLengthMeters
    }

    return buildUnavailableState(journeyTimeSec, updatedAtMs)
  }

  const getConsistCarsAt = (
    journeyTimeSec: number,
    carCount = 3,
    carSpacingMeters = 16.5,
  ): {
    lat: number
    lon: number
    bearing: number
    lineId: string
    zMeters?: number
    pitchRad?: number
  }[] => {
    const state = estimateAt(journeyTimeSec)
    if (state.trackingSource === 'UNAVAILABLE' || !state.position) return []
    const track = tracks[state.activeLegIndex]
    if (!track || track.coords.length < 2) {
      return [
        {
          lat: state.position.lat,
          lon: state.position.lon,
          bearing: state.position.bearing ?? 0,
          lineId: state.activeLineId ?? journey.legs[0]?.lineId ?? '',
          zMeters: track?.elevationSampler ? track.elevationSampler.sampleAt(0).metroZ + 0.18 : undefined,
          pitchRad: 0,
        },
      ]
    }
    const cars: {
      lat: number
      lon: number
      bearing: number
      lineId: string
      zMeters?: number
      pitchRad?: number
    }[] = []
    for (let i = 0; i < carCount; i++) {
      const dist = state.activeLegDistanceMeters - i * carSpacingMeters
      const sampled = sampleTrackPolyline(track.coords, track.cumDistMeters, dist, {
        allowExtrapolation: true,
      })
      const elev = track.elevationSampler?.sampleAt(dist)
      cars.push({
        lat: sampled.lat,
        lon: sampled.lon,
        bearing: sampled.bearing,
        lineId: track.lineId,
        zMeters: elev ? elev.metroZ + 0.18 : undefined,
        pitchRad: elev?.pitchRad ?? 0,
      })
    }
    return cars
  }

  return {
    journeyId: journey.id,
    isAvailable: !unavailableReason,
    trackingSource,
    geometrySource,
    unavailableReason,
    journeyStartSec,
    journeyEndSec,
    totalDistanceMeters,
    tracks,
    estimateAt,
    getConsistCarsAt,
  }
}

function collectCompletedStationsUpToLeg(
  timelines: readonly LegScheduleTimeline[],
  activeLegIndex: number,
  stationIdxInLeg: number,
): string[] {
  const result: string[] = []
  for (let i = 0; i <= activeLegIndex; i++) {
    const ids = timelines[i]!.leg.stationIds
    const limit = i === activeLegIndex ? stationIdxInLeg + 1 : ids.length
    for (let j = 0; j < limit; j++) {
      const sid = ids[j]!
      if (result.at(-1) !== sid) result.push(sid)
    }
  }
  return result
}

function collectRemainingStationsFromLeg(
  timelines: readonly LegScheduleTimeline[],
  activeLegIndex: number,
  startIdxInLeg: number,
): string[] {
  const result: string[] = []
  for (let i = activeLegIndex; i < timelines.length; i++) {
    const ids = timelines[i]!.leg.stationIds
    const start = i === activeLegIndex ? startIdxInLeg : 1
    for (let j = start; j < ids.length; j++) {
      const sid = ids[j]!
      if (result.at(-1) !== sid) result.push(sid)
    }
  }
  return result
}

export type MetroTimelineState = {
  journeyId: string
  startSec: number
  endSec: number
  anchorJourneySec: number
  anchorRealMs: number
  paused: boolean
  speed: 1 | 2 | 4
}

export function createMetroTimeline(params: {
  journeyId: string
  startSec: number
  endSec: number
  initialJourneySec?: number
  nowMs?: number
  speed?: 1 | 2 | 4
  paused?: boolean
}): MetroTimelineState {
  const nowMs = params.nowMs ?? Date.now()
  const clampedStart = Math.max(
    params.startSec,
    Math.min(params.endSec, params.initialJourneySec ?? params.startSec),
  )
  return {
    journeyId: params.journeyId,
    startSec: params.startSec,
    endSec: params.endSec,
    anchorJourneySec: clampedStart,
    anchorRealMs: nowMs,
    paused: params.paused ?? false,
    speed: params.speed ?? 1,
  }
}

export function getMetroTimelineSeconds(timeline: MetroTimelineState, nowMs = Date.now()): number {
  if (timeline.paused) return timeline.anchorJourneySec
  const elapsedSec = Math.max(0, (nowMs - timeline.anchorRealMs) / 1000) * timeline.speed
  return Math.min(timeline.endSec, timeline.anchorJourneySec + elapsedSec)
}

export function pauseMetroTimeline(
  timeline: MetroTimelineState,
  nowMs = Date.now(),
): MetroTimelineState {
  if (timeline.paused) return timeline
  return {
    ...timeline,
    anchorJourneySec: getMetroTimelineSeconds(timeline, nowMs),
    anchorRealMs: nowMs,
    paused: true,
  }
}

export function resumeMetroTimeline(
  timeline: MetroTimelineState,
  nowMs = Date.now(),
): MetroTimelineState {
  if (!timeline.paused) return timeline
  const current =
    timeline.anchorJourneySec >= timeline.endSec ? timeline.startSec : timeline.anchorJourneySec
  return {
    ...timeline,
    anchorJourneySec: current,
    anchorRealMs: nowMs,
    paused: false,
  }
}

export function setMetroTimelineSpeed(
  timeline: MetroTimelineState,
  speed: 1 | 2 | 4,
  nowMs = Date.now(),
): MetroTimelineState {
  if (timeline.speed === speed) return timeline
  return {
    ...timeline,
    anchorJourneySec: getMetroTimelineSeconds(timeline, nowMs),
    anchorRealMs: nowMs,
    speed,
  }
}

export function seekMetroTimeline(
  timeline: MetroTimelineState,
  targetJourneySec: number,
  nowMs = Date.now(),
): MetroTimelineState {
  const clamped = Math.max(timeline.startSec, Math.min(timeline.endSec, targetJourneySec))
  return {
    ...timeline,
    anchorJourneySec: clamped,
    anchorRealMs: nowMs,
  }
}
