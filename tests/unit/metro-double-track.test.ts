import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { decodePolyline } from '../../src/core/polyline.ts'
import { geoDistanceMeters } from '../../src/core/tracking.ts'
import { buildMetroNetworkTrackGeometries } from '../../src/features/metro/metro-fleet-motion.ts'
import type { MetroInfrastructureSnapshot } from '../../src/features/metro/metro-infrastructure.types.ts'
import { buildMetroLinesGeoJson } from '../../src/features/metro/metro-map-layers.ts'
import { validateMetroInfrastructureSnapshot } from '../../src/features/metro/metro-network.ts'
import { calculateMetroRoutes } from '../../src/features/metro/metro-routing.ts'
import { createMetroScheduleProvider } from '../../src/features/metro/metro-schedule-provider.ts'
import {
  buildLineDoubleTrackPair,
  geoToLocalPoints,
  METRO_DOUBLE_TRACK_SPACING_METERS,
  METRO_PLATFORM_INNER_OFFSET_METERS,
  METRO_TRACK_HALF_SPACING_METERS,
  offsetLocalPolyline,
} from '../../src/features/metro/metro-track-geometry.ts'
import { createMetroPositionEstimator } from '../../src/features/metro/metro-tracking.ts'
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
const realInfra = validateMetroInfrastructureSnapshot(
  JSON.parse(readFileSync(resolve('public/data/metro/infrastructure.json'), 'utf8')),
) as MetroInfrastructureSnapshot

const WEEKDAY_DATE = '20261222'
const MORNING_SEC = 9 * 3600

function distanceToPolylineMeters(
  lat: number,
  lon: number,
  coords: readonly [number, number][],
): number {
  const mLat = 111_320
  const mLon = mLat * Math.cos((lat * Math.PI) / 180)
  let bestSq = Infinity
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]!
    const b = coords[i + 1]!
    const ax = (a[0] - lon) * mLon
    const ay = (a[1] - lat) * mLat
    const bx = (b[0] - lon) * mLon
    const by = (b[1] - lat) * mLat
    const dx = bx - ax
    const dy = by - ay
    const lenSq = dx * dx + dy * dy
    const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq)) : 0
    const dSq = (ax + dx * t) ** 2 + (ay + dy * t) ** 2
    if (dSq < bestSq) bestSq = dSq
  }
  return Math.sqrt(bestSq)
}

describe('Phase 1 Metro Double-Track Architecture & Z-Shape Regression', () => {
  it('generates parallel independent GO and RETURN tracks with consistent 4.2m separation for every line', () => {
    const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))

    for (const line of realNetwork.lines) {
      const pair = buildLineDoubleTrackPair(line, realShapes, { filletCurves: true })
      assert.ok(pair, `Expected double-track pair for ${line.id}`)
      assert.equal(pair.spacingMeters, METRO_DOUBLE_TRACK_SPACING_METERS)
      assert.equal(pair.goTrack.direction, '0')
      assert.equal(pair.goTrack.role, 'go')
      assert.equal(pair.returnTrack.direction, '1')
      assert.equal(pair.returnTrack.role, 'return')
      assert.equal(pair.goTrack.coords.length, pair.returnTrack.coords.length)
      assert.equal(pair.usesSharedCenterline, true)

      const ref = pair.centerlineCoords[0]!
      const goPts = geoToLocalPoints(pair.goTrack.coords, ref)
      const retRevPts = [...geoToLocalPoints(pair.returnTrack.coords, ref)].reverse()

      // Every vertex pair across the entire line must maintain consistent ~4.2m separation
      for (let i = 0; i < goPts.length; i++) {
        const sep = Math.hypot(goPts[i]!.x - retRevPts[i]!.x, goPts[i]!.y - retRevPts[i]!.y)
        assert.ok(
          sep >= 4.1 && sep <= 4.35,
          `${line.id}[${i}] separation out of range: ${sep.toFixed(3)}m`,
        )
      }

      // GO starts at station A and ends at station B; RETURN starts at station B and ends at station A
      const startSt = stationsById.get(line.stationIds[0]!)!
      const endSt = stationsById.get(line.stationIds.at(-1)!)!
      assert.ok(
        geoDistanceMeters(
          { lat: pair.goTrack.coords[0]![1], lon: pair.goTrack.coords[0]![0] },
          startSt,
        ) < 3.0,
      )
      assert.ok(
        geoDistanceMeters(
          { lat: pair.goTrack.coords.at(-1)![1], lon: pair.goTrack.coords.at(-1)![0] },
          endSt,
        ) < 3.0,
      )
      assert.ok(
        geoDistanceMeters(
          { lat: pair.returnTrack.coords[0]![1], lon: pair.returnTrack.coords[0]![0] },
          endSt,
        ) < 3.0,
      )
      assert.ok(
        geoDistanceMeters(
          { lat: pair.returnTrack.coords.at(-1)![1], lon: pair.returnTrack.coords.at(-1)![0] },
          startSt,
        ) < 3.0,
      )
    }
  })

  it('eliminates all Z-shaped station-pin bends (>15 deg) across every line and station', () => {
    for (const line of realNetwork.lines) {
      const pair = buildLineDoubleTrackPair(line, realShapes, { filletCurves: true })!
      const ref = pair.centerlineCoords[0]!
      const cPts = geoToLocalPoints(pair.centerlineCoords, ref)
      const gPts = geoToLocalPoints(pair.goTrack.coords, ref)
      const rPts = geoToLocalPoints(pair.returnTrack.coords, ref)

      for (const [label, pts] of [
        ['centerline', cPts],
        ['go', gPts],
        ['return', rPts],
      ] as const) {
        for (let i = 1; i < pts.length - 1; i++) {
          const a = pts[i - 1]!
          const b = pts[i]!
          const c = pts[i + 1]!
          const d1 = Math.hypot(b.x - a.x, b.y - a.y)
          const d2 = Math.hypot(c.x - b.x, c.y - b.y)
          if (d1 < 0.05 || d2 < 0.05) continue
          const dot = Math.max(
            -1,
            Math.min(1, ((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) / (d1 * d2)),
          )
          const angleDeg = (Math.acos(dot) * 180) / Math.PI
          assert.ok(
            angleDeg <= 15,
            `${line.id} ${label} vertex ${i} has residual sharp bend: ${angleDeg.toFixed(1)}°`,
          )
        }
      }
    }

    // Verify raw Jayadeva Hospital Yellow Line Z-shape existed in upstream GTFS and is now gone
    const yellow = realNetwork.lines.find((l) => l.id === 'yellow')!
    const rawCoords = decodePolyline(realShapes[yellow.directions[0]!.shapeId]!)
    const rawPts = geoToLocalPoints(rawCoords, rawCoords[0]!)
    let rawSharpCount = 0
    for (let i = 1; i < rawPts.length - 1; i++) {
      const a = rawPts[i - 1]!
      const b = rawPts[i]!
      const c = rawPts[i + 1]!
      const d1 = Math.hypot(b.x - a.x, b.y - a.y)
      const d2 = Math.hypot(c.x - b.x, c.y - b.y)
      const dot = ((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) / (d1 * d2)
      if (Math.acos(Math.max(-1, Math.min(1, dot))) * (180 / Math.PI) > 90) rawSharpCount++
    }
    assert.ok(rawSharpCount >= 10, `Expected upstream Yellow GTFS to contain Z-jogs, got ${rawSharpCount}`)
  })

  it('keeps side platforms clear of both directional tracks and trains (zero overlap)', () => {
    // Car half-width is 1.456m; track center is ±2.1m -> train outer edge is ±3.556m.
    // Side platform inner edge must clear train outer edge safely.
    const trainOuterEdge = METRO_TRACK_HALF_SPACING_METERS + 1.456
    assert.ok(
      METRO_PLATFORM_INNER_OFFSET_METERS - trainOuterEdge >= 0.35,
      `Insufficient train-to-platform clearance: ${(METRO_PLATFORM_INNER_OFFSET_METERS - trainOuterEdge).toFixed(3)}m`,
    )
    // Opposing train-to-train clearance between GO and RETURN tracks must be >= 1.2m
    const innerClearance = (METRO_TRACK_HALF_SPACING_METERS - 1.456) * 2
    assert.ok(
      innerClearance >= 1.2,
      `Insufficient opposing train clearance: ${innerClearance.toFixed(3)}m`,
    )

    // Verify miter clamping keeps tight curves from self-intersecting
    const rightAngle = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 20 },
    ]
    const leftOffset = offsetLocalPolyline(rightAngle, -2.1)
    assert.equal(leftOffset.length, 3)
    assert.ok(Math.hypot(leftOffset[1]!.x - 20, leftOffset[1]!.y) <= 2.1 * 1.61)
  })

  it('assigns GO and RETURN trains to their respective left-hand parallel tracks simultaneously', () => {
    const provider = createMetroScheduleProvider({
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
    })
    const t0 = Date.UTC(2026, 11, 22, 3, 30, 0) // 09:00 IST weekday
    const feed = provider.getTrainsAt(t0)
    assert.equal(feed.status, 'ok')

    for (const line of realNetwork.lines) {
      const pair = buildLineDoubleTrackPair(line, realShapes, { filletCurves: true })!
      const goTrains = feed.trains.filter((t) => t.lineId === line.id && t.direction === '0')
      const retTrains = feed.trains.filter((t) => t.lineId === line.id && t.direction === '1')
      assert.ok(goTrains.length > 0, `Expected active GO trains on ${line.id}`)
      assert.ok(retTrains.length > 0, `Expected active RETURN trains on ${line.id}`)

      for (const tr of goTrains) {
        const dOwn = distanceToPolylineMeters(tr.lat, tr.lon, pair.goTrack.coords)
        const dOpp = distanceToPolylineMeters(tr.lat, tr.lon, pair.returnTrack.coords)
        assert.ok(dOwn < 0.25, `${line.id} GO train ${tr.id} drifted ${dOwn.toFixed(2)}m from GO track`)
        assert.ok(dOpp >= 3.8, `${line.id} GO train ${tr.id} too close (${dOpp.toFixed(2)}m) to RETURN track`)
      }

      for (const tr of retTrains) {
        const dOwn = distanceToPolylineMeters(tr.lat, tr.lon, pair.returnTrack.coords)
        const dOpp = distanceToPolylineMeters(tr.lat, tr.lon, pair.goTrack.coords)
        assert.ok(dOwn < 0.25, `${line.id} RETURN train ${tr.id} drifted ${dOwn.toFixed(2)}m from RETURN track`)
        assert.ok(dOpp >= 3.8, `${line.id} RETURN train ${tr.id} too close (${dOpp.toFixed(2)}m) to GO track`)
      }
    }
  })

  it('keeps GO and RETURN journey estimators on opposite parallel tracks with identical viaduct elevation', () => {
    const goRes = calculateMetroRoutes(realNetwork, realSchedules, 'ragigudda', 'central_silk_board', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    const retRes = calculateMetroRoutes(realNetwork, realSchedules, 'central_silk_board', 'ragigudda', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    assert.equal(goRes.status, 'ok')
    assert.equal(retRes.status, 'ok')

    const goEst = createMetroPositionEstimator({
      journey: goRes.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
      dateStr: WEEKDAY_DATE,
    })
    const retEst = createMetroPositionEstimator({
      journey: retRes.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
      dateStr: WEEKDAY_DATE,
    })

    const goTrack = goEst.tracks[0]!
    const retTrack = retEst.tracks[0]!
    assert.equal(goTrack.trackRole, 'go')
    assert.equal(retTrack.trackRole, 'return')
    assert.ok(goTrack.centerlineCoords && retTrack.centerlineCoords)

    // Mid-journey GO and RETURN tracks must sit ~4.2m apart on the shared corridor
    const midGo = goTrack.coords[Math.floor(goTrack.coords.length / 2)]!
    const sep = distanceToPolylineMeters(midGo[1], midGo[0], retTrack.coords)
    assert.ok(sep >= 4.0 && sep <= 4.4, `Expected ~4.2m GO/RETURN separation, got ${sep.toFixed(2)}m`)

    // Both directions share identical double-decker corridor elevations
    const goMidZ = goTrack.elevationSampler!.sampleAt(goTrack.totalLengthMeters * 0.5).metroZ
    const retMidZ = retTrack.elevationSampler!.sampleAt(retTrack.totalLengthMeters * 0.5).metroZ
    assert.ok(Math.abs(goMidZ - retMidZ) < 0.25, `Elevation mismatch: GO=${goMidZ} vs RET=${retMidZ}`)

    // MapLibre GeoJSON emits distinct GO and RETURN features per operational line
    const geoJson = buildMetroLinesGeoJson(realNetwork.lines, realShapes, ['OPERATIONAL'])
    assert.equal(geoJson.features.length, realNetwork.lines.length * 2)
    for (const line of realNetwork.lines) {
      assert.equal(geoJson.features.filter((f) => f.properties?.lineId === line.id && f.properties?.trackRole === 'go').length, 1)
      assert.equal(geoJson.features.filter((f) => f.properties?.lineId === line.id && f.properties?.trackRole === 'return').length, 1)
    }

    // Network track geometries carry both GO and RETURN arrays for every line
    const networkTracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    assert.equal(networkTracks.length, 4)
    for (const nt of networkTracks) {
      assert.ok(nt.goTrackCoords && nt.goTrackCoords.length >= 2)
      assert.ok(nt.returnTrackCoords && nt.returnTrackCoords.length >= 2)
      assert.ok(nt.centerlineCoords && nt.centerlineCoords.length >= 2)
      assert.equal(nt.trackSpacingMeters, METRO_DOUBLE_TRACK_SPACING_METERS)
    }
  })
})
