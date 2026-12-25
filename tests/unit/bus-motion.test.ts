import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createBusMotionEngine, type BusMotionEngine } from '../../src/features/bmtc/bus-motion.ts'
import {
  buildRoadPath,
  projectToRoad,
  sampleRoad,
  toLatLon,
  toMapPoint,
} from '../../src/features/bmtc/bus-road-path.ts'
import type { Vehicle } from '../../src/types.ts'

const vehicle = (x: number, y: number, bearing?: number): Vehicle => ({
  id: 'KA-1',
  routeId: 'r1',
  tripId: 't1',
  ...toLatLon(x, y),
  bearing,
  timestamp: 0,
})

/** An L-shaped road: 1 km north, then 1 km east. */
const corner = buildRoadPath(
  [
    [0, 0],
    [0, 1_000],
    [1_000, 1_000],
  ].map(([x, y]) => {
    const { lat, lon } = toLatLon(x!, y!)
    return [lon, lat]
  }),
)

/** Follows a bus frame by frame and checks that nothing jumps. */
function drive(engine: BusMotionEngine, fromMs: number, toMs: number) {
  let previous = engine.poseAt('KA-1', fromMs)!
  let meters = 0
  for (let now = fromMs + 50; now <= toMs; now += 50) {
    const pose = engine.poseAt('KA-1', now)!
    const a = toMapPoint(previous.lat, previous.lon)
    const b = toMapPoint(pose.lat, pose.lon)
    const step = Math.hypot(b.x - a.x, b.y - a.y)
    assert.ok(step < 1.6, `jumped ${step.toFixed(2)} m in 50 ms at ${now}`)
    assert.ok(
      Math.abs(pose.speedMps - previous.speedMps) < 0.6,
      `speed jumped ${previous.speedMps.toFixed(2)} -> ${pose.speedMps.toFixed(2)} at ${now}`,
    )
    const turn = Math.abs(((pose.bearing - previous.bearing + 540) % 360) - 180)
    assert.ok(turn < 12, `turned ${turn.toFixed(1)}° in 50 ms at ${now}`)
    meters += step
    previous = pose
  }
  return meters
}

describe('live bus motion', () => {
  it('keeps moving between sparse GPS positions without a jump or a stop', () => {
    const engine = createBusMotionEngine({})
    engine.update([vehicle(0, 0, 0)], 0)
    let now = 0
    for (let fix = 1; fix <= 5; fix++) {
      engine.update([vehicle(0, fix * 400, 0)], now)
      drive(engine, now, now + 60_000)
      assert.ok(engine.poseAt('KA-1', now + 30_000)!.speedMps > 3, 'drives halfway to a fix')
      now += 60_000
    }
    const end = engine.poseAt('KA-1', now)!
    assert.ok(Math.abs(toMapPoint(end.lat, end.lon).y - 2_000) < 60)
  })

  it('spreads the work over frames when it is out of time, without losing a bus', () => {
    const engine = createBusMotionEngine({ budgetMs: 0 })
    const fleet = (y: number) =>
      Array.from({ length: 20 }, (_, i) => ({ ...vehicle(0, y, 0), id: `bus-${i}` }))
    engine.update(fleet(0), 0)
    assert.equal(engine.poseAt('bus-19', 0), undefined)
    for (let i = 0; i < 20; i++) engine.settle(i * 16)
    engine.update(fleet(300), 20_000)
    for (let i = 0; i < 20; i++) engine.settle(20_000 + i * 16)
    for (let i = 0; i < 20; i++) {
      const pose = engine.poseAt(`bus-${i}`, 90_000)!
      assert.ok(toMapPoint(pose.lat, pose.lon).y > 280)
    }
  })

  it('keeps up with a bus that reports often', () => {
    const engine = createBusMotionEngine({})
    for (let now = 0; now <= 300_000; now += 20_000) {
      engine.update([vehicle(0, (now / 1000) * 8, 0)], now)
      for (let at = now; at < now + 20_000; at += 500) {
        const { speedMps } = engine.poseAt('KA-1', at)!
        assert.ok(speedMps < 15, `raced at ${speedMps} m/s to catch up`)
      }
    }
    const pose = engine.poseAt('KA-1', 320_000)!
    assert.ok(Math.abs(pose.speedMps - 8) < 1.5, `${pose.speedMps} m/s`)
    assert.ok(320 * 8 - toMapPoint(pose.lat, pose.lon).y < 250, 'fell behind')
  })

  it('changes position at least every half second while it drives', () => {
    const engine = createBusMotionEngine({})
    engine.update([vehicle(0, 0, 0)], 0)
    engine.update([vehicle(0, 300, 0)], 20_000)
    for (let now = 20_500; now < 80_000; now += 500) {
      const before = engine.poseAt('KA-1', now - 500)!
      const after = engine.poseAt('KA-1', now)!
      assert.ok(after.lat > before.lat, `stood still at ${now}`)
    }
  })

  it('follows the road around a corner instead of cutting it', () => {
    const engine = createBusMotionEngine({ roadOf: () => corner })
    engine.update([vehicle(4, 800, 0)], 0)
    engine.update([vehicle(200, 996, 90)], 20_000)
    drive(engine, 20_000, 84_000)
    for (let now = 24_000; now < 84_000; now += 1_000) {
      const pose = engine.poseAt('KA-1', now)!
      const place = projectToRoad(corner, toMapPoint(pose.lat, pose.lon))!
      assert.ok(place.distance < 2, `${place.distance.toFixed(1)} m off the road`)
    }
    assert.ok(Math.abs(engine.poseAt('KA-1', 84_000)!.bearing - 90) < 2)
  })

  it('waits rather than reversing when a position lies behind the drawn bus', () => {
    const engine = createBusMotionEngine({ roadOf: () => corner })
    engine.update([vehicle(0, 100, 0)], 0)
    engine.update([vehicle(0, 500, 0)], 20_000)
    drive(engine, 20_000, 86_000)
    engine.update([vehicle(0, 460, 0)], 86_000)
    let last = engine.poseAt('KA-1', 86_000)!.lat
    drive(engine, 86_000, 100_000)
    for (let now = 86_100; now < 100_000; now += 100) {
      const { lat } = engine.poseAt('KA-1', now)!
      assert.ok(lat >= last - 1e-9, 'moved backwards')
      last = lat
    }
    assert.ok(engine.poseAt('KA-1', 100_000)!.speedMps < 0.05)
  })

  it('stays put when GPS wanders around a standing bus', () => {
    const engine = createBusMotionEngine({})
    engine.update([vehicle(0, 0, 40)], 0)
    engine.update([vehicle(4, -3, 200)], 20_000)
    const pose = engine.poseAt('KA-1', 40_000)!
    assert.ok(Math.hypot(toMapPoint(pose.lat, pose.lon).x, toMapPoint(pose.lat, pose.lon).y) < 1)
    assert.ok(Math.abs(pose.bearing - 40) < 0.1)
  })

  it('appears at its position after an impossible jump or a long silence', () => {
    const engine = createBusMotionEngine({})
    engine.update([vehicle(0, 0, 0)], 0)
    engine.update([vehicle(0, 9_000, 0)], 20_000)
    assert.ok(Math.abs(toMapPoint(engine.poseAt('KA-1', 20_000)!.lat, 77.6).y - 9_000) < 1)
    engine.update([vehicle(0, 9_800, 0)], 200_000)
    assert.ok(Math.abs(toMapPoint(engine.poseAt('KA-1', 200_000)!.lat, 77.6).y - 9_800) < 1)
  })

  it('moves onto its road without a jump once the shape has loaded', () => {
    let loaded = false
    const engine = createBusMotionEngine({ roadOf: () => (loaded ? corner : undefined) })
    engine.update([vehicle(6, 700, 0)], 0)
    engine.update([vehicle(6, 900, 0)], 20_000)
    drive(engine, 20_000, 40_000)
    const before = engine.poseAt('KA-1', 40_000)!
    loaded = true
    engine.replan(40_000)
    const after = engine.poseAt('KA-1', 40_000)!
    assert.ok(Math.abs(before.lat - after.lat) < 1e-7 && Math.abs(before.lon - after.lon) < 1e-7)
    drive(engine, 40_000, 100_000)
  })
})

describe('bus road paths', () => {
  it('rounds corners and keeps headings continuous through them', () => {
    let last = sampleRoad(corner, 900).heading
    for (let along = 901; along < 1_100; along++) {
      const { heading } = sampleRoad(corner, along)
      assert.ok(Math.abs(((heading - last + 540) % 360) - 180) < 9)
      last = heading
    }
  })

  it('uses the heading to choose between two passes of the same spot', () => {
    const outAndBack = buildRoadPath(
      [
        [0, 0],
        [0, 1_000],
        [8, 1_000],
        [8, 0],
      ].map(([x, y]) => {
        const { lat, lon } = toLatLon(x!, y!)
        return [lon, lat]
      }),
    )
    const spot = { x: 4, y: 500 }
    assert.ok(Math.abs(projectToRoad(outAndBack, spot, { heading: 0 })!.along - 500) < 5)
    assert.ok(projectToRoad(outAndBack, spot, { heading: 180 })!.along > 1_400)
  })
})
