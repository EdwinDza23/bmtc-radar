import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  applyRideZoom,
  clampRideZoomOffset,
  computeRideCameraTarget,
  rideWheelZoomDelta,
  type RideCamera,
} from '../../src/core/tracking.ts'

const base = (camera: RideCamera | undefined, mode: 'bmtc' | 'metro' = 'bmtc') =>
  computeRideCameraTarget({
    point: { lat: 12.97, lon: 77.59, bearing: 30 },
    camera,
    mode,
    currentBearing: 0,
    orbitOffset: 0,
    orbitSpinDegrees: 0,
    viewportHeight: 800,
  })

/** Distance from the eye to the centre of the view, up to a constant factor. */
const eyeDistance = ({ zoom, fov }: { zoom: number; fov: number }) =>
  1 / Math.tan((fov * Math.PI) / 360) / 2 ** zoom

describe('ride zoom', () => {
  it('zooms every camera in and out, in both modes', () => {
    for (const mode of ['bmtc', 'metro'] as const) {
      for (const camera of [
        undefined,
        'chase',
        'front',
        'window',
        'side',
        'orbit',
        'aerial',
        'map',
      ] as const) {
        const target = base(camera, mode)
        const closer = applyRideZoom(target, { camera, zoomOffset: 0.5 })
        const wider = applyRideZoom(target, { camera, zoomOffset: -0.4 })
        assert.ok(closer.zoom > target.zoom && wider.zoom < target.zoom, `${mode} ${camera}`)
      }
    }
  })

  it('zooms the lens in the driver and window views without moving the eye', () => {
    for (const camera of ['front', 'window'] as const) {
      const target = base(camera)
      for (const zoomOffset of [-0.4, 0.3, 1.2]) {
        const zoomed = applyRideZoom(target, { camera, zoomOffset })
        assert.ok(Math.abs(eyeDistance(zoomed) / eyeDistance(target) - 1) < 1e-9)
        assert.equal(zoomed.fov < target.fov, zoomOffset > 0)
      }
    }
  })

  it('stops at the limit, so scrolling back works at once', () => {
    for (const camera of [undefined, 'chase', 'front', 'orbit', 'aerial', 'map'] as const) {
      const target = base(camera)
      const most = clampRideZoomOffset(50, target, camera)
      const least = clampRideZoomOffset(-50, target, camera)
      assert.ok(most > 0 && most < 8 && least < 0 && least > -8, `${camera}: ${least} to ${most}`)
      assert.ok(clampRideZoomOffset(most - 0.2, target, camera) < most)
    }
  })

  it('gives wheels and trackpads a similar, bounded step in the right direction', () => {
    const wheel = rideWheelZoomDelta({ deltaY: -100, deltaMode: 0, ctrlKey: false })
    const lines = rideWheelZoomDelta({ deltaY: -3, deltaMode: 1, ctrlKey: false })
    assert.ok(wheel > 0.2 && wheel < 0.4 && Math.abs(wheel - lines) < 0.1)
    assert.ok(rideWheelZoomDelta({ deltaY: 8, deltaMode: 0, ctrlKey: true }) < 0)
    assert.equal(rideWheelZoomDelta({ deltaY: 9_000, deltaMode: 0, ctrlKey: false }), -0.5)
  })
})
