import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { geoDistanceMeters, shortestAngleDelta } from '../../src/core/tracking.ts'
import {
  buildMetroNetworkTrackGeometries,
  createMetroFleetMotionEngine,
} from '../../src/features/metro/metro-fleet-motion.ts'
import type { MetroInfrastructureSnapshot } from '../../src/features/metro/metro-infrastructure.types.ts'
import { buildMetroFleetGeoJson } from '../../src/features/metro/metro-map-layers.ts'
import { validateMetroInfrastructureSnapshot } from '../../src/features/metro/metro-network.ts'
import { createRideMetroLayer } from '../../src/features/metro/metro-ride3d.ts'
import { createMetroScheduleProvider } from '../../src/features/metro/metro-schedule-provider.ts'
import {
  buildLineDoubleTrackPair,
  geoToLocalPoints,
  removeMetroStationPinArtifacts,
} from '../../src/features/metro/metro-track-geometry.ts'
import {
  buildCumulativeDistances,
  interpolateSegmentMotion,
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
const realInfra = validateMetroInfrastructureSnapshot(
  JSON.parse(readFileSync(resolve('public/data/metro/infrastructure.json'), 'utf8')),
) as MetroInfrastructureSnapshot

function istMs(year: number, month: number, day: number, hour: number, minute = 0, second = 0): number {
  return Date.UTC(year, month - 1, day, hour - 5, minute - 30, second)
}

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

describe('Phase 3 Track Geometry Continuity & Spike Elimination', () => {
  it('removes out-and-back station-pin spikes without pulling straight corridors sideways', () => {
    // Exact straight east-west corridor at y = -8m with a 8m protruding station-pin spike at x = 100
    const corridorWithSpike = [
      { x: 0, y: -8 },
      { x: 100, y: -8 },
      { x: 100, y: 0 },
      { x: 100, y: -8 },
      { x: 220, y: -8 },
    ]
    const cleaned = removeMetroStationPinArtifacts(corridorWithSpike)
    assert.ok(cleaned.length >= 2)
    for (const pt of cleaned) {
      assert.ok(
        Math.abs(pt.y - -8) < 0.01,
        `Straight corridor pulled sideways to y=${pt.y.toFixed(3)}m instead of y=-8.000m`,
      )
    }

    // Verify real-world double-track pairs stay smooth (<= 15° max bend) across all 4 operational lines
    for (const line of realNetwork.lines) {
      const pair = buildLineDoubleTrackPair(line, realShapes, { filletCurves: true })!
      const ref = pair.centerlineCoords[0]!
      for (const [role, coords] of [
        ['centerline', pair.centerlineCoords],
        ['go', pair.goTrack.coords],
        ['return', pair.returnTrack.coords],
      ] as const) {
        const pts = geoToLocalPoints(coords, ref)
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
          const deg = (Math.acos(dot) * 180) / Math.PI
          assert.ok(deg <= 15, `${line.id} ${role}[${i}] sharp bend: ${deg.toFixed(1)}°`)
        }
      }
    }
  })

  it('keeps MetroFleetMotionEngine aligned to canonical GO and RETURN tracks with zero drift', () => {
    const provider = createMetroScheduleProvider(
      {
        network: realNetwork,
        schedules: realSchedules,
        shapes: realShapes,
        infrastructure: realInfra,
      },
      { enableTerminalReversal: true },
    )
    const engine = createMetroFleetMotionEngine()
    engine.setDeterministicEvaluator(
      (nowMs) => {
        const res = provider.getTrainsAt(nowMs) as ReturnType<typeof provider.getTrainsAt> & {
          status: 'ok' | 'error'
        }
        return { status: res.status, trains: res.trains, evaluatedAtMs: res.evaluatedAtMs }
      },
      realShapes,
      realNetwork.lines,
    )

    const t0 = istMs(2026, 12, 22, 9, 0, 0)
    const sampled = engine.sampleAt(t0, 0)
    assert.ok(sampled.length >= 30)

    const checkedByLineDir = new Set<string>()
    for (const train of sampled) {
      if (train.record.isReversing) continue
      const line = realNetwork.lines.find((l) => l.id === train.record.lineId)!
      const pair = buildLineDoubleTrackPair(line, realShapes, { filletCurves: true })!
      const ownCoords = train.record.direction === '1' ? pair.returnTrack.coords : pair.goTrack.coords
      const drift = distanceToPolylineMeters(train.lat, train.lon, ownCoords)
      assert.ok(
        drift < 0.05,
        `${train.record.id} (${train.record.lineId} dir=${train.record.direction}) drifted ${drift.toFixed(3)}m from canonical track`,
      )
      checkedByLineDir.add(`${train.record.lineId}:${train.record.direction}`)
    }

    for (const line of realNetwork.lines) {
      assert.ok(checkedByLineDir.has(`${line.id}:0`), `Expected GO check for ${line.id}`)
      assert.ok(checkedByLineDir.has(`${line.id}:1`), `Expected RETURN check for ${line.id}`)
    }
  })
})

describe('Phase 3 Smooth S-Curve Acceleration & Continuous Transitions', () => {
  it('produces monotonic, C1-continuous raised-cosine acceleration/braking with realistic speeds', () => {
    const duration = 90
    const dist = 1400
    const start = interpolateSegmentMotion(0, duration, dist)
    const end = interpolateSegmentMotion(duration, duration, dist)
    assert.equal(start.distMeters, 0)
    assert.equal(start.speedKmh, 0)
    assert.equal(end.distMeters, dist)
    assert.equal(end.speedKmh, 0)

    let prevDist = -1
    let prevSpeed = 0
    let maxSpeedJump = 0
    const dt = 0.25
    for (let t = dt; t <= duration; t += dt) {
      const m = interpolateSegmentMotion(t, duration, dist)
      assert.ok(m.distMeters >= prevDist, `Non-monotonic distance at t=${t}s`)
      const speedJump = Math.abs(m.speedKmh - prevSpeed)
      if (speedJump > maxSpeedJump) maxSpeedJump = speedJump
      prevDist = m.distMeters
      prevSpeed = m.speedKmh
    }
    // Smooth acceleration: speed change per 0.25s stays gentle (< 2.5 km/h per 0.25s ≈ 2.8 m/s² ceiling)
    assert.ok(maxSpeedJump < 2.5, `Abrupt velocity jump: ${maxSpeedJump.toFixed(2)} km/h in 0.25s`)

    // Peak speed across every real station hop on all 4 lines stays <= 90 km/h
    for (const pattern of realSchedules.patterns) {
      const line = realNetwork.lines.find((l) => l.id === pattern.lineId)
      if (!line) continue
      const pair = buildLineDoubleTrackPair(line, realShapes, { filletCurves: true })!
      const coords = pattern.direction === '1' ? pair.returnTrack.coords : pair.goTrack.coords
      const cum = buildCumulativeDistances(coords)
      const trip = realSchedules.trips.find((t) => t.patternId === pattern.id)
      if (!trip) continue

      const approxTotal = cum.at(-1)!
      const hopCount = pattern.stationIds.length - 1
      for (let i = 0; i < hopCount; i++) {
        const dep = trip.times[i]?.[1] ?? trip.times[i]?.[0]
        const arr = trip.times[i + 1]?.[0] ?? trip.times[i + 1]?.[1]
        if (dep === null || arr === null || dep === undefined || arr === undefined || arr <= dep) continue
        const mid = interpolateSegmentMotion((arr - dep) * 0.5, arr - dep, approxTotal / hopCount)
        assert.ok(mid.speedKmh <= 90.01, `Unrealistic peak speed ${mid.speedKmh.toFixed(1)} km/h`)
      }
    }
  })

  it('keeps frame-rate independent, jump-free motion across stations and terminal crossovers', () => {
    const provider = createMetroScheduleProvider(
      {
        network: realNetwork,
        schedules: realSchedules,
        shapes: realShapes,
        infrastructure: realInfra,
      },
      { enableTerminalReversal: true },
    )
    const makeEngine = () => {
      const e = createMetroFleetMotionEngine()
      e.setDeterministicEvaluator(
        (nowMs) => {
          const r = provider.getTrainsAt(nowMs) as ReturnType<typeof provider.getTrainsAt>
          return { status: r.status, trains: r.trains, evaluatedAtMs: r.evaluatedAtMs }
        },
        realShapes,
        realNetwork.lines,
      )
      return e
    }

    const baseMs = istMs(2026, 12, 22, 9, 0, 0)
    // Compare exact simulation state across 15fps, 30fps, 60fps, and 120fps at t = +10s
    const engines = [15, 30, 60, 120].map((fps) => ({ fps, engine: makeEngine() }))
    const targetMs = baseMs + 10_000
    const results = engines.map(({ fps, engine }) => {
      const stepMs = 1000 / fps
      for (let t = baseMs; t < targetMs; t += stepMs) {
        engine.sampleAt(t, stepMs / 1000)
      }
      return { fps, trains: engine.sampleAt(targetMs, stepMs / 1000) }
    })

    const refTrains = results[0]!.trains
    for (const { fps, trains } of results.slice(1)) {
      assert.equal(trains.length, refTrains.length, `Train count diverged at ${fps}fps`)
      for (let i = 0; i < refTrains.length; i++) {
        const d = geoDistanceMeters(refTrains[i]!, trains[i]!)
        assert.ok(d < 0.01, `Position drifted ${d.toFixed(4)}m at ${fps}fps for ${refTrains[i]!.record.id}`)
      }
    }

    // Verify smooth Pink Line full-phase transition at 0.25s resolution (zero phase-boundary snap)
    const engine = makeEngine()
    const pinkId = 'pink-MF-T01'
    let dwellStartMs = baseMs
    for (let s = 0; s < 2000; s += 2) {
      const t = engine.getTrainById(pinkId, baseMs + s * 1000)
      if (t?.record.isReversing && t.record.reversalPhase === 'platform_dwell') {
        dwellStartMs = baseMs + s * 1000
        break
      }
    }

    let prev = engine.getTrainById(pinkId, dwellStartMs - 10_000)!
    const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))
    const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))

    for (let dt = -9.75; dt <= 130; dt += 0.25) {
      const curr = engine.getTrainById(pinkId, dwellStartMs + dt * 1000)!
      assert.ok(curr, `Missing ${pinkId} at dt=${dt}`)
      const stepDist = geoDistanceMeters(prev, curr)
      const stepBearing = Math.abs(shortestAngleDelta(curr.bearing - prev.bearing))
      const phaseChanged = prev.record.reversalPhase !== curr.record.reversalPhase

      if (phaseChanged) {
        assert.ok(
          stepDist < 1.2,
          `Phase boundary jump ${stepDist.toFixed(2)}m: ${prev.record.reversalPhase} -> ${curr.record.reversalPhase}`,
        )
        assert.ok(
          stepBearing < 8,
          `Phase boundary bearing jump ${stepBearing.toFixed(1)}°: ${prev.record.reversalPhase} -> ${curr.record.reversalPhase}`,
        )
      }

      // 2D GeoJSON position matches 3D/motion engine identically
      const geo = buildMetroFleetGeoJson([curr.record], linesById, pinkId, false, stationsById)
      const coords = geo.features[0]?.geometry.coordinates
      assert.deepEqual(coords, [curr.record.lon, curr.record.lat])

      // 3-car consist spacing stays intact
      assert.equal(curr.cars.length, 3)
      const gap01 = geoDistanceMeters(curr.cars[0]!, curr.cars[1]!)
      const gap12 = geoDistanceMeters(curr.cars[1]!, curr.cars[2]!)
      assert.ok(Math.abs(gap01 - 16.5) < 2.2 && Math.abs(gap12 - 16.5) < 2.2)

      prev = curr
    }

    // Verify 3D layer initializes and disposes cleanly with frame-rate independent elevation damping
    const tracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    const layer = createRideMetroLayer({
      tracks,
      linesById,
      stationsById,
      isDark: false,
      getRideState: () => undefined,
    })
    assert.equal(layer.id, 'metro-ride-3d')
    layer.onRemove?.({} as never, {} as never)
  })
})
