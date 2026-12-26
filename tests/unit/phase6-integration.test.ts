import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import * as THREE from 'three'
import {
  advanceGeoPosition,
  computeRideCameraTarget,
  geoBearingBetween,
  geoDistanceMeters,
} from '../../src/core/tracking.ts'
import {
  createEmptyTransientState,
  isModeResponseCurrent,
  switchTransportModeState,
  type ModeSwitchSessionState,
} from '../../src/core/transport-mode.ts'
import { vehiclesAtTime } from '../../src/features/bmtc/bmtc-helpers.ts'
import { decodeVehiclePositions } from '../../src/realtime.ts'
import { createRideBusLayer } from '../../src/ride3d.ts'
import {
  buildMetroDisplayLines,
  clearMetroNetworkCache,
  loadMetroSchedules,
  loadMetroShapes,
  validateMetroScheduleSnapshot,
} from '../../src/features/metro/metro-network.ts'
import {
  calculateMetroFare,
  clearMetroFareCache,
  validateGtfsFaresSnapshot,
  validateMetroFareCatalog,
} from '../../src/features/metro/metro-fares.ts'
import {
  buildMetroJourneyGeoJson,
  buildMetroLinesGeoJson,
  ensureMetroLayers,
  removeMetroLayersAndSources,
  type MetroMapHost,
} from '../../src/features/metro/metro-map-layers.ts'
import { calculateMetroRoutes } from '../../src/features/metro/metro-routing.ts'
import {
  createMetroPositionEstimator,
  createMetroTimeline,
  getMetroTimelineSeconds,
  pauseMetroTimeline,
  resumeMetroTimeline,
  setMetroTimelineSpeed,
} from '../../src/features/metro/metro-tracking.ts'
import type {
  GtfsFaresSnapshot,
  MetroFareCatalog,
} from '../../src/features/metro/metro-fare.types.ts'
import type {
  MetroNetworkSnapshot,
  MetroPlannedNetworkSnapshot,
  MetroScheduleSnapshot,
  MetroShapesMap,
} from '../../src/features/metro/metro.types.ts'

const realNetwork = JSON.parse(
  readFileSync(resolve('public/data/metro/network.json'), 'utf8'),
) as MetroNetworkSnapshot
const realPlanned = JSON.parse(
  readFileSync(resolve('public/data/metro/planned-network.json'), 'utf8'),
) as MetroPlannedNetworkSnapshot
const realSchedules = JSON.parse(
  readFileSync(resolve('public/data/metro/schedules.json'), 'utf8'),
) as MetroScheduleSnapshot
const realShapes = JSON.parse(
  readFileSync(resolve('public/data/metro/shapes.json'), 'utf8'),
) as MetroShapesMap
const realCatalog = JSON.parse(
  readFileSync(resolve('public/data/metro/fares.json'), 'utf8'),
) as MetroFareCatalog
const realGtfsFares = JSON.parse(
  readFileSync(resolve('public/data/metro/fares-gtfs.json'), 'utf8'),
) as GtfsFaresSnapshot

describe('Phase 6 Unit Coverage: BMTC 3D, Camera Math & Error Boundaries', () => {
  it('computes all 7 Ride camera targets with clamping and Follow fallback', () => {
    const point = { lat: 12.9755, lon: 77.6066, bearing: 90 }
    const front = computeRideCameraTarget({
      point,
      camera: 'front',
      currentBearing: 0,
      orbitOffset: 0,
      orbitSpinDegrees: 0,
    })
    assert.ok(front.zoom > 18.5 && front.zoom <= 21.3)
    assert.ok(front.pitch > 80 && front.pitch <= 84.5)
    assert.ok(Math.abs(front.bearing - 90) < 1)
    assert.ok(front.center[0] > point.lon, 'Front camera looks ahead along east bearing')

    const chase = computeRideCameraTarget({
      point,
      camera: 'chase',
      currentBearing: 0,
      orbitOffset: 0,
      orbitSpinDegrees: 0,
    })
    assert.equal(chase.zoom, 20.7)
    assert.equal(chase.pitch, 69)

    const orbit = computeRideCameraTarget({
      point,
      camera: 'orbit',
      currentBearing: 0,
      orbitOffset: 30,
      orbitSpinDegrees: 15,
      orbitZoom: 24,
      orbitPitch: 5,
    })
    assert.equal(orbit.zoom, 20.8, 'Orbit zoom clamped to max 20.8')
    assert.equal(orbit.pitch, 22, 'Orbit pitch clamped to min 22')
    assert.equal(orbit.bearing, 135)

    const aerial = computeRideCameraTarget({
      point,
      camera: 'aerial',
      currentBearing: 0,
      orbitOffset: 0,
      orbitSpinDegrees: 0,
    })
    assert.equal(aerial.zoom, 17.55)
    assert.equal(aerial.pitch, 52)

    const mapView = computeRideCameraTarget({
      point,
      camera: 'map',
      currentBearing: 90,
      orbitOffset: 0,
      orbitSpinDegrees: 0,
    })
    assert.equal(mapView.zoom, 14.8)
    assert.equal(mapView.bearing, 0)
    assert.equal(mapView.pitch, 18)

    const follow = computeRideCameraTarget({
      point,
      camera: undefined,
      currentBearing: 90,
      orbitOffset: 0,
      orbitSpinDegrees: 0,
    })
    assert.equal(follow.pitch, 0)
    assert.equal(follow.bearing, 0)
    assert.equal(follow.zoom, 15.4)

    const moved = advanceGeoPosition(12.97, 77.59, 0, 1000)
    assert.ok(geoDistanceMeters({ lat: 12.97, lon: 77.59 }, moved) > 995)
    assert.ok(Math.abs(geoBearingBetween({ lat: 12.97, lon: 77.59 }, moved)) < 1)
  })

  it('disposes Three.js geometries on BMTC ride3d layer removal and handles WebGL init failure', () => {
    const layer = createRideBusLayer(() => ({ lat: 12.9716, lon: 77.5946, bearing: 45 }))
    const fakeMap = { getCanvas: () => ({}) } as never
    // Headless Node lacks WebGL2RenderingContext; onAdd must catch gracefully without throwing
    assert.doesNotThrow(() => layer.onAdd?.(fakeMap, {} as WebGL2RenderingContext))

    let disposedGeos = 0
    const origDispose = THREE.BufferGeometry.prototype.dispose
    THREE.BufferGeometry.prototype.dispose = function () {
      disposedGeos += 1
      return origDispose.call(this)
    }
    try {
      layer.onRemove?.(fakeMap, {} as WebGL2RenderingContext)
      // The bus is one merged body plus its boards, headlight pool, festive bulbs and snow
      assert.ok(disposedGeos >= 5, `Expected BMTC bus geometries disposed, got ${disposedGeos}`)
    } finally {
      THREE.BufferGeometry.prototype.dispose = origDispose
    }
  })

  it('rejects malformed protobuf wire types, stale playback gaps, and corrupt Metro configs', () => {
    // Unsupported wire type (wire = 6) throws clean error
    assert.throws(() => decodeVehiclePositions(new Uint8Array([0x0e])), /Unsupported protobuf/)
    assert.deepEqual(decodeVehiclePositions(new Uint8Array([])), { vehicles: [], timestamp: 0 })

    // Playback gap > 90s returns empty array rather than stale ghost buses
    const snapshots = [
      {
        timestamp: 1_000_000,
        vehicles: [{ id: 'v1', routeId: 'r1', tripId: 't1', lat: 12.97, lon: 77.59, timestamp: 1000 }],
      },
    ]
    assert.equal(vehiclesAtTime(snapshots, 1_200_000).length, 0)

    // Invalid Metro schedule & fare catalog schemas rejected
    assert.throws(() => validateMetroScheduleSnapshot({ schema: 2 }))
    assert.throws(() => validateGtfsFaresSnapshot({ schema: 1 }))
    assert.throws(() =>
      validateMetroFareCatalog({
        ...realCatalog,
        versions: [{ ...realCatalog.versions[0]!, status: 'SUPERSEDED' }],
      }),
    )
    assert.throws(() =>
      validateMetroFareCatalog({
        ...realCatalog,
        rules: [{ ...realCatalog.rules[0]!, baseFare: -5 }],
      }),
    )
  })
})

describe('Phase 6 Integration: Metro Journey -> Fare -> Follow -> 3D Ride -> Mode Isolation', () => {
  beforeEach(() => {
    clearMetroNetworkCache()
    clearMetroFareCache()
  })

  it('integrates multi-interchange planning, dynamic fares, timeline sync, and map layer isolation', () => {
    const dateStr = '20261222' // Tuesday
    const isoDate = '2026-12-22'
    const routeResult = calculateMetroRoutes(
      realNetwork,
      realSchedules,
      'mg_road',
      'kalena_agrahara',
      { dateStr, timeSec: 9 * 3600 },
    )
    assert.equal(routeResult.status, 'ok')
    const journey = routeResult.routes[0]!
    assert.equal(journey.interchangeCount, 3)

    // Verify all 5 fare categories resolve consistently for this multi-line journey
    const token = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: journey.originStationId,
      destinationStationId: journey.destinationStationId,
      productCode: 'TOKEN',
      referenceIsoDate: isoDate,
      travelTimeSec: 9 * 3600,
    })
    const qr = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: journey.originStationId,
      destinationStationId: journey.destinationStationId,
      productCode: 'QR',
      referenceIsoDate: isoDate,
      travelTimeSec: 9 * 3600,
    })
    const smartPeak = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: journey.originStationId,
      destinationStationId: journey.destinationStationId,
      productCode: 'SMART_CARD',
      referenceIsoDate: isoDate,
      travelTimeSec: 9 * 3600,
    })
    const smartOffPeak = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: journey.originStationId,
      destinationStationId: journey.destinationStationId,
      productCode: 'SMART_CARD',
      referenceIsoDate: isoDate,
      travelTimeSec: 13 * 3600,
    })
    const group = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: journey.originStationId,
      destinationStationId: journey.destinationStationId,
      productCode: 'GROUP',
      passengerCount: 30,
      referenceIsoDate: isoDate,
    })
    const dayPass = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: journey.originStationId,
      destinationStationId: journey.destinationStationId,
      productCode: 'DAY_PASS',
      referenceIsoDate: isoDate,
    })

    assert.equal(token.status, 'ok')
    assert.equal(qr.status, 'ok')
    assert.equal(smartPeak.status, 'ok')
    assert.equal(smartOffPeak.status, 'ok')
    assert.ok(smartOffPeak.finalFare < smartPeak.finalFare)
    assert.equal(group.status, 'ok')
    assert.equal(group.passengerCount, 30)
    assert.equal(dayPass.status, 'ok')
    assert.ok((dayPass.dayPassOptions?.length ?? 0) >= 4)

    // Integrate Follow -> 3D Ride -> 2D Follow timeline continuity
    const estimator = createMetroPositionEstimator({
      journey,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      dateStr,
    })
    assert.equal(estimator.isAvailable, true)
    let tl = createMetroTimeline({
      journeyId: journey.id,
      startSec: estimator.journeyStartSec!,
      endSec: estimator.journeyEndSec!,
      nowMs: 10_000,
      speed: 2,
    })
    tl = setMetroTimelineSpeed(tl, 4, 20_000)
    const secAtRideEntry = getMetroTimelineSeconds(tl, 25_000)
    const stateAtRideEntry = estimator.estimateAt(secAtRideEntry)
    assert.notEqual(stateAtRideEntry.trackingSource, 'LIVE')
    tl = pauseMetroTimeline(tl, 25_000)
    assert.equal(getMetroTimelineSeconds(tl, 40_000), secAtRideEntry)
    tl = resumeMetroTimeline(tl, 40_000)
    assert.ok(getMetroTimelineSeconds(tl, 42_000) > secAtRideEntry)

    // Verify GeoJSON journey & network rendering and cleanup on mode switch
    const displayLines = buildMetroDisplayLines(realNetwork, realPlanned)
    const linesById = new Map(displayLines.map((l) => [l.id, l]))
    const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))
    const journeyGeo = buildMetroJourneyGeoJson(
      journey,
      linesById,
      stationsById,
      realShapes,
      stateAtRideEntry,
    )
    assert.equal(journeyGeo.route.features.length, 4)

    const sources = new Map<string, unknown>()
    const layers = new Map<string, unknown>()
    const host: MetroMapHost = {
      getSource: (id) => sources.get(id),
      addSource: (id, src) => sources.set(id, src),
      removeSource: (id) => sources.delete(id),
      getLayer: (id) => layers.get(id),
      addLayer: (l: { id: string }) => layers.set(l.id, l),
      removeLayer: (id) => layers.delete(id),
    }
    ensureMetroLayers(host, false)
    assert.ok(buildMetroLinesGeoJson(displayLines, realShapes, ['OPERATIONAL']).features.length > 0)
    removeMetroLayersAndSources(host)
    assert.equal(sources.size, 0)
    assert.equal(layers.size, 0)

    // Mode switch clears incompatible state & invalidates stale async responses
    const session: ModeSwitchSessionState<{ theme: string }> = {
      mode: 'metro',
      epoch: 1,
      preferences: { theme: 'dark' },
      transient: createEmptyTransientState(),
    }
    const nextSession = switchTransportModeState(session, 'bmtc')
    assert.equal(nextSession.mode, 'bmtc')
    assert.equal(nextSession.epoch, 2)
    assert.equal(isModeResponseCurrent('metro', 1, nextSession.mode, nextSession.epoch), false)
    assert.equal(nextSession.preferences.theme, 'dark')
  })

  it('handles failed Metro shapes and schedules fetch errors cleanly', async () => {
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('Server error', { status: 500 })) as typeof fetch
    try {
      await assert.rejects(() => loadMetroShapes(), /500/)
      await assert.rejects(() => loadMetroSchedules(), /500/)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
