import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { buildLineDoubleTrackPair } from '../../src/features/metro/metro-track-geometry.ts'
import { geoDistanceMeters } from '../../src/core/tracking.ts'
import {
  createMetroLiveFleet,
  type MetroLiveTrainRecord,
  type MetroTrainFeedProvider,
} from '../../src/features/metro/metro-live.ts'
import { getMetroMotionSpec } from '../../src/features/metro/metro-line-profiles.ts'
import { buildTrackSpeedLimits, planSegmentRun } from '../../src/features/metro/metro-motion.ts'
import { createMetroScheduleProvider } from '../../src/features/metro/metro-schedule-provider.ts'
import {
  buildCumulativeDistances,
  sampleTrackPolyline,
} from '../../src/features/metro/metro-tracking.ts'
import type {
  MetroNetworkSnapshot,
  MetroScheduleSnapshot,
  MetroShapesMap,
} from '../../src/features/metro/metro.types.ts'

const realNetwork = JSON.parse(
  readFileSync(resolve('public/data/metro/network.json'), 'utf8'),
) as MetroNetworkSnapshot
const realSchedules = JSON.parse(
  readFileSync(resolve('public/data/metro/schedules.json'), 'utf8'),
) as MetroScheduleSnapshot
const realShapes = JSON.parse(
  readFileSync(resolve('public/data/metro/shapes.json'), 'utf8'),
) as MetroShapesMap

/** Helper: construct an epoch ms timestamp from an IST (UTC+05:30) wall-clock date/time. */
function istMs(year: number, month: number, day: number, hour: number, minute = 0, second = 0): number {
  return Date.UTC(year, month - 1, day, hour - 5, minute - 30, second)
}

const PINK_ELEVATED_STATIONS = new Set(
  realNetwork.lines.find((l) => l.id === 'pink')!.stationIds,
)

function distanceToPolylineMeters(lat: number, lon: number, coords: [number, number][]): number {
  let best = Infinity
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]!
    const b = coords[i + 1]!
    const midLat = (a[1] + b[1]) / 2
    const cosLat = Math.cos((midLat * Math.PI) / 180)
    const ax = a[0] * cosLat
    const ay = a[1]
    const bx = b[0] * cosLat
    const by = b[1]
    const px = lon * cosLat
    const py = lat
    const dx = bx - ax
    const dy = by - ay
    const lenSq = dx * dx + dy * dy
    const t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0
    const projLon = (ax + dx * t) / cosLat
    const projLat = ay + dy * t
    const d = geoDistanceMeters({ lat, lon }, { lat: projLat, lon: projLon })
    if (d < best) best = d
  }
  return best
}

describe('createMetroScheduleProvider', () => {
  const provider = createMetroScheduleProvider({
    network: realNetwork,
    schedules: realSchedules,
    shapes: realShapes,
  })

  it('produces multiple simultaneous trains across all 4 lines during peak weekday IST', () => {
    // Tue 2026-12-22 09:00:00 IST -> MF service
    const nowMs = istMs(2026, 12, 22, 9, 0, 0)
    const res = provider.getTrainsAt(nowMs)

    assert.equal(res.status, 'ok')
    assert.equal(res.serviceDate, '20261222')
    assert.equal(res.serviceTimeSec, 9 * 3600)
    assert.ok(res.activeServiceIds.includes('MF'))
    assert.ok(!res.activeServiceIds.includes('SA'))
    assert.ok(!res.activeServiceIds.includes('SU'))
    assert.ok(res.trains.length >= 20, `Expected >=20 active peak trains, got ${res.trains.length}`)

    const linesPresent = new Set(res.trains.map((t) => t.lineId))
    assert.deepEqual([...linesPresent].sort(), ['green', 'pink', 'purple', 'yellow'])

    // Both directions active on each line
    for (const lineId of ['purple', 'green', 'yellow', 'pink']) {
      const dirs = new Set(res.trains.filter((t) => t.lineId === lineId).map((t) => t.direction))
      assert.deepEqual([...dirs].sort(), ['0', '1'], `Expected both directions on ${lineId}`)
    }

    // Strict source-quality contract on every record
    assert.equal(res.isLiveSource, false)
    assert.equal(res.quality, 'estimated')
    assert.equal(res.sourceLabel, 'Scheduled / Estimated')
    for (const train of res.trains) {
      assert.equal(train.isLiveSource, false)
      assert.equal(train.quality, 'estimated')
      assert.equal(train.sourceLabel, 'Scheduled / Estimated')
      assert.notEqual(train.trackingSource, 'LIVE')
      assert.equal(train.observedAtMs, nowMs)
      assert.ok(Number.isFinite(train.lat) && Number.isFinite(train.lon))
      assert.ok(Number.isFinite(train.bearing))
      assert.ok(train.speedKmh >= 0 && train.speedKmh <= 90)
      assert.ok(train.progressPercentage >= 0 && train.progressPercentage <= 100)
    }
  })

  it('activates SA on Saturday and SU on Sunday using IST regardless of host timezone', () => {
    // Saturday 2026-12-26 10:00:00 IST
    const satRes = provider.getTrainsAt(istMs(2026, 12, 26, 10, 0, 0))
    assert.equal(satRes.serviceDate, '20261226')
    assert.ok(satRes.activeServiceIds.includes('SA'))
    assert.ok(!satRes.activeServiceIds.includes('MF'))
    assert.ok(satRes.trains.length > 0)
    assert.ok(satRes.trains.some((t) => t.serviceId === 'SA'))

    // Sunday 2026-12-27 10:00:00 IST
    const sunRes = provider.getTrainsAt(istMs(2026, 12, 27, 10, 0, 0))
    assert.equal(sunRes.serviceDate, '20261227')
    assert.ok(sunRes.activeServiceIds.includes('SU'))
    assert.ok(!sunRes.activeServiceIds.includes('MF'))
    assert.ok(sunRes.trains.length > 0)
    assert.ok(sunRes.trains.some((t) => t.serviceId === 'SU'))
  })

  it('continues previous-service-day trips past midnight (GTFS times >= 24:00:00)', () => {
    // Wednesday 2026-12-23 00:10:00 IST -> Tuesday MF trips at 24:10:00 (87000s) should be active
    const afterMidnight = provider.getTrainsAt(istMs(2026, 12, 23, 0, 10, 0))
    assert.equal(afterMidnight.status, 'ok')
    assert.equal(afterMidnight.serviceDate, '20261223')
    assert.equal(afterMidnight.serviceTimeSec, 600)
    assert.ok(
      afterMidnight.trains.length > 0,
      'Expected after-midnight continuation trips from previous service day',
    )
    for (const train of afterMidnight.trains) {
      assert.equal(train.serviceDate, '20261222')
      assert.ok(train.tripEndSec > 86_400)
    }
  })

  it('expands Pink Line frequency trips into deterministic 480s slots within elevated-only bounds', () => {
    // Tue 2026-12-22 09:00:00 IST (32400s)
    // pink-up-0-MF-f1: start 21600, headway 480, duration 900.
    // Slot k: dep = 21600 + 480*k. Active iff dep <= 32400 < dep + 900 => 31500 < dep <= 32400
    // Valid deps: 31680 (k=21), 32160 (k=22)
    const nowMs = istMs(2026, 12, 22, 9, 0, 0)
    const res = provider.getTrainsAt(nowMs)
    const pinkUp = res.trains
      .filter((t) => t.tripId === 'pink-up-0-MF-f1')
      .map((t) => t.id)
      .sort()
    assert.deepEqual(pinkUp, ['pink-up-0-MF-f1@31680', 'pink-up-0-MF-f1@32160'])

    // Every Pink Line train must stay strictly within the 6 elevated stations
    const pinkTrains = res.trains.filter((t) => t.lineId === 'pink')
    assert.ok(pinkTrains.length >= 4)
    for (const train of pinkTrains) {
      if (train.currentStationId) assert.ok(PINK_ELEVATED_STATIONS.has(train.currentStationId))
      if (train.nextStationId) assert.ok(PINK_ELEVATED_STATIONS.has(train.nextStationId))
      assert.equal(train.isLiveSource, false)
      assert.equal(train.quality, 'estimated')
    }

    // Outside Sunday Pink Line window (before 07:00 IST, e.g. 06:30 IST on Sunday)
    const sunEarly = provider.getTrainsAt(istMs(2026, 12, 27, 6, 30, 0))
    assert.equal(sunEarly.trains.filter((t) => t.lineId === 'pink').length, 0)

    // Explicit final departure pink-up-0-MF-f2 (82200 -> 83100) active at 22:55 IST (82500s)
    const latePink = provider.getTrainsAt(istMs(2026, 12, 22, 22, 55, 0))
    const latePinkUp = latePink.trains.filter((t) => t.lineId === 'pink' && t.direction === '0')
    assert.ok(latePinkUp.some((t) => t.id === 'pink-up-0-MF-f2'))
    // No duplicate IDs across entire response
    assert.equal(new Set(latePink.trains.map((t) => t.id)).size, latePink.trains.length)
  })

  it('uses trapezoidal interpolation along directional track geometry and preserves direction/bearing', () => {
    const trip = realSchedules.trips.find((t) => t.lineId === 'purple' && t.serviceId === 'MF')!
    const pattern = realSchedules.patterns.find((p) => p.id === trip.patternId)!
    const line = realNetwork.lines.find((l) => l.id === trip.lineId)!
    const pair = buildLineDoubleTrackPair(line, realShapes, { filletCurves: true })!
    const coords = pattern.direction === '1' ? pair.returnTrack.coords : pair.goTrack.coords
    const cumDist = buildCumulativeDistances(coords)

    const dep0 = trip.times[0]![1]!
    const arr1 = trip.times[1]![0]!
    const midHopSec = Math.round((dep0 + arr1) / 2)

    // Evaluate halfway between station 0 and station 1
    const baseDayMs = istMs(2026, 12, 22, 0, 0, 0)
    const res = provider.getTrainsAt(baseDayMs + midHopSec * 1000)
    const train = res.trains.find((t) => t.id === trip.id)
    assert.ok(train, `Expected trip ${trip.id} to be active at ${midHopSec}s`)

    // Verify distance to assigned directional track is near 0 m and offset ~2.1 m from centerline
    const snapErr = distanceToPolylineMeters(train!.lat, train!.lon, coords)
    assert.ok(snapErr < 0.5, `Expected train on directional track (<0.5m), got ${snapErr.toFixed(2)}m`)
    const centerErr = distanceToPolylineMeters(train!.lat, train!.lon, pair.centerlineCoords)
    assert.ok(
      centerErr >= 1.8 && centerErr <= 2.4,
      `Expected train ~2.1m from centerline on left-hand track, got ${centerErr.toFixed(2)}m`,
    )

    // The map shows exactly the planned run for this line and hop
    const st1 = realNetwork.stations.find((s) => s.id === pattern.stationIds[1]!)!
    let bestIdx = 0
    let bestDist = Infinity
    for (let i = 0; i < coords.length; i++) {
      const d = geoDistanceMeters({ lat: st1.lat, lon: st1.lon }, { lat: coords[i]![1], lon: coords[i]![0] })
      if (d < bestDist) {
        bestDist = d
        bestIdx = i
      }
    }
    const segLen = cumDist[bestIdx]!
    const motion = getMetroMotionSpec(pattern.lineId)
    const expectedMotion = planSegmentRun({
      lengthMeters: segLen,
      durationSec: arr1 - dep0,
      motion,
      limits: buildTrackSpeedLimits(coords, cumDist, motion),
    }).sampleAt(midHopSec - dep0)
    const expectedSample = sampleTrackPolyline(coords, cumDist, expectedMotion.distMeters)
    assert.ok(
      geoDistanceMeters(
        { lat: train!.lat, lon: train!.lon },
        { lat: expectedSample.lat, lon: expectedSample.lon },
      ) < 0.5,
    )
    assert.ok(Math.abs(train!.speedKmh - Number(expectedMotion.speedKmh.toFixed(1))) <= 0.1)

    // Half-open boundary [start, end): active at exact start, excluded at exact end
    const tripStart = trip.times[0]![1]!
    const tripEnd = trip.times.at(-1)![0]!
    const atStart = provider.getTrainsAt(baseDayMs + tripStart * 1000)
    const atEnd = provider.getTrainsAt(baseDayMs + tripEnd * 1000)
    assert.ok(atStart.trains.some((t) => t.id === trip.id))
    assert.ok(!atEnd.trains.some((t) => t.id === trip.id))
  })

  it('maintains stable train IDs across successive updates and returns empty during dead hours', () => {
    const t0 = istMs(2026, 12, 22, 9, 15, 0)
    const t1 = t0 + 10_000
    const r0 = provider.getTrainsAt(t0)
    const r1 = provider.getTrainsAt(t1)

    const sampleTrain = r0.trains.find((t) => t.tripEndSec - (9 * 3600 + 15 * 60) > 60)!
    const sameTrainNext = r1.trains.find((t) => t.id === sampleTrain.id)
    assert.ok(sameTrainNext)
    assert.ok(sameTrainNext!.progressPercentage >= sampleTrain.progressPercentage)

    // 03:00 IST: no Metro service (neither today nor previous day >= 27:00)
    const dead = provider.getTrainsAt(istMs(2026, 12, 22, 3, 0, 0))
    assert.equal(dead.status, 'ok')
    assert.equal(dead.trains.length, 0)

    // Outside calendar window (year 2030)
    const outOfRange = provider.getTrainsAt(istMs(2030, 1, 15, 9, 0, 0))
    assert.equal(outOfRange.status, 'ok')
    assert.equal(outOfRange.activeServiceIds.length, 0)
    assert.equal(outOfRange.trains.length, 0)
  })

  it('skips duplicate, unmapped, and malformed trips with diagnostics without inventing positions', () => {
    const baseTrip = realSchedules.trips.find((t) => t.lineId === 'pink' && t.serviceId === 'MF' && !t.frequencies)!
    const customProvider = createMetroScheduleProvider({
      network: realNetwork,
      shapes: { ...realShapes },
      schedules: {
        schema: 1,
        builtAt: '2026-12-22T00:00:00Z',
        sourceSha256: 'test',
        patterns: [
          ...realSchedules.patterns.filter((p) => p.id === baseTrip.patternId),
          {
            id: 'broken-pattern',
            lineId: 'pink',
            routeId: 'pink',
            direction: '0',
            headsign: 'Nowhere',
            shapeId: 'missing-shape',
            stationIds: ['kalena_agrahara', 'tavarekere'],
          },
        ],
        trips: [
          baseTrip,
          // Duplicate explicit trip ID
          { ...baseTrip },
          // Frequency trip overlapping exact departure of baseTrip
          {
            id: 'dup-freq',
            patternId: baseTrip.patternId,
            lineId: 'pink',
            serviceId: 'MF',
            times: baseTrip.times,
            frequencies: [
              { startSec: baseTrip.times[0]![1]!, endSec: baseTrip.times[0]![1]!, headwaySecs: 480, exactTimes: 0 },
            ],
          },
          // Missing shape via broken-pattern
          {
            id: 'unmapped-trip',
            patternId: 'broken-pattern',
            lineId: 'pink',
            serviceId: 'MF',
            times: [
              [82200, 82200],
              [82500, 82500],
            ],
          },
          // Misaligned stop times
          {
            id: 'bad-times-trip',
            patternId: baseTrip.patternId,
            lineId: 'pink',
            serviceId: 'MF',
            times: [[82200, 82200]],
          },
        ],
      },
    })

    const res = customProvider.getTrainsAt(istMs(2026, 12, 22, 0, 0, 0) + (baseTrip.times[0]![1]! + 120) * 1000)
    assert.equal(res.status, 'ok')
    assert.equal(res.trains.length, 1)
    assert.equal(res.trains[0]!.id, baseTrip.id)
    assert.ok(res.diagnostics.some((d) => d.code === 'DUPLICATE_TRAIN'))
    assert.ok(res.diagnostics.some((d) => d.code === 'INVALID_SHAPE'))
    assert.ok(res.diagnostics.some((d) => d.code === 'INVALID_TIMES'))
  })
})

describe('createMetroLiveFleet', () => {
  it('integrates with createMetroScheduleProvider and enforces estimated metadata', async () => {
    const provider = createMetroScheduleProvider({
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
    })
    const fleet = createMetroLiveFleet({ provider })

    const t0 = istMs(2026, 12, 22, 9, 0, 0)
    const snap1 = await fleet.update(t0)
    assert.equal(snap1.status, 'ok')
    assert.equal(snap1.isLiveSource, false)
    assert.equal(snap1.quality, 'estimated')
    assert.equal(snap1.sourceLabel, 'Scheduled / Estimated')
    assert.equal(snap1.trainCount, snap1.trains.length)
    assert.ok(snap1.trainCount > 20)

    const snap2 = await fleet.update(t0 + 5 * 60 * 1000)
    assert.equal(snap2.status, 'ok')
    assert.ok(snap2.staleRemovedCount > 0 || snap2.trainCount > 0)
  })

  it('deduplicates records, drops stale records, and prevents non-live providers from spoofing live', async () => {
    const baseRecord: MetroLiveTrainRecord = {
      id: 't1',
      tripId: 't1',
      patternId: 'p1',
      lineId: 'purple',
      direction: '0',
      headsign: 'Challaghatta',
      shapeId: 's1',
      serviceId: 'MF',
      serviceDate: '20261222',
      lat: 12.97,
      lon: 77.59,
      bearing: 90,
      speedKmh: 40,
      status: 'IN_PROGRESS',
      progressPercentage: 50,
      tripStartSec: 32000,
      tripEndSec: 34000,
      observedAtMs: 1_000_000,
      isLiveSource: true, // spoofed by a non-live provider
      quality: 'live',
      trackingSource: 'LIVE',
      sourceLabel: 'Live',
    }

    const mockProvider: MetroTrainFeedProvider = {
      id: 'mock-non-live',
      isLiveSource: false,
      quality: 'estimated',
      sourceLabel: 'Scheduled / Estimated',
      getTrainsAt: (nowMs = 1_000_000) => ({
        status: 'ok',
        trains: [
          baseRecord,
          // Duplicate with same ID
          { ...baseRecord, observedAtMs: 999_000 },
          // Stale record
          { ...baseRecord, id: 'stale-train', tripId: 'stale-train', observedAtMs: nowMs - 300_000 },
        ],
        evaluatedAtMs: nowMs,
        serviceDate: '20261222',
        serviceTimeSec: 32400,
        activeServiceIds: ['MF'],
        isLiveSource: true,
        quality: 'live',
        sourceLabel: 'Live',
        skippedCount: 0,
        diagnostics: [],
      }),
    }

    const fleet = createMetroLiveFleet({ provider: mockProvider, staleAfterMs: 60_000 })
    const snap = await fleet.update(1_000_000)
    assert.equal(snap.status, 'ok')
    assert.equal(snap.isLiveSource, false)
    assert.equal(snap.quality, 'estimated')
    assert.equal(snap.sourceLabel, 'Scheduled / Estimated')
    assert.equal(snap.trainCount, 1)
    assert.equal(snap.trains[0]!.isLiveSource, false)
    assert.equal(snap.trains[0]!.quality, 'estimated')
    assert.equal(snap.trains[0]!.trackingSource, 'ESTIMATED')
    assert.equal(snap.trains[0]!.sourceLabel, 'Scheduled / Estimated')
    assert.ok(snap.diagnostics.some((d) => d.code === 'DUPLICATE_TRAIN'))
  })

  it('distinguishes provider errors from empty service results', async () => {
    const throwingProvider: MetroTrainFeedProvider = {
      id: 'failing-provider',
      isLiveSource: false,
      quality: 'estimated',
      sourceLabel: 'Scheduled / Estimated',
      getTrainsAt: () => {
        throw new Error('Network unreachable')
      },
    }
    const fleet = createMetroLiveFleet({ provider: throwingProvider })
    const snap = await fleet.update(istMs(2026, 12, 22, 9, 0, 0))
    assert.equal(snap.status, 'error')
    assert.equal(snap.trainCount, 0)
    assert.equal(snap.errorMessage, 'Network unreachable')
    assert.equal(snap.diagnostics[0]?.code, 'PROVIDER_ERROR')
  })
})
