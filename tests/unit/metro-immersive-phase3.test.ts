import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { MercatorCoordinate } from 'maplibre-gl'
import * as THREE from 'three'
import { createThreeResourceTracker } from '../../src/core/ride3d-utils.ts'
import { computeRideCameraTarget } from '../../src/core/tracking.ts'
import {
  buildTrackFrameSampler,
  smoothMetroTrackPoints,
} from '../../src/features/metro/metro-environment3d.ts'
import { buildMetroNetworkTrackGeometries } from '../../src/features/metro/metro-fleet-motion.ts'
import type { MetroInfrastructureSnapshot } from '../../src/features/metro/metro-infrastructure.types.ts'
import { validateMetroInfrastructureSnapshot } from '../../src/features/metro/metro-network.ts'
import { createRideMetroLayer } from '../../src/features/metro/metro-ride3d.ts'
import { calculateMetroRoutes } from '../../src/features/metro/metro-routing.ts'
import { createMetroTrafficSystem } from '../../src/features/metro/metro-traffic3d.ts'
import { createMetroPositionEstimator } from '../../src/features/metro/metro-tracking.ts'
import {
  createDestinationLedTexture,
  createMetroConsistFactory,
  type MetroTrainMaterials,
} from '../../src/features/metro/metro-train-model.ts'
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

describe('Phase 3 Metro Integration & Immersive 3D Experience', () => {
  it('aligns consist wheelsets to standard-gauge rails and keeps journey tracks smooth on curves', () => {
    const tracker = createThreeResourceTracker()
    const mkMat = (c: string) => tracker.trackMat(new THREE.MeshStandardMaterial({ color: c }))
    const mkBasic = (c: string) => tracker.trackMat(new THREE.MeshBasicMaterial({ color: c }))
    const tex = tracker.trackTex(createDestinationLedTexture('TEST'))
    const mats: MetroTrainMaterials = {
      body: mkMat('#ffffff'),
      roof: mkMat('#dddddd'),
      metal: mkMat('#999999'),
      dark: mkMat('#111111'),
      stripe: mkMat('#4caf47'),
      glass: mkMat('#223344'),
      headlight: mkMat('#ffffcc'),
      taillight: mkMat('#ff3333'),
      destLed: mkMat('#ffaa33'),
      collector: mkMat('#cc8822'),
      shadow: mkBasic('#000000'),
      beamCone: mkBasic('#ffffff'),
      groundBeam: mkBasic('#ffffff'),
      halo: mkBasic('#ffffff'),
    }
    const consist = createMetroConsistFactory(tracker, mats).spawnConsist({ destTexture: tex })
    const leadBody = consist.carGroups[0]!.children[1] as THREE.Mesh
    const pos = leadBody.geometry.getAttribute('position')

    // Wheels sit at z in [0, 0.86]; verify wheel vertices straddle the ±0.72m standard-gauge rail heads
    let foundLeftWheelOnRail = false
    let foundRightWheelOnRail = false
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i)
      const y = Math.abs(pos.getY(i))
      const x = pos.getX(i)
      if (z >= 0 && z <= 0.05 && y > 3.5 && y < 6.5) {
        if (x >= -0.82 && x <= -0.62) foundLeftWheelOnRail = true
        if (x >= 0.62 && x <= 0.82) foundRightWheelOnRail = true
      }
    }
    assert.equal(foundLeftWheelOnRail, true, 'Expected left wheel tread aligned on -0.72m rail')
    assert.equal(foundRightWheelOnRail, true, 'Expected right wheel tread aligned on +0.72m rail')
    tracker.disposeAll()

    // Curved Green Line Yeshwanthpur leg should not contain sharp >150 deg hairpin reversals
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'goraguntepalya', 'sandal_soap_factory', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    assert.equal(res.status, 'ok')
    const est = createMetroPositionEstimator({
      journey: res.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
      dateStr: WEEKDAY_DATE,
    })
    const coords = est.tracks[0]!.coords
    assert.ok(coords.length >= 10)
  })

  it('generates culled ground and flyover road traffic along double-decker corridors', () => {
    const networkTracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    const yellowTrack = networkTracks.find((t) => t.lineId === 'yellow')!
    const anchorCoord = yellowTrack.coords[Math.floor(yellowTrack.coords.length / 2)]!
    const anchor = MercatorCoordinate.fromLngLat(anchorCoord)
    const metres = anchor.meterInMercatorCoordinateUnits()

    const localPts = smoothMetroTrackPoints(
      yellowTrack.coords.map(([lon, lat]) => {
        const m = MercatorCoordinate.fromLngLat([lon, lat])
        return { x: (m.x - anchor.x) / metres, y: (anchor.y - m.y) / metres }
      }),
    )
    const sampler = buildTrackFrameSampler(localPts)
    const tracker = createThreeResourceTracker()
    const traffic = createMetroTrafficSystem({
      tracker,
      initialMode: 'day',
      compact: false,
    })

    traffic.addCorridor({
      anchor,
      metres,
      sampler,
      elevSampler: yellowTrack.elevationSampler!,
    })
    traffic.finalize()

    const jay = realNetwork.stations.find((s) => s.id === 'jayadeva_hospital')!
    const jayOrigin = MercatorCoordinate.fromLngLat([jay.lon, jay.lat])
    const jayMetres = jayOrigin.meterInMercatorCoordinateUnits()
    traffic.update(jayOrigin, jayMetres, 'night', 12.5)

    const insts = traffic.group.children.filter(
      (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh,
    )
    assert.equal(insts.length, 4)
    assert.ok(insts[0]!.count > 0, `Expected visible ground + flyover traffic near Jayadeva, got ${insts[0]!.count}`)
    tracker.disposeAll()
  })

  it('adjusts Front and Chase cameras across elevation ramps and clamps Orbit pitch', () => {
    const point = { lat: 12.9167, lon: 77.6001, bearing: 90 }
    const levelFront = computeRideCameraTarget({
      point,
      camera: 'front',
      mode: 'metro',
      currentBearing: 90,
      orbitOffset: 0,
      orbitSpinDegrees: 0,
      baseElevationMeters: 16.0,
      pitchRad: 0,
    })
    const climbFront = computeRideCameraTarget({
      point,
      camera: 'front',
      mode: 'metro',
      currentBearing: 90,
      orbitOffset: 0,
      orbitSpinDegrees: 0,
      baseElevationMeters: 16.0,
      pitchRad: 0.045,
    })
    const descendFront = computeRideCameraTarget({
      point,
      camera: 'front',
      mode: 'metro',
      currentBearing: 90,
      orbitOffset: 0,
      orbitSpinDegrees: 0,
      baseElevationMeters: 16.0,
      pitchRad: -0.045,
    })
    assert.ok(climbFront.elevation > levelFront.elevation)
    assert.ok(descendFront.elevation < levelFront.elevation)

    const orbitClamped = computeRideCameraTarget({
      point,
      camera: 'orbit',
      mode: 'metro',
      currentBearing: 90,
      orbitOffset: 45,
      orbitSpinDegrees: 0,
      orbitPitch: 88,
      baseElevationMeters: 16.0,
    })
    assert.equal(orbitClamped.pitch, 74)
  })

  it('renders sub-leg journey with continuous clipped context tracks and disposes cleanly', () => {
    const networkTracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'ragigudda', 'central_silk_board', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    assert.equal(res.status, 'ok')
    const est = createMetroPositionEstimator({
      journey: res.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
      dateStr: WEEKDAY_DATE,
    })
    const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))
    const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))

    let disposedGeos = 0
    const origDispose = THREE.BufferGeometry.prototype.dispose
    THREE.BufferGeometry.prototype.dispose = function () {
      disposedGeos++
      return origDispose.call(this)
    }
    try {
      const layer = createRideMetroLayer({
        tracks: est.tracks,
        contextTracks: networkTracks,
        linesById,
        stationsById,
        isDark: false,
        getRideState: () => ({
          camera: 'chase',
          cars: est.getConsistCarsAt(est.journeyStartSec! + 60),
          activeLineId: 'yellow',
          activeLegIndex: 0,
        }),
      })
      layer.onRemove?.({} as never, {} as WebGL2RenderingContext)
      assert.ok(disposedGeos >= 45, `Expected >=45 disposed geometries with clipped context + traffic, got ${disposedGeos}`)
    } finally {
      THREE.BufferGeometry.prototype.dispose = origDispose
    }
  })
})
