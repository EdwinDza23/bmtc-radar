import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  carryRideCameraPose,
  computeRideCameraTarget,
  geoDistanceMeters,
  rideSceneLiftMeters,
  type RideCameraTarget,
} from '../../src/core/tracking.ts'
import { buildCumulativeDistances, sliceGeoPolyline } from '../../src/features/metro/metro-tracking.ts'

const VIEWPORT_HEIGHT = 800
const point = { lat: 12.98, lon: 77.59, bearing: 90 }

/** Independent copy of MapLibre's center -> eye model. */
function eyeOf(cam: RideCameraTarget) {
  const metersPerPx =
    (2 * Math.PI * 6378137 * Math.cos((cam.center[1] * Math.PI) / 180)) / (512 * 2 ** cam.zoom)
  const dist = (0.5 / Math.tan((cam.fov * Math.PI) / 360)) * VIEWPORT_HEIGHT * metersPerPx
  return cam.elevation + dist * Math.cos((cam.pitch * Math.PI) / 180)
}

const target = (camera: 'front' | 'chase', baseElevationMeters: number, tunnel = false) =>
  computeRideCameraTarget({
    point,
    camera,
    mode: 'metro',
    currentBearing: 0,
    orbitOffset: 0,
    orbitSpinDegrees: 0,
    baseElevationMeters,
    viewportHeight: VIEWPORT_HEIGHT,
    tunnelTail: tunnel
      ? { lat: 12.98, lon: 77.5897, bearing: 90, elevationMeters: baseElevationMeters, pitchRad: 0 }
      : undefined,
  })

describe('Metro ride camera', () => {
  it('keeps the front eye at cab height above the rail on every level', () => {
    for (const rail of [-15.8, -8.3, 0.4, 16]) {
      const above = eyeOf(target('front', rail)) - rail
      assert.ok(above > 2 && above < 4, `eye ${above.toFixed(2)} m above a rail at ${rail} m`)
    }
  })

  it('keeps the underground chase eye inside the 5.4 m bore', () => {
    const above = eyeOf(target('chase', -8.3, true)) + 8.3
    assert.ok(above > 3 && above < 5.2, `eye ${above.toFixed(2)} m above rail`)
  })

  it('lifts the scene only when the eye would sink below sea level', () => {
    const under = target('front', -8.3)
    const lift = rideSceneLiftMeters(under, VIEWPORT_HEIGHT)
    assert.ok(Math.abs(eyeOf(under) + lift - 0.5) < 0.05)
    assert.equal(rideSceneLiftMeters(target('front', 12), VIEWPORT_HEIGHT), 0)
  })

  it('carries the camera rigidly with the train', () => {
    const cam = target('chase', 10)
    const from = { lat: 12.98, lon: 77.59, elevation: 10 }
    const to = { lat: 12.981, lon: 77.592, elevation: 9 }
    const moved = carryRideCameraPose(cam, from, to)
    assert.ok(Math.abs(moved.center[0] - cam.center[0] - 0.002) < 1e-9)
    assert.ok(Math.abs(moved.center[1] - cam.center[1] - 0.001) < 1e-9)
    assert.equal(moved.elevation, cam.elevation - 1)
    assert.equal(moved.pitch, cam.pitch)
  })

  it('splits a line into pieces that meet exactly once', () => {
    const line: [number, number][] = [
      [77.59, 12.98],
      [77.592, 12.98],
      [77.593, 12.982],
      [77.595, 12.983],
    ]
    const cum = buildCumulativeDistances(line)
    const total = cum.at(-1)!
    const a = sliceGeoPolyline(line, cum, 0, 300)
    const b = sliceGeoPolyline(line, cum, 300, total)
    const [end, start] = [a.at(-1)!, b[0]!]
    assert.ok(geoDistanceMeters({ lat: end[1], lon: end[0] }, { lat: start[1], lon: start[0] }) < 0.01)
    const length = buildCumulativeDistances(a).at(-1)! + buildCumulativeDistances(b).at(-1)!
    assert.ok(Math.abs(length - total) < 0.5)
  })
})
