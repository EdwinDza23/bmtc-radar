import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { MercatorCoordinate } from 'maplibre-gl'
import * as THREE from 'three'
import { decodePolyline } from '../../src/core/polyline.ts'
import {
  buildCurvedBandGeometry,
  buildTrackFrameSampler,
  chooseClearPlatformSide,
  classifyBengaluruBuilding,
  createStationSignTexture,
  smoothMetroTrackPoints,
  type LocalPoint,
  type TrackFrameSample,
} from '../../src/features/metro/metro-environment3d.ts'
import { createRideMetroLayer } from '../../src/features/metro/metro-ride3d.ts'
import { calculateMetroRoutes } from '../../src/features/metro/metro-routing.ts'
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

describe('Metro Phase 3 track-aware stations & Bengaluru environment', () => {
  it('collapses GTFS hairpin spurs and avoids platform overlap on Yeshwanthpur curve', () => {
    const green = realNetwork.lines.find((l) => l.id === 'green')!
    const rawCoords = decodePolyline(realShapes[green.directions[0]!.shapeId]!)
    const ypr = realNetwork.stations.find((s) => s.id === 'yeshwanthpur')!

    const anchor = MercatorCoordinate.fromLngLat([ypr.lon, ypr.lat])
    const metres = anchor.meterInMercatorCoordinateUnits()
    const rawLocal: LocalPoint[] = rawCoords.map(([lon, lat]) => {
      const m = MercatorCoordinate.fromLngLat([lon, lat])
      return { x: (m.x - anchor.x) / metres, y: (anchor.y - m.y) / metres }
    })

    const smoothed = smoothMetroTrackPoints(rawLocal)
    assert.ok(smoothed.length > rawLocal.length, 'Expected curved bend subdivision')

    // Ensure no 180-degree zero-length hairpin reversals remain in smoothed track
    for (let i = 1; i < smoothed.length - 1; i++) {
      const a = smoothed[i - 1]!
      const b = smoothed[i]!
      const c = smoothed[i + 1]!
      const d1 = Math.hypot(b.x - a.x, b.y - a.y)
      const d2 = Math.hypot(c.x - b.x, c.y - b.y)
      if (d1 > 0.5 && d2 > 0.5) {
        const dot = ((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) / (d1 * d2)
        assert.ok(dot > -0.8, `Unexpected sharp reversal at smoothed vertex ${i}: dot=${dot}`)
      }
    }

    const sampler = buildTrackFrameSampler(smoothed)
    const proj = sampler.projectPoint(0, 0) // Yeshwanthpur is at local (0, 0)
    const side = chooseClearPlatformSide(sampler, proj.distMeters, 28)

    const samples: TrackFrameSample[] = []
    for (let d = proj.distMeters - 28; d <= proj.distMeters + 28; d += 4) {
      samples.push(sampler.sampleAt(d))
    }
    const platGeo = buildCurvedBandGeometry(samples, 2.08, 6.55, 0, 1.06, side)
    assert.ok(platGeo, 'Expected curved platform geometry')

    // Verify every vertex of the curved platform stays clear (>= 1.85m) of the track centerline
    const pos = platGeo.getAttribute('position')
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i)
      const vy = pos.getY(i)
      const nearTrack = sampler.projectPoint(vx, vy)
      const dist = Math.sqrt(nearTrack.distSq)
      assert.ok(
        dist >= 1.85,
        `Platform vertex ${i} overlapped track centerline (${dist.toFixed(2)}m < 1.85m)`,
      )
    }
    platGeo.dispose()
  })

  it('classifies residential vs commercial buildings with realistic height and color variation', () => {
    const residentialHeights = new Set<number>()
    for (let i = 0; i < 8; i++) {
      const res = classifyBengaluruBuilding({
        kind: 'building',
        areaM2: 80 + i * 22,
        inCommercialZone: false,
        seedVal: 1000 + i * 37,
      })
      assert.equal(res.isCommercial, false)
      assert.ok(res.heightMeters >= 6 && res.heightMeters <= 15)
      residentialHeights.add(Math.round(res.heightMeters * 10))
    }
    assert.ok(residentialHeights.size >= 4, 'Expected varied residential heights')

    const commercial = classifyBengaluruBuilding({
      kind: 'commercial',
      areaM2: 850,
      inCommercialZone: true,
      seedVal: 4242,
    })
    assert.equal(commercial.isCommercial, true)
    assert.ok(commercial.heightMeters >= 18)
  })

  it('provides Kannada translations for all Namma Metro stations and builds signage texture safely', () => {
    for (const st of realNetwork.stations) {
      assert.ok(st.translations?.kn?.trim(), `Missing Kannada name for ${st.id}`)
    }
    const tex = createStationSignTexture('Yeshwanthpur', 'ಯಶವಂತಪುರ', '#4CAF47')
    assert.ok(tex)
    tex.dispose()
  })

  it('builds upgraded Metro 3D layer with stationsById and disposes all resources cleanly', () => {
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'kalena_agrahara', 'tavarekere', {
      dateStr: '20261222',
      timeSec: 9 * 3600,
    })
    assert.equal(res.status, 'ok')
    const estimator = createMetroPositionEstimator({
      journey: res.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      dateStr: '20261222',
    })
    const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))
    const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))

    const layer = createRideMetroLayer({
      tracks: estimator.tracks,
      linesById,
      stationsById,
      isDark: false,
      getRideState: () => ({
        camera: 'chase',
        cars: estimator.getConsistCarsAt(estimator.journeyStartSec! + 60),
        activeLineId: 'pink',
        activeLegIndex: 0,
        lighting: 'sunset',
      }),
    })

    const fakeMap = { getCanvas: () => ({}) } as never
    let disposedCount = 0
    const origDispose = THREE.BufferGeometry.prototype.dispose
    THREE.BufferGeometry.prototype.dispose = function () {
      disposedCount += 1
      return origDispose.call(this)
    }
    try {
      layer.onRemove?.(fakeMap, {} as WebGL2RenderingContext)
      assert.ok(disposedCount >= 12, `Expected >=12 disposed geometries, got ${disposedCount}`)
    } finally {
      THREE.BufferGeometry.prototype.dispose = origDispose
    }
  })
})
