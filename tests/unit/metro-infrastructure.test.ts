import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import * as THREE from 'three'
import { createThreeResourceTracker } from '../../src/core/ride3d-utils.ts'
import { buildTrackFrameSampler, smoothMetroTrackPoints } from '../../src/features/metro/metro-environment3d.ts'
import { sampleTrackElevationAtGeo } from '../../src/features/metro/metro-elevation.ts'
import { buildMetroNetworkTrackGeometries } from '../../src/features/metro/metro-fleet-motion.ts'
import type { MetroInfrastructureSnapshot } from '../../src/features/metro/metro-infrastructure.types.ts'
import {
  buildCorridorInfrastructure,
  createInfrastructureMaterials,
  createSharedPierGeometries,
} from '../../src/features/metro/metro-infrastructure3d.ts'
import { validateMetroInfrastructureSnapshot } from '../../src/features/metro/metro-network.ts'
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
const realInfra = validateMetroInfrastructureSnapshot(
  JSON.parse(readFileSync(resolve('public/data/metro/infrastructure.json'), 'utf8')),
) as MetroInfrastructureSnapshot

const WEEKDAY_DATE = '20261222'
const MORNING_SEC = 9 * 3600

describe('Phase 2 Bengaluru Multi-Level Metro Infrastructure', () => {
  it('validates infrastructure.json and models Ragigudda -> Silk Board 3-tier variable elevations in both directions', () => {
    const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))

    const forwardRes = calculateMetroRoutes(realNetwork, realSchedules, 'rv_road', 'bommanahalli', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    assert.equal(forwardRes.status, 'ok')
    const forwardEst = createMetroPositionEstimator({
      journey: forwardRes.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
      dateStr: WEEKDAY_DATE,
    })

    const track = forwardEst.tracks[0]!
    assert.equal(track.grade, 'elevated')
    assert.ok(track.elevationSampler)
    assert.equal(track.elevationSampler.hasDoubleDecker, true)

    const sampleStation = (sid: string) => {
      const st = stationsById.get(sid)!
      return sampleTrackElevationAtGeo(track.coords, track.cumDistMeters, track.elevationSampler, st.lon, st.lat)!
    }

    const rv = sampleStation('rv_road')
    const ragi = sampleStation('ragigudda')
    const jay = sampleStation('jayadeva_hospital')
    const btm = sampleStation('btm_layout')
    const silk = sampleStation('central_silk_board')
    const bomm = sampleStation('bommanahalli')

    // Normal elevated endpoints (no flyover)
    assert.ok(rv.metroZ >= 9.5 && rv.metroZ <= 11.5)
    assert.ok(rv.roadFlyoverZ === undefined || rv.roadFlyoverZ < 0.2)
    assert.ok(bomm.metroZ >= 9.5 && bomm.metroZ <= 11.5)
    assert.ok(bomm.roadFlyoverZ === undefined || bomm.roadFlyoverZ < 0.2)

    // Double-decker corridor (~8m road flyover, ~16m-19.2m metro viaduct)
    assert.ok(ragi.roadFlyoverZ! >= 7.5 && ragi.roadFlyoverZ! <= 8.5)
    assert.ok(ragi.metroZ >= 15.5 && ragi.metroZ <= 16.8)
    assert.ok(jay.roadFlyoverZ! >= 8.0 && jay.roadFlyoverZ! <= 9.0)
    assert.ok(jay.metroZ >= 18.5 && jay.metroZ <= 20.0)
    assert.ok(btm.roadFlyoverZ! >= 7.5 && btm.roadFlyoverZ! <= 8.5)
    assert.ok(btm.metroZ >= 15.5 && btm.metroZ <= 16.8)
    assert.ok(silk.roadFlyoverZ! >= 8.2 && silk.roadFlyoverZ! <= 9.2)
    assert.ok(silk.metroZ >= 16.8 && silk.metroZ <= 18.2)

    // Smooth grade check along entire corridor (<= 5% max metro grade)
    for (let d = 0; d <= track.totalLengthMeters; d += 25) {
      const s = track.elevationSampler.sampleAt(d)
      assert.ok(Math.abs(s.pitchRad) <= 0.055, `Slope too steep at ${d}m: ${s.pitchRad}`)
      if (s.roadFlyoverZ !== undefined && s.roadFlyoverZ > 2.0) {
        assert.ok(
          s.metroZ - s.roadFlyoverZ >= 6.5,
          `Insufficient clearance between road (${s.roadFlyoverZ}m) and metro (${s.metroZ}m) at ${d}m`,
        )
      }
    }

    // Reverse direction (Bommanahalli -> RV Road) preserves identical elevations & per-car zMeters
    const revRes = calculateMetroRoutes(realNetwork, realSchedules, 'bommanahalli', 'rv_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    assert.equal(revRes.status, 'ok')
    const revEst = createMetroPositionEstimator({
      journey: revRes.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
      dateStr: WEEKDAY_DATE,
    })
    const revTrack = revEst.tracks[0]!
    const revBtm = sampleTrackElevationAtGeo(
      revTrack.coords,
      revTrack.cumDistMeters,
      revTrack.elevationSampler,
      stationsById.get('btm_layout')!.lon,
      stationsById.get('btm_layout')!.lat,
    )!
    assert.ok(Math.abs(revBtm.metroZ - btm.metroZ) < 0.25)
    assert.ok(Math.abs((revBtm.roadFlyoverZ ?? 0) - (btm.roadFlyoverZ ?? 0)) < 0.25)

    // Consist cars carry realistic elevated zMeters
    const cars = forwardEst.getConsistCarsAt(forwardEst.journeyStartSec! + 240)
    assert.equal(cars.length, 6)
    assert.ok(cars[0]!.zMeters! > 14 && cars[0]!.zMeters! < 20)
  })

  it('maintains double-decker elevations on short sub-legs and Pink-over-Yellow separation at Jayadeva', () => {
    const subRes = calculateMetroRoutes(realNetwork, realSchedules, 'ragigudda', 'btm_layout', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    assert.equal(subRes.status, 'ok')
    const subEst = createMetroPositionEstimator({
      journey: subRes.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
      dateStr: WEEKDAY_DATE,
    })
    const subStart = subEst.tracks[0]!.elevationSampler!.sampleAt(0)
    assert.ok(subStart.metroZ >= 15.8)
    assert.ok(subStart.roadFlyoverZ! >= 7.8)

    // Compare Yellow Line and Pink Line elevations at Jayadeva Hospital interchange
    const networkTracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    const yellowTrack = networkTracks.find((t) => t.lineId === 'yellow')!
    const pinkTrack = networkTracks.find((t) => t.lineId === 'pink')!
    const jay = realNetwork.stations.find((s) => s.id === 'jayadeva_hospital')!

    const yElev = sampleTrackElevationAtGeo(
      yellowTrack.coords,
      yellowTrack.cumDistMeters,
      yellowTrack.elevationSampler,
      jay.lon,
      jay.lat,
    )!
    const pElev = sampleTrackElevationAtGeo(
      pinkTrack.coords,
      pinkTrack.cumDistMeters,
      pinkTrack.elevationSampler,
      jay.lon,
      jay.lat,
    )!
    assert.ok(
      pElev.metroZ - yElev.metroZ >= 7.0,
      `Expected Pink (${pElev.metroZ}m) cleanly above Yellow (${yElev.metroZ}m) at Jayadeva`,
    )

    // Compare Yellow Line and Green Line elevations at the south RV Road crossing toward Silk Institute
    const greenTrack = networkTracks.find((t) => t.lineId === 'green')!
    const rv = realNetwork.stations.find((s) => s.id === 'rv_road')!
    const crossingLon = rv.lon + 6.6 / (111_320 * Math.cos((rv.lat * Math.PI) / 180))
    const crossingLat = rv.lat - 392.5 / 111_320
    const yCross = sampleTrackElevationAtGeo(
      yellowTrack.coords,
      yellowTrack.cumDistMeters,
      yellowTrack.elevationSampler,
      crossingLon,
      crossingLat,
    )!
    const gCross = sampleTrackElevationAtGeo(
      greenTrack.coords,
      greenTrack.cumDistMeters,
      greenTrack.elevationSampler,
      crossingLon,
      crossingLat,
    )!
    assert.ok(
      yCross.metroZ - gCross.metroZ >= 7.5,
      `Expected Yellow (${yCross.metroZ}m) cleanly above Green (${gCross.metroZ}m) at RV Road south crossing`,
    )
    const yRv = sampleTrackElevationAtGeo(
      yellowTrack.coords,
      yellowTrack.cumDistMeters,
      yellowTrack.elevationSampler,
      rv.lon,
      rv.lat,
    )!
    assert.ok(yRv.metroZ >= 9.5 && yRv.metroZ <= 11.5, `Expected Yellow RV Road platform level, got ${yRv.metroZ}m`)
  })

  it('generates valid multi-level 3D meshes, double-decker piers, and disposes cleanly', () => {
    const networkTracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    const yellowTrack = networkTracks.find((t) => t.lineId === 'yellow')!
    const tracker = createThreeResourceTracker()
    const { materials } = createInfrastructureMaterials(tracker, 'day')
    const pierGeos = createSharedPierGeometries(tracker)
    const group = new THREE.Group()

    const localPts = smoothMetroTrackPoints(
      yellowTrack.coords.map(([lon, lat]) => ({
        x: (lon - yellowTrack.coords[0]![0]) * 108_000,
        y: (lat - yellowTrack.coords[0]![1]) * 111_320,
      })),
    )
    const sampler = buildTrackFrameSampler(localPts)

    buildCorridorInfrastructure({
      group,
      tracker,
      materials,
      pierGeos,
      sampler,
      elevSampler: yellowTrack.elevationSampler!,
      nearAnyStation: () => false,
      compact: false,
    })

    // Confirm both standard and double-decker InstancedMeshes exist with finite vertices
    const instanced = group.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh)
    const regularMeshes = group.children.filter(
      (c): c is THREE.Mesh => c instanceof THREE.Mesh && !(c instanceof THREE.InstancedMesh),
    )
    assert.ok(instanced.length >= 8, `Expected standard + double-decker pier InstancedMeshes, got ${instanced.length}`)
    assert.ok(regularMeshes.length >= 6, `Expected ground, flyover, and viaduct meshes, got ${regularMeshes.length}`)

    for (const mesh of regularMeshes) {
      const pos = mesh.geometry.getAttribute('position')
      assert.ok(pos && pos.count > 0)
      for (let i = 0; i < Math.min(pos.count, 50); i++) {
        assert.ok(Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i)))
      }
    }

    tracker.disposeAll()

    // Full layer disposal check with contextTracks (Yellow + Pink interchange)
    const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))
    const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))
    const subRes = calculateMetroRoutes(realNetwork, realSchedules, 'ragigudda', 'central_silk_board', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    const est = createMetroPositionEstimator({
      journey: subRes.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
      dateStr: WEEKDAY_DATE,
    })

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
          camera: 'orbit',
          cars: est.getConsistCarsAt(est.journeyStartSec! + 90),
          activeLineId: 'yellow',
          activeLegIndex: 0,
        }),
      })
      layer.onRemove?.({} as never, {} as WebGL2RenderingContext)
      assert.ok(disposedGeos >= 40, `Expected >=40 disposed geometries, got ${disposedGeos}`)
    } finally {
      THREE.BufferGeometry.prototype.dispose = origDispose
    }
  })
})
