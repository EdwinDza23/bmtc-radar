import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import * as THREE from 'three'
import {
  advanceGeoPosition,
  computeRideCameraTarget,
  geoBearingBetween,
  geoDistanceMeters,
  smoothRideCameraPose,
} from '../../src/core/tracking.ts'
import {
  createEmptyTransientState,
  switchTransportModeState,
} from '../../src/core/transport-mode.ts'
import {
  buildMetroJourneyGeoJson,
  buildMetroTrainGeoJson,
} from '../../src/features/metro/metro-map-layers.ts'
import { createRideMetroLayer } from '../../src/features/metro/metro-ride3d.ts'
import { calculateMetroRoutes } from '../../src/features/metro/metro-routing.ts'
import {
  createMetroPositionEstimator,
  createMetroTimeline,
  getMetroTimelineSeconds,
  pauseMetroTimeline,
  resumeMetroTimeline,
  seekMetroTimeline,
  setMetroTimelineSpeed,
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

const WEEKDAY_DATE = '20261222'
const MORNING_SEC = 9 * 3600

describe('MetroPositionEstimator (Phase 4)', () => {
  it('computes schedule-based positions along GTFS shape, smooth speeds, and station progression', () => {
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'indiranagar', 'mg_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    assert.equal(res.status, 'ok')
    const journey = res.routes[0]!
    const estimator = createMetroPositionEstimator({
      journey,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      dateStr: WEEKDAY_DATE,
    })

    assert.equal(estimator.isAvailable, true)
    assert.equal(estimator.trackingSource, 'SCHEDULED')
    assert.equal(estimator.geometrySource, 'shape')
    assert.ok(estimator.journeyStartSec !== undefined && estimator.journeyEndSec !== undefined)

    const start = estimator.journeyStartSec!
    const end = estimator.journeyEndSec!

    // Before departure -> UPCOMING
    const upcoming = estimator.estimateAt(start - 30)
    assert.equal(upcoming.status, 'UPCOMING')
    assert.equal(upcoming.trackingSource, 'SCHEDULED')
    assert.equal(upcoming.currentStationId, 'indiranagar')
    assert.equal(upcoming.nextStationId, 'halasuru')
    assert.equal(upcoming.estimatedSpeedKmh, 0)
    assert.equal(upcoming.progressPercentage, 0)

    // Mid-journey -> IN_PROGRESS with realistic smooth speed and monotonic progress
    const midTime = start + Math.round((end - start) * 0.5)
    const mid = estimator.estimateAt(midTime)
    assert.equal(mid.status, 'IN_PROGRESS')
    assert.ok(mid.position !== undefined)
    assert.ok(mid.estimatedSpeedKmh !== undefined && mid.estimatedSpeedKmh > 5 && mid.estimatedSpeedKmh <= 90)
    assert.ok(mid.progressPercentage > 10 && mid.progressPercentage < 90)
    assert.ok(mid.completedStationIds.length >= 1)
    assert.ok(mid.remainingStationIds.length >= 1)

    // Smoothness check: adjacent 1-second samples should not jump unrealistically
    const nextSec = estimator.estimateAt(midTime + 1)
    assert.ok(nextSec.position !== undefined)
    const stepMeters = geoDistanceMeters(mid.position!, nextSec.position!)
    assert.ok(stepMeters < 35, `Expected smooth 1s step (<35m), got ${stepMeters.toFixed(1)}m`)

    // At completion -> COMPLETED
    const done = estimator.estimateAt(end + 15)
    assert.equal(done.status, 'COMPLETED')
    assert.equal(done.progressPercentage, 100)
    assert.equal(done.estimatedSpeedKmh, 0)
    assert.equal(done.currentStationId, 'mg_road')
    assert.equal(done.remainingStationIds.length, 0)
    assert.deepEqual(done.completedStationIds, journey.orderedStationIds)
  })

  it('handles frequency-based Pink Line estimation and verified elevated infrastructure metadata', () => {
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'kalena_agrahara', 'tavarekere', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    assert.equal(res.status, 'ok')
    const journey = res.routes[0]!
    const estimator = createMetroPositionEstimator({
      journey,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      dateStr: WEEKDAY_DATE,
    })

    assert.equal(estimator.trackingSource, 'ESTIMATED')
    assert.equal(estimator.tracks[0]?.grade, 'elevated')

    const moving = estimator.estimateAt(estimator.journeyStartSec! + 90)
    assert.equal(moving.trackingSource, 'ESTIMATED')
    assert.equal(moving.status, 'IN_PROGRESS')
    assert.ok(moving.position !== undefined)

    const atHulimavu = estimator.estimateAt(estimator.journeyStartSec! + 120)
    assert.equal(atHulimavu.status, 'AT_STATION')
    assert.equal(atHulimavu.currentStationId, 'hulimavu')
    assert.equal(atHulimavu.estimatedSpeedKmh, 0)
  })

  it('tracks interchange transfers cleanly across multi-line journeys', () => {
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'mg_road', 'yeshwanthpur', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    assert.equal(res.status, 'ok')
    const journey = res.routes[0]!
    assert.equal(journey.interchanges.length, 1)

    const estimator = createMetroPositionEstimator({
      journey,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      dateStr: WEEKDAY_DATE,
    })
    // Purple and Green have no verified elevation metadata -> neutral, never fabricated
    assert.equal(estimator.tracks[0]?.grade, 'neutral')
    assert.equal(estimator.tracks[1]?.grade, 'neutral')

    const leg0End = journey.legs[0]!.arrivalSec!
    const leg1Start = journey.legs[1]!.departureSec!
    assert.ok(leg1Start > leg0End)

    const transferMid = Math.floor((leg0End + leg1Start) / 2)
    const transferState = estimator.estimateAt(transferMid)
    assert.equal(transferState.status, 'AT_STATION')
    assert.equal(transferState.isTransferring, true)
    assert.equal(transferState.activeInterchange?.stationId, 'majestic')
    assert.equal(transferState.currentStationId, 'majestic')
    assert.equal(transferState.estimatedSpeedKmh, 0)
    assert.equal(transferState.activeLineId, 'green')

    // After boarding leg 1, train continues along Green Line
    const leg1Mid = estimator.estimateAt(leg1Start + 90)
    assert.equal(leg1Mid.isTransferring, false)
    assert.equal(leg1Mid.activeLineId, 'green')
    assert.equal(leg1Mid.status, 'IN_PROGRESS')
  })

  it('handles missing schedules, missing shapes, and GTFS service calendar exceptions safely', () => {
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'indiranagar', 'mg_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    const journey = res.routes[0]!

    // Missing schedules -> UNAVAILABLE with no stale position
    const noSchedule = createMetroPositionEstimator({
      journey,
      network: realNetwork,
      schedules: undefined,
      shapes: realShapes,
      dateStr: WEEKDAY_DATE,
    })
    assert.equal(noSchedule.isAvailable, false)
    assert.equal(noSchedule.trackingSource, 'UNAVAILABLE')
    const unavailableState = noSchedule.estimateAt(MORNING_SEC + 60)
    assert.equal(unavailableState.trackingSource, 'UNAVAILABLE')
    assert.equal(unavailableState.position, undefined)
    assert.equal(unavailableState.estimatedSpeedKmh, undefined)

    // Missing shapes with valid stations & schedules -> ESTIMATED station-coordinate fallback
    const noShapes = createMetroPositionEstimator({
      journey,
      network: realNetwork,
      schedules: realSchedules,
      shapes: {},
      dateStr: WEEKDAY_DATE,
    })
    assert.equal(noShapes.isAvailable, true)
    assert.equal(noShapes.geometrySource, 'stations')
    assert.equal(noShapes.trackingSource, 'ESTIMATED')

    // Calendar exception type 2 cancels MF service -> UNAVAILABLE
    const cancelledNet: MetroNetworkSnapshot = {
      ...realNetwork,
      calendarDates: [{ serviceId: 'MF', date: WEEKDAY_DATE, exceptionType: 2 }],
    }
    const cancelledEst = createMetroPositionEstimator({
      journey,
      network: cancelledNet,
      schedules: realSchedules,
      shapes: realShapes,
      dateStr: WEEKDAY_DATE,
    })
    assert.equal(cancelledEst.isAvailable, false)
    assert.equal(cancelledEst.trackingSource, 'UNAVAILABLE')
  })
})

describe('Metro Follow timeline, map layers, and mode switching', () => {
  it('synchronizes pause, resume, seek, and 1x/2x/4x speed without altering scheduled timetable times', () => {
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'indiranagar', 'mg_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    const journey = res.routes[0]!
    const origDep = journey.departureSec
    const origArr = journey.arrivalSec

    let tl = createMetroTimeline({
      journeyId: journey.id,
      startSec: origDep!,
      endSec: origArr!,
      nowMs: 1_000,
      speed: 1,
    })
    assert.equal(getMetroTimelineSeconds(tl, 11_000), origDep! + 10)

    // Change speed to 4x at t=11s
    tl = setMetroTimelineSpeed(tl, 4, 11_000)
    assert.equal(getMetroTimelineSeconds(tl, 21_000), origDep! + 10 + 40)

    // Pause at t=21s and advance wall clock -> timeline stays frozen
    tl = pauseMetroTimeline(tl, 21_000)
    assert.equal(getMetroTimelineSeconds(tl, 60_000), origDep! + 50)

    // Resume at t=60s -> continues smoothly from frozen point
    tl = resumeMetroTimeline(tl, 60_000)
    assert.equal(getMetroTimelineSeconds(tl, 65_000), origDep! + 50 + 20)

    // Seek clamps to [startSec, endSec]
    tl = seekMetroTimeline(tl, origArr! + 500, 70_000)
    assert.equal(getMetroTimelineSeconds(tl, 70_000), origArr!)

    // Underlying timetable times remain untouched
    assert.equal(journey.departureSec, origDep)
    assert.equal(journey.arrivalSec, origArr)
  })

  it('renders 2D train marker during Follow, hides it in 3D Ride or UNAVAILABLE, and resets on mode switch', () => {
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'indiranagar', 'mg_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    const journey = res.routes[0]!
    const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))
    const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))

    const estimator = createMetroPositionEstimator({
      journey,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      dateStr: WEEKDAY_DATE,
    })
    const midState = estimator.estimateAt(estimator.journeyStartSec! + 90)
    const followMarker = buildMetroTrainGeoJson(midState, linesById, false)
    assert.equal(followMarker.features.length, 1)
    assert.equal(followMarker.features[0]?.properties?.lineId, 'purple')

    // Hide 2D circle marker while 3D train renders
    const hiddenForRide = buildMetroTrainGeoJson(midState, linesById, true)
    assert.equal(hiddenForRide.features.length, 0)

    // Stop rendering marker when UNAVAILABLE
    const unavailableState = { ...midState, trackingSource: 'UNAVAILABLE' as const, position: undefined }
    assert.equal(buildMetroTrainGeoJson(unavailableState, linesById, false).features.length, 0)

    // Journey stop GeoJSON marks completed/current/next stations
    const journeyGeo = buildMetroJourneyGeoJson(journey, linesById, stationsById, realShapes, midState)
    assert.ok(journeyGeo.stops.features.some((f) => f.properties?.progressState === 'current' || f.properties?.progressState === 'next'))

    // Mode switch clears Metro tracking state while keeping general preferences
    const activeState = {
      mode: 'metro' as const,
      epoch: 1,
      preferences: { theme: 'dark' },
      transient: {
        ...createEmptyTransientState(),
        metro: {
          ...createEmptyTransientState().metro,
          followActive: true,
          rideActive: true,
          rideCamera: 'orbit' as const,
          playbackSpeed: 4 as const,
        },
      },
    }
    const switched = switchTransportModeState(activeState, 'bmtc')
    assert.equal(switched.mode, 'bmtc')
    assert.equal(switched.transient.metro.followActive, false)
    assert.equal(switched.transient.metro.rideActive, false)
    assert.equal(switched.transient.metro.rideCamera, 'chase')
    assert.deepEqual(switched.preferences, { theme: 'dark' })
  })
})

describe('Metro 3D Ride camera math, consist orientation, and Three.js disposal', () => {
  it('computes all 7 distinct camera targets, smooth damping, and multi-car consist poses', () => {
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'indiranagar', 'mg_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    const journey = res.routes[0]!
    const estimator = createMetroPositionEstimator({
      journey,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      dateStr: WEEKDAY_DATE,
    })
    const midTime = estimator.journeyStartSec! + 120
    const state = estimator.estimateAt(midTime)
    assert.ok(state.position)

    const point = state.position!
    const chase = computeRideCameraTarget({
      point,
      camera: 'chase',
      currentBearing: 0,
      orbitOffset: 45,
      orbitSpinDegrees: 30,
      baseElevationMeters: 4.68,
    })
    const front = computeRideCameraTarget({
      point,
      camera: 'front',
      currentBearing: 0,
      orbitOffset: 45,
      orbitSpinDegrees: 30,
      baseElevationMeters: 4.68,
    })
    const winRight = computeRideCameraTarget({
      point,
      camera: 'window',
      windowSide: 'right',
      currentBearing: 0,
      orbitOffset: 45,
      orbitSpinDegrees: 30,
      baseElevationMeters: 4.68,
    })
    const winLeft = computeRideCameraTarget({
      point,
      camera: 'window',
      windowSide: 'left',
      currentBearing: 0,
      orbitOffset: 45,
      orbitSpinDegrees: 30,
      baseElevationMeters: 4.68,
    })
    const side = computeRideCameraTarget({
      point,
      camera: 'side',
      currentBearing: 0,
      orbitOffset: 45,
      orbitSpinDegrees: 30,
      baseElevationMeters: 4.68,
    })
    const orbit = computeRideCameraTarget({
      point,
      camera: 'orbit',
      currentBearing: 0,
      orbitOffset: 45,
      orbitSpinDegrees: 30,
      orbitZoom: 19.6,
      orbitPitch: 52,
      baseElevationMeters: 4.68,
    })
    const aerial = computeRideCameraTarget({
      point,
      camera: 'aerial',
      currentBearing: 0,
      orbitOffset: 45,
      orbitSpinDegrees: 30,
      baseElevationMeters: 4.68,
    })
    const mapView = computeRideCameraTarget({
      point,
      camera: 'map',
      currentBearing: 0,
      orbitOffset: 45,
      orbitSpinDegrees: 30,
      baseElevationMeters: 4.68,
    })

    // Each of the 7 views provides a distinct perspective, zoom, pitch, and FOV
    assert.equal(chase.zoom, 19.45)
    assert.equal(chase.pitch, 69)
    assert.ok(front.pitch > 80 && front.zoom > 18.5 && front.fov === 55)
    assert.ok(winRight.pitch > 78 && winRight.fov === 54)
    assert.notEqual(Math.round(winRight.bearing), Math.round(winLeft.bearing))
    assert.equal(side.zoom, 19.35)
    assert.equal(side.pitch, 72)
    assert.equal(orbit.zoom, 19.6)
    assert.equal(orbit.pitch, 52)
    assert.equal(aerial.zoom, 17.55)
    assert.equal(aerial.pitch, 52)
    assert.equal(mapView.zoom, 14.8)
    assert.equal(mapView.bearing, 0)
    assert.equal(mapView.pitch, 18)

    // Smooth damping converges without wrapping 359 -> 1 the long way around
    const damped = smoothRideCameraPose(
      { ...chase, bearing: 358 },
      { ...chase, bearing: 4 },
      0.016,
      { transitionProgress: 1 },
    )
    assert.ok(damped.bearing > 358 || damped.bearing < 4, `Expected shortest-arc wrap, got ${damped.bearing}`)

    // 3-car articulated consist stays ordered along the track
    const cars = estimator.getConsistCarsAt(midTime, 3, 16.5)
    assert.equal(cars.length, 3)
    const carGap = geoDistanceMeters(cars[0]!, cars[1]!)
    assert.ok(carGap > 10 && carGap < 22, `Expected ~16.5m car spacing, got ${carGap.toFixed(1)}m`)

    // Departure consist extrapolation: trailing cars must NOT stack at distance 0
    const depCars = estimator.getConsistCarsAt(estimator.journeyStartSec!, 3, 16.5)
    assert.equal(depCars.length, 3)
    const depGap01 = geoDistanceMeters(depCars[0]!, depCars[1]!)
    const depGap12 = geoDistanceMeters(depCars[1]!, depCars[2]!)
    assert.ok(
      depGap01 > 15 && depGap01 < 18,
      `Expected ~16.5m departure spacing car0-car1, got ${depGap01.toFixed(2)}m`,
    )
    assert.ok(
      depGap12 > 15 && depGap12 < 18,
      `Expected ~16.5m departure spacing car1-car2, got ${depGap12.toFixed(2)}m`,
    )
    assert.ok(
      Math.abs(depCars[0]!.bearing - depCars[1]!.bearing) < 2,
      'Expected trailing cars aligned with entry tangent at departure',
    )

    // Metro 3-camera foundation: Chase (default), Front (clear of nose), Orbit (centered on middle)
    const metroChase = computeRideCameraTarget({
      point,
      camera: 'chase',
      mode: 'metro',
      currentBearing: 0,
      orbitOffset: 45,
      orbitSpinDegrees: 30,
      consistMidOffsetMeters: -16.5,
      cabForwardMeters: 9.0,
      baseElevationMeters: 4.68,
    })
    const metroFront = computeRideCameraTarget({
      point,
      camera: 'front',
      mode: 'metro',
      currentBearing: 0,
      orbitOffset: 45,
      orbitSpinDegrees: 30,
      consistMidOffsetMeters: -16.5,
      cabForwardMeters: 9.0,
      baseElevationMeters: 4.68,
    })
    const metroOrbit = computeRideCameraTarget({
      point,
      camera: 'orbit',
      mode: 'metro',
      currentBearing: 0,
      orbitOffset: 45,
      orbitSpinDegrees: 30,
      orbitZoom: 19.4,
      orbitPitch: 56,
      consistMidOffsetMeters: -16.5,
      cabForwardMeters: 9.0,
      baseElevationMeters: 4.68,
    })
    assert.equal(metroChase.zoom, 19.35)
    assert.equal(metroChase.pitch, 65)
    assert.ok(metroFront.fov === 54 && metroFront.pitch > 80)
    assert.equal(metroOrbit.zoom, 19.4)
    assert.equal(metroOrbit.pitch, 56)
  })

  it('maintains 3-car separation across interchange leg transitions', () => {
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'mg_road', 'yeshwanthpur', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    assert.equal(res.status, 'ok')
    const journey = res.routes[0]!
    const estimator = createMetroPositionEstimator({
      journey,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      dateStr: WEEKDAY_DATE,
    })
    const leg1Start = journey.legs[1]!.departureSec!
    const carsAtInterchange = estimator.getConsistCarsAt(leg1Start, 3, 16.5)
    assert.equal(carsAtInterchange.length, 3)
    assert.equal(carsAtInterchange[0]!.lineId, 'green')
    const gap01 = geoDistanceMeters(carsAtInterchange[0]!, carsAtInterchange[1]!)
    const gap12 = geoDistanceMeters(carsAtInterchange[1]!, carsAtInterchange[2]!)
    assert.ok(gap01 > 15 && gap01 < 18, `Expected ~16.5m spacing at interchange, got ${gap01.toFixed(2)}m`)
    assert.ok(gap12 > 15 && gap12 < 18, `Expected ~16.5m spacing at interchange, got ${gap12.toFixed(2)}m`)
  })

  it('disposes Three.js geometries, materials, and textures on remove and notifies on WebGL init failure', () => {
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'indiranagar', 'mg_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    const journey = res.routes[0]!
    const estimator = createMetroPositionEstimator({
      journey,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      dateStr: WEEKDAY_DATE,
    })
    const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))

    let errorReported = false
    const layer = createRideMetroLayer({
      tracks: estimator.tracks,
      linesById,
      isDark: false,
      getRideState: () => ({
        camera: 'chase',
        cars: estimator.getConsistCarsAt(estimator.journeyStartSec! + 60),
        activeLineId: 'purple',
        activeLegIndex: 0,
      }),
      onInitError: () => {
        errorReported = true
      },
    })

    // Simulate WebGL context initialization failure in headless Node
    const fakeMap = { getCanvas: () => ({}) } as never
    layer.onAdd?.(fakeMap, {} as WebGL2RenderingContext)
    assert.equal(errorReported, true)

    // Spy on dispose to confirm full cleanup of geometries, materials, and textures on onRemove
    let disposedGeometries = 0
    let disposedMaterials = 0
    let disposedTextures = 0
    const origGeoDispose = THREE.BufferGeometry.prototype.dispose
    const origMatDispose = THREE.Material.prototype.dispose
    const origTexDispose = THREE.Texture.prototype.dispose
    THREE.BufferGeometry.prototype.dispose = function () {
      disposedGeometries += 1
      return origGeoDispose.call(this)
    }
    THREE.Material.prototype.dispose = function () {
      disposedMaterials += 1
      return origMatDispose.call(this)
    }
    THREE.Texture.prototype.dispose = function () {
      disposedTextures += 1
      return origTexDispose.call(this)
    }
    try {
      layer.onRemove?.(fakeMap, {} as WebGL2RenderingContext)
      assert.ok(disposedGeometries >= 10, `Expected geometry disposal, got ${disposedGeometries}`)
      assert.ok(disposedMaterials >= 10, `Expected material disposal, got ${disposedMaterials}`)
      assert.ok(disposedTextures >= 4, `Expected texture disposal, got ${disposedTextures}`)
    } finally {
      THREE.BufferGeometry.prototype.dispose = origGeoDispose
      THREE.Material.prototype.dispose = origMatDispose
      THREE.Texture.prototype.dispose = origTexDispose
    }
  })
})
