import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import {
  getMetroCarOffsets,
  getMetroMotionSpec,
  METRO_LINE_PROFILES,
} from '../../src/features/metro/metro-line-profiles.ts'
import {
  buildTrackSpeedLimits,
  createTrackRuns,
  planSegmentRun,
} from '../../src/features/metro/metro-motion.ts'
import { buildLineDoubleTrackPair } from '../../src/features/metro/metro-track-geometry.ts'
import {
  buildCumulativeDistances,
  nearestCoordIndexRange,
} from '../../src/features/metro/metro-tracking.ts'
import type {
  MetroNetworkSnapshot,
  MetroScheduleSnapshot,
  MetroShapesMap,
} from '../../src/features/metro/metro.types.ts'

const read = (name: string) =>
  JSON.parse(readFileSync(resolve(`public/data/metro/${name}.json`), 'utf8')) as unknown
const network = read('network') as MetroNetworkSnapshot
const schedules = read('schedules') as MetroScheduleSnapshot
const shapes = read('shapes') as MetroShapesMap
const stationsById = new Map(network.stations.map((s) => [s.id, s]))

/** Every station-to-station hop of the real timetable, in both directions. */
function realHops() {
  return schedules.patterns.flatMap((pattern) => {
    const line = network.lines.find((l) => l.id === pattern.lineId)!
    const pair = buildLineDoubleTrackPair(line, shapes)!
    const { coords } = pattern.direction === '1' ? pair.returnTrack : pair.goTrack
    const cum = buildCumulativeDistances(coords)
    let from = 0
    const stationDistMeters = pattern.stationIds.map((id, i) => {
      if (i === 0) return 0
      if (i === pattern.stationIds.length - 1) return cum.at(-1)!
      const station = stationsById.get(id)!
      from = nearestCoordIndexRange(coords, [station.lon, station.lat], from)
      return cum[from]!
    })
    const motion = getMetroMotionSpec(pattern.lineId)
    const limits = buildTrackSpeedLimits(coords, cum, motion)
    const runs = createTrackRuns({ coords, cumDistMeters: cum, stationDistMeters, motion })
    const { times } = schedules.trips.find((t) => t.patternId === pattern.id)!
    return pattern.stationIds.slice(1).map((id, i) => ({
      name: `${pattern.id} ${pattern.stationIds[i]} -> ${id}`,
      start: stationDistMeters[i]!,
      length: stationDistMeters[i + 1]! - stationDistMeters[i]!,
      run: runs(i, times[i + 1]![0]! - times[i]![1]!, i > 0),
      limits,
      motion,
    }))
  })
}

describe('Physics-based metro runs', () => {
  const hops = realHops()

  it('keeps neighbouring stations apart on the track', () => {
    for (const hop of hops) assert.ok(hop.length > 400, `${hop.name}: ${hop.length.toFixed(0)}m`)
  })

  it('arrives exactly on time without overshoot, hard braking or jerks on every hop', () => {
    const dt = 0.5 // the runs are sampled at this step; a finer one would only measure rounding
    for (const { name, run, length, motion } of hops) {
      let prev = run.sampleAt(0)
      let prevAccel = 0
      assert.deepEqual(prev, { distMeters: 0, speedKmh: 0 }, name)
      for (let t = dt; t <= run.durationSec; t += dt) {
        const now = run.sampleAt(t)
        const accel = (now.speedKmh - prev.speedKmh) / 3.6 / dt
        assert.ok(now.distMeters >= prev.distMeters - 1e-6 && now.distMeters <= length, name)
        assert.ok(now.speedKmh <= motion.maxSpeedKmh + 0.5, `${name}: ${now.speedKmh} km/h`)
        assert.ok(accel <= motion.accelMps2 * 1.05, `${name}: accelerates at ${accel}`)
        assert.ok(accel >= -motion.brakeMps2 * 1.05, `${name}: brakes at ${accel}`)
        assert.ok(Math.abs(accel - prevAccel) / dt <= motion.jerkMps3 * 2, `${name}: jerk`)
        if (t < run.dwellSec) assert.equal(now.speedKmh, 0, name)
        prev = now
        prevAccel = accel
      }
      assert.deepEqual(run.sampleAt(run.durationSec), { distMeters: length, speedKmh: 0 }, name)
    }
  })

  it('respects curve limits, and flags the few hops the timetable makes impossible', () => {
    const flagged = hops.filter((hop) => !hop.run.withinLimits)
    assert.ok(flagged.length <= 6, flagged.map((hop) => hop.name).join(', '))
    for (const { name, run, start, limits } of hops) {
      if (!run.withinLimits) continue
      for (let t = run.dwellSec; t <= run.durationSec; t += 1) {
        const { distMeters, speedKmh } = run.sampleAt(t)
        const at = Math.min(limits.length - 1, Math.round((start + distMeters) / 10))
        assert.ok(
          speedKmh <= limits[at]! * 3.6 + 3,
          `${name}: ${speedKmh} over ${limits[at]! * 3.6}`,
        )
      }
    }
  })

  it('slows for a tight curve, and shapes a short hop as accelerate-then-brake', () => {
    const motion = { ...getMetroMotionSpec('pink') }
    const coords: [number, number][] = [
      [77.6, 12.9],
      [77.605, 12.9],
      [77.605, 12.905],
    ]
    const cum = buildCumulativeDistances(coords)
    const limits = buildTrackSpeedLimits(coords, cum, motion)
    assert.equal(Math.round(limits[Math.round(cum[1]! / 10)]! * 3.6), 35)
    assert.equal(Math.round(limits[10]! * 3.6), 80)

    const short = planSegmentRun({ lengthMeters: 200, durationSec: 30, motion })
    assert.ok(short.peakSpeedKmh < 60)
    assert.equal(short.sampleAt(30).distMeters, 200)
  })
})

describe('Metro line profiles', () => {
  it('covers every operational line with dated history, six cars and labelled facts', () => {
    assert.deepEqual(Object.keys(METRO_LINE_PROFILES).sort(), network.lines.map((l) => l.id).sort())
    for (const profile of Object.values(METRO_LINE_PROFILES)) {
      const dates = profile.history.map((h) => h.date)
      assert.deepEqual(dates, [...dates].sort())
      assert.match(profile.historySourceUrl, /^https:/)
      const facts = [...profile.trains.flatMap((t) => t.facts), ...profile.motionFacts]
      for (const fact of facts) {
        assert.ok(
          fact.confidence !== 'reported' || fact.sourceUrl,
          `${profile.lineId}: ${fact.label}`,
        )
      }
      assert.equal(getMetroCarOffsets(profile.lineId).length, 6)
      assert.ok(profile.motion.maxSpeedKmh <= 80)
    }
  })

  it('does not give every line the same train', () => {
    const variants = Object.values(METRO_LINE_PROFILES).map((p) => p.consist.variant)
    assert.equal(new Set(variants).size, 3)
  })
})
