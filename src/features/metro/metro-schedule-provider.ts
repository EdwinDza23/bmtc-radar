import { decodePolyline } from '../../core/polyline.ts'
import {
  buildLineDoubleTrackPair,
  cleanMetroGeoCenterline,
  METRO_TRACK_HALF_SPACING_METERS,
  offsetGeoPolyline,
  type MetroDoubleTrackPair,
} from './metro-track-geometry.ts'
import type {
  MetroFeedDiagnostic,
  MetroLiveTrainRecord,
  MetroTrainFeedProvider,
  MetroTrainFeedResult,
} from './metro-live.ts'
import { loadMetroNetwork, loadMetroSchedules, loadMetroShapes } from './metro-network.ts'
import { getActiveMetroServiceIds, getIstDateAndTimeSec } from './metro-routing.ts'
import {
  buildCumulativeDistances,
  interpolateSegmentMotion,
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
}

type CachedPatternTrack = {
  pattern: MetroPattern
  coords: [number, number][]
  cumDistMeters: number[]
  totalLengthMeters: number
  stationDistMeters: number[]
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
        const segLen = Math.max(0, segEndDist - segStartDist)
        const motion = interpolateSegmentMotion(templateEvalSec - dep, nextArr - dep, segLen)
        distMeters = segStartDist + motion.distMeters
        speedKmh = motion.speedKmh
        status = templateEvalSec === dep ? 'AT_STATION' : 'IN_PROGRESS'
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

export function createMetroScheduleProvider(
  data: MetroScheduleProviderData,
): MetroTrainFeedProvider {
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
    const prevDateStr = previousGtfsDate(dateStr)

    const trains: MetroLiveTrainRecord[] = []
    const emittedIds = new Set<string>()
    const explicitOccupiedKeys = new Set<string>()
    const diagnostics: MetroFeedDiagnostic[] = [...staticDiagnostics]

    const todayResult = evaluateServiceWindow(
      dateStr,
      timeSec,
      nowMs,
      trains,
      emittedIds,
      explicitOccupiedKeys,
      diagnostics,
    )
    const prevResult = evaluateServiceWindow(
      prevDateStr,
      timeSec + SECONDS_PER_DAY,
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
  const [network, schedules, shapes] = await Promise.all([
    loadMetroNetwork(signal),
    loadMetroSchedules(signal),
    loadMetroShapes(signal),
  ])
  return createMetroScheduleProvider({ network, schedules, shapes })
}
