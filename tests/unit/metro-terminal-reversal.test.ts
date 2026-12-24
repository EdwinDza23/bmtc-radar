import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { geoDistanceMeters } from '../../src/core/tracking.ts'
import {
  buildMetroNetworkTrackGeometries,
  createMetroFleetMotionEngine,
} from '../../src/features/metro/metro-fleet-motion.ts'
import type { MetroInfrastructureSnapshot } from '../../src/features/metro/metro-infrastructure.types.ts'
import { buildMetroFleetGeoJson } from '../../src/features/metro/metro-map-layers.ts'
import { validateMetroInfrastructureSnapshot } from '../../src/features/metro/metro-network.ts'
import { createRideMetroLayer } from '../../src/features/metro/metro-ride3d.ts'
import {
  createMetroScheduleProvider,
  DEFAULT_METRO_TERMINAL_TIMING,
} from '../../src/features/metro/metro-schedule-provider.ts'
import {
  buildLineDoubleTrackPair,
  buildLineTerminalLayouts,
  geoToLocalPoints,
  METRO_TERMINAL_TAIL_LENGTH_METERS,
} from '../../src/features/metro/metro-track-geometry.ts'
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

const EXPECTED_TERMINALS: Record<string, { start: string; end: string }> = {
  purple: { start: 'whitefield', end: 'challaghatta' },
  green: { start: 'madavara', end: 'silk_institute' },
  yellow: { start: 'rv_road', end: 'bommasandra' },
  pink: { start: 'kalena_agrahara', end: 'tavarekere' },
}

describe('Phase 2 Metro Terminal Crossover Geometry', () => {
  it('builds continuous fallback scissors crossover layouts for both terminals of every line', () => {
    for (const line of realNetwork.lines) {
      const pair = buildLineDoubleTrackPair(line, realShapes, { filletCurves: true })!
      const layouts = buildLineTerminalLayouts(line, realShapes, {
        pair,
        corridorProfile: realInfra.corridors.find((c) => c.lineId === line.id),
      })
      assert.ok(layouts, `Expected terminal layouts for ${line.id}`)
      assert.equal(layouts.start.stationId, EXPECTED_TERMINALS[line.id]!.start)
      assert.equal(layouts.end.stationId, EXPECTED_TERMINALS[line.id]!.end)

      for (const [label, layout, inEnd, outStart] of [
        ['start', layouts.start, pair.returnTrack.coords.at(-1)!, pair.goTrack.coords[0]!],
        ['end', layouts.end, pair.goTrack.coords.at(-1)!, pair.returnTrack.coords[0]!],
      ] as const) {
        assert.equal(layout.geometrySource, 'fallback_tangent')
        assert.equal(layout.layoutType, 'scissors_crossover_tail')
        assert.ok(layout.tailLengthMeters >= METRO_TERMINAL_TAIL_LENGTH_METERS)
        assert.ok(layout.centerlineTailCoords.length >= 2)

        // Exact junction continuity: 0m gap to incoming and outgoing canonical tracks
        const xStart = layout.primaryCrossover.outCoords[0]!
        const xEnd = layout.primaryCrossover.inCoords.at(-1)!
        assert.ok(
          geoDistanceMeters({ lat: xStart[1], lon: xStart[0] }, { lat: inEnd[1], lon: inEnd[0] }) < 0.05,
          `${line.id} ${label} crossover start detached from incoming track`,
        )
        assert.ok(
          geoDistanceMeters({ lat: xEnd[1], lon: xEnd[0] }, { lat: outStart[1], lon: outStart[0] }) < 0.05,
          `${line.id} ${label} crossover end detached from outgoing track`,
        )

        // Turnout smoothness: max angle between consecutive S-curve segments <= 10°
        const pts = geoToLocalPoints(layout.primaryCrossover.outCoords, xStart)
        for (let i = 1; i < pts.length - 1; i++) {
          const a = pts[i - 1]!
          const b = pts[i]!
          const c = pts[i + 1]!
          const d1 = Math.hypot(b.x - a.x, b.y - a.y)
          const d2 = Math.hypot(c.x - b.x, c.y - b.y)
          if (d1 < 0.1 || d2 < 0.1) continue
          const dot = Math.max(
            -1,
            Math.min(1, ((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) / (d1 * d2)),
          )
          const angleDeg = (Math.acos(dot) * 180) / Math.PI
          assert.ok(angleDeg <= 10, `${line.id} ${label} crossover bend ${angleDeg.toFixed(1)}° > 10°`)
        }
      }
    }
  })

  it('uses explicit crossover infrastructure specs when supplied in corridorProfile', () => {
    const pink = realNetwork.lines.find((l) => l.id === 'pink')!
    const pair = buildLineDoubleTrackPair(pink, realShapes, { filletCurves: true })!
    const customStart = pair.returnTrack.coords.at(-1)!
    const customMid: [number, number] = [customStart[0] + 0.0002, customStart[1] + 0.0003]
    const layouts = buildLineTerminalLayouts(pink, realShapes, {
      pair,
      corridorProfile: {
        lineId: 'pink',
        defaultMetroZ: 10.6,
        defaultViaductWidthMeters: 4.8,
        defaultPillarSpacingMeters: 28,
        anchors: [],
        terminals: [
          {
            stationId: 'tavarekere',
            layoutType: 'explicit_crossover',
            tailLengthMeters: 120,
            platformDwellSec: 30,
            reversingPauseSec: 12,
            goToReturnCrossoverCoords: [pair.goTrack.coords.at(-1)!, customMid],
          },
        ],
      },
    })!
    assert.equal(layouts.end.geometrySource, 'infrastructure')
    assert.equal(layouts.end.layoutType, 'explicit_crossover')
    assert.equal(layouts.end.tailLengthMeters, 120)
    assert.equal(layouts.end.platformDwellSec, 30)
    assert.equal(layouts.end.reversingPauseSec, 12)
    assert.equal(layouts.start.geometrySource, 'fallback_tangent')
  })
})

describe('Phase 2 GO -> RETURN -> GO Terminal Reversal Simulation', () => {
  const provider = createMetroScheduleProvider(
    {
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
    },
    { enableTerminalReversal: true },
  )

  it('cycles continuously across both terminals for all 4 lines with persistent train IDs and zero jumps', () => {
    const baseMs = istMs(2026, 12, 22, 9, 0, 0)
    const turnSec =
      DEFAULT_METRO_TERMINAL_TIMING.platformDwellSec +
      DEFAULT_METRO_TERMINAL_TIMING.crossoverOutSec +
      DEFAULT_METRO_TERMINAL_TIMING.reversingPauseSec +
      DEFAULT_METRO_TERMINAL_TIMING.crossoverInSec +
      DEFAULT_METRO_TERMINAL_TIMING.returnDwellSec

    const tripDurByLine: Record<string, number> = {
      pink: 900,
      yellow: 2340,
      green: 4440,
      purple: 5400,
    }

    for (const line of realNetwork.lines) {
      const pair = buildLineDoubleTrackPair(line, realShapes, { filletCurves: true })!
      const trainId = `${line.id}-MF-T01`
      const cycleDur = 2 * tripDurByLine[line.id]! + 2 * turnSec
      const stepSec = 4 // fine enough to catch every phase including 8s reversing_pause

      const seenPhases = new Set<string>()
      const seenDirections = new Set<string>()
      const seenCycles = new Set<number>()
      const goStationsSeen: string[] = []
      const retStationsSeen: string[] = []
      let targetCycle: number | undefined

      let prevLat: number | undefined
      let prevLon: number | undefined
      let maxStepJumpM = 0

      // Sample 1.6 full cycles starting from 09:00 IST so a complete GO + RETURN cycle is captured
      const sampleSpanSec = line.id === 'pink' ? Math.round(cycleDur * 1.6) : cycleDur + 60
      for (let t = 0; t <= sampleSpanSec; t += stepSec) {
        const res = provider.getTrainsAt(baseMs + t * 1000)
        const tr = res.trains.find((x) => x.id === trainId)
        assert.ok(tr, `Expected persistent train ${trainId} at t=+${t}s`)
        if (targetCycle === undefined && tr.direction === '0' && !tr.isReversing && tr.progressPercentage < 5) {
          targetCycle = tr.cycleIndex ?? 0
        }

        seenDirections.add(tr.direction)
        seenCycles.add(tr.cycleIndex ?? 0)
        if (tr.isReversing && tr.reversalPhase) {
          seenPhases.add(`${tr.reversalTerminalId}:${tr.reversalPhase}`)
          if (tr.reversalPhase === 'platform_dwell' || tr.reversalPhase === 'reversing_pause') {
            assert.equal(tr.speedKmh, 0, `${trainId} should be stopped during ${tr.reversalPhase}`)
          }
          if (tr.reversalPhase === 'crossover_out' || tr.reversalPhase === 'crossover_in') {
            assert.ok(tr.speedKmh <= 30.1, `${trainId} exceeded crossover turnout speed: ${tr.speedKmh}`)
          }
          assert.ok(tr.consistCars && tr.consistCars.length === 3)
        } else {
          // On main running line: verify exact parallel track adherence
          const ownCoords = tr.direction === '1' ? pair.returnTrack.coords : pair.goTrack.coords
          const oppCoords = tr.direction === '1' ? pair.goTrack.coords : pair.returnTrack.coords
          const dOwn = distanceToPolylineMeters(tr.lat, tr.lon, ownCoords)
          const dOpp = distanceToPolylineMeters(tr.lat, tr.lon, oppCoords)
          assert.ok(dOwn < 0.3, `${trainId} dir=${tr.direction} off own track by ${dOwn.toFixed(2)}m`)
          assert.ok(dOpp >= 3.8, `${trainId} dir=${tr.direction} too close to opposite track: ${dOpp.toFixed(2)}m`)

          if (tr.currentStationId && tr.cycleIndex === targetCycle) {
            if (tr.direction === '0' && goStationsSeen.at(-1) !== tr.currentStationId) {
              goStationsSeen.push(tr.currentStationId)
            }
            if (tr.direction === '1' && retStationsSeen.at(-1) !== tr.currentStationId) {
              retStationsSeen.push(tr.currentStationId)
            }
          }
        }

        if (prevLat !== undefined && prevLon !== undefined) {
          const jump = geoDistanceMeters({ lat: prevLat, lon: prevLon }, { lat: tr.lat, lon: tr.lon })
          if (jump > maxStepJumpM) maxStepJumpM = jump
          // At 90 km/h (25 m/s) over 4s, max legit step is ~100m (+ slight allowance)
          assert.ok(jump < 130, `${trainId} jumped ${jump.toFixed(1)}m in ${stepSec}s at t=+${t}s (phase=${tr.reversalPhase ?? 'run'})`)
        }
        prevLat = tr.lat
        prevLon = tr.lon
      }

      assert.deepEqual([...seenDirections].sort(), ['0', '1'], `${trainId} must run both GO and RETURN`)
      assert.ok(seenCycles.size >= 2, `${trainId} must increment cycleIndex across repeated cycles`)

      const term = EXPECTED_TERMINALS[line.id]!
      for (const termId of [term.start, term.end]) {
        for (const phase of [
          'platform_dwell',
          'crossover_out',
          'reversing_pause',
          'crossover_in',
          'return_dwell',
        ]) {
          assert.ok(
            seenPhases.has(`${termId}:${phase}`),
            `${trainId} missing phase ${termId}:${phase}`,
          )
        }
      }

      // Station order on RETURN leg must reverse GO leg for Pink (and every full cycle captured)
      if (line.id === 'pink') {
        assert.ok(goStationsSeen.length >= 4 && retStationsSeen.length >= 4, `Expected Pink stations, got GO=${goStationsSeen.length} RET=${retStationsSeen.length}`)
        assert.equal(goStationsSeen[0], EXPECTED_TERMINALS.pink!.start)
        assert.equal(retStationsSeen[0], EXPECTED_TERMINALS.pink!.end)
      }
      assert.ok(maxStepJumpM < 130)
    }
  })

  it('prevents duplicate trains, overlapping trains, and conflicting terminal occupancy across service hours', () => {
    // Sweep weekday 06:30 -> 22:00 IST every 60 seconds
    for (let sec = 6.5 * 3600; sec <= 22 * 3600; sec += 60) {
      const ms = istMs(2026, 12, 22, 0, 0, 0) + sec * 1000
      const res = provider.getTrainsAt(ms)
      assert.equal(res.status, 'ok')
      assert.ok(res.trains.length >= 20, `Expected active cyclic fleet at ${sec}s`)

      // 1. Unique train IDs
      const ids = new Set(res.trains.map((t) => t.id))
      assert.equal(ids.size, res.trains.length, `Duplicate train ID at ${sec}s`)

      // 2. At most 1 train reversing at any terminal block
      const occupied = new Map<string, string>()
      for (const tr of res.trains) {
        if (tr.isReversing && tr.reversalTerminalId) {
          const key = `${tr.lineId}:${tr.reversalTerminalId}`
          assert.ok(
            !occupied.has(key),
            `Terminal conflict at ${key} at ${sec}s: ${occupied.get(key)} and ${tr.id}`,
          )
          occupied.set(key, tr.id)
        }
      }

      // 3. Same-line same-direction trains maintain >= 150m spacing (no overlap)
      for (const line of realNetwork.lines) {
        for (const dir of ['0', '1'] as const) {
          const group = res.trains.filter(
            (t) => t.lineId === line.id && t.direction === dir && !t.isReversing,
          )
          for (let i = 0; i < group.length; i++) {
            for (let j = i + 1; j < group.length; j++) {
              const sep = geoDistanceMeters(group[i]!, group[j]!)
              assert.ok(
                sep >= 150,
                `Same-track spacing violation on ${line.id} dir=${dir} at ${sec}s: ${group[i]!.id} vs ${group[j]!.id} (${sep.toFixed(1)}m)`,
              )
            }
          }
        }
      }
    }
  })

  it('smoothly interpolates Pink Line reversal through MetroFleetMotionEngine and 3D layer', () => {
    const baseMs = istMs(2026, 12, 22, 9, 0, 0)
    const engine = createMetroFleetMotionEngine()
    const targetId = 'pink-MF-T01'

    // Locate the first timestamp where pink-MF-T01 enters tavarekere platform_dwell
    let dwellStartMs = baseMs
    for (let s = 0; s < 2200; s += 2) {
      const snap = provider.getTrainsAt(baseMs + s * 1000)
      const tr = snap.trains.find((t) => t.id === targetId)
      if (tr?.isReversing && tr.reversalPhase === 'platform_dwell' && tr.reversalTerminalId === 'tavarekere') {
        dwellStartMs = baseMs + s * 1000
        break
      }
    }

    let maxCarGap = 0
    let sawCrossoverOffset = false
    let prevMotionLat: number | undefined
    let prevMotionLon: number | undefined
    const pinkPair = buildLineDoubleTrackPair(
      realNetwork.lines.find((l) => l.id === 'pink')!,
      realShapes,
      { filletCurves: true },
    )!

    for (let s = -10; s <= 130; s += 1) {
      const nowMs = dwellStartMs + s * 1000
      const snap = provider.getTrainsAt(nowMs)
      engine.updateSnapshot({
        trains: snap.trains,
        shapes: realShapes,
        evaluatedAtMs: nowMs,
        status: snap.status,
        nowMs,
      })
      const sampled = engine.sampleAt(nowMs, 1 / 6)
      const tr = sampled.find((t) => t.record.id === targetId)
      assert.ok(tr, `Motion engine dropped reversing train at s=${s}`)
      assert.equal(tr.cars.length, 3)

      const car01 = geoDistanceMeters(tr.cars[0]!, tr.cars[1]!)
      const car12 = geoDistanceMeters(tr.cars[1]!, tr.cars[2]!)
      maxCarGap = Math.max(maxCarGap, Math.abs(car01 - 16.5), Math.abs(car12 - 16.5))

      if (tr.record.reversalPhase === 'crossover_out') {
        const dGo = distanceToPolylineMeters(tr.lat, tr.lon, pinkPair.goTrack.coords)
        if (dGo > 2.0) sawCrossoverOffset = true
      }

      if (prevMotionLat !== undefined && prevMotionLon !== undefined) {
        const step = geoDistanceMeters(
          { lat: prevMotionLat, lon: prevMotionLon },
          { lat: tr.lat, lon: tr.lon },
        )
        assert.ok(step < 40, `Motion engine jumped ${step.toFixed(1)}m at s=${s} (${tr.record.reversalPhase})`)
      }
      prevMotionLat = tr.lat
      prevMotionLon = tr.lon

      // Verify GeoJSON carries reversal properties
      if (tr.record.reversalPhase === 'crossover_out') {
        const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))
        const geo = buildMetroFleetGeoJson([tr.record], linesById, targetId, false)
        const props = geo.features[0]?.properties
        assert.equal(props?.isReversing, true)
        assert.equal(props?.trackRole, 'crossover')
        assert.equal(props?.reversalPhase, 'crossover_out')
        assert.match(String(props?.label), /Turnaround/)
      }
    }

    assert.ok(sawCrossoverOffset, 'Expected train to physically traverse crossover tail off the main track')
    assert.ok(maxCarGap < 2.5, `3-car consist spacing drifted by ${maxCarGap.toFixed(2)}m during reversal`)

    // Verify 3D layer builds extended terminal tails & scissors crossover rails cleanly and disposes
    const tracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))
    const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))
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
