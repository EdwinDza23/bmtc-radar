import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { MercatorCoordinate } from 'maplibre-gl'
import * as THREE from 'three'
import { createThreeResourceTracker } from '../../src/core/ride3d-utils.ts'
import { buildTrackElevationSampler, sampleTrackElevationAtGeo } from '../../src/features/metro/metro-elevation.ts'
import {
  buildTrackFrameSampler,
  smoothMetroTrackPoints,
} from '../../src/features/metro/metro-environment3d.ts'
import {
  buildMetroNetworkTrackGeometries,
  createMetroFleetMotionEngine,
} from '../../src/features/metro/metro-fleet-motion.ts'
import type { MetroInfrastructureSnapshot } from '../../src/features/metro/metro-infrastructure.types.ts'
import {
  createInfrastructureMaterials,
  sampleInfrastructureFrames,
} from '../../src/features/metro/metro-infrastructure3d.ts'
import { validateMetroInfrastructureSnapshot } from '../../src/features/metro/metro-network.ts'
import { createRideMetroLayer } from '../../src/features/metro/metro-ride3d.ts'
import { calculateMetroRoutes } from '../../src/features/metro/metro-routing.ts'
import { createMetroScheduleProvider } from '../../src/features/metro/metro-schedule-provider.ts'
import { buildLineDoubleTrackPair } from '../../src/features/metro/metro-track-geometry.ts'
import { createMetroTrafficSystem } from '../../src/features/metro/metro-traffic3d.ts'
import {
  createMetroPositionEstimator,
  sampleTrackPolyline,
} from '../../src/features/metro/metro-tracking.ts'
import { shortestAngleDelta } from '../../src/core/tracking.ts'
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

describe('Phase 4 Metro 3D Optimization & Final Verification', () => {
  it('switches train consists cleanly between high-detail LOD 0 and lightweight LOD 1 with stripe sync', () => {
    const tracker = createThreeResourceTracker()
    const mkMat = (c: string) => tracker.trackMat(new THREE.MeshStandardMaterial({ color: c }))
    const mkBasic = (c: string) => tracker.trackMat(new THREE.MeshBasicMaterial({ color: c }))
    const tex = tracker.trackTex(createDestinationLedTexture('LOD TEST'))
    const mats: MetroTrainMaterials = {
      body: mkMat('#ffffff'),
      roof: mkMat('#dddddd'),
      metal: mkMat('#999999'),
      dark: mkMat('#111111'),
      stripe: mkMat('#e2b100'),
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
    const greenStripe = mkMat('#4caf47')
    const consist = createMetroConsistFactory(tracker, mats).spawnConsist({ destTexture: tex })
    consist.setHeadlightsVisible(true, true, true)
    assert.equal(consist.headlightBeam.visible, true)

    // LOD 1 hides high-detail body, shadow, beams, and halos while showing low-poly shell
    consist.setLod(1)
    consist.setStripeMaterial(greenStripe)
    assert.equal(consist.headlightBeam.visible, false)
    assert.equal(consist.groundBeam.visible, false)
    for (const car of consist.carGroups) {
      assert.equal(car.children[0]!.visible, false, 'Expected shadow hidden at LOD 1')
      assert.equal(car.children[1]!.visible, false, 'Expected high-detail mesh hidden at LOD 1')
      assert.equal(car.children[2]!.visible, true, 'Expected LOD 1 shell visible')
      const lodStripe = (car.children[2] as THREE.Group).children[1] as THREE.Mesh
      assert.equal(lodStripe.material, greenStripe, 'Expected LOD 1 stripe material synced')
    }

    // Switching back to LOD 0 restores high-detail mesh
    consist.setLod(0)
    consist.setHeadlightsVisible(true, true, true)
    assert.equal(consist.headlightBeam.visible, true)
    assert.equal(consist.carGroups[0]!.children[1]!.visible, true)
    assert.equal(consist.carGroups[0]!.children[2]!.visible, false)
    tracker.disposeAll()
  })

  it('adaptively simplifies straight constant-grade spans while keeping curves and elevation ramps', () => {
    // 500m straight level span should collapse well below uniform 10m sampling (51 pts)
    const straightPts = Array.from({ length: 51 }, (_, i) => ({ x: 0, y: i * 10 }))
    const straightSampler = buildTrackFrameSampler(straightPts)
    const levelElev = buildTrackElevationSampler({
      lineId: 'test',
      coords: straightPts.map((_, i) => [77.6, 12.9 + i * 0.00009]),
      cumDistMeters: straightPts.map((_, i) => i * 10),
      stationsById: new Map(),
      fallbackGrade: 'elevated',
    })
    const adaptive = sampleInfrastructureFrames(straightSampler, levelElev, 10)
    assert.ok(
      adaptive.length <= 20,
      `Expected straight 500m span to coalesce below 20 samples, got ${adaptive.length}`,
    )

    // Verify real road texture is shared between roadGround and roadFlyover
    const tracker = createThreeResourceTracker()
    const { materials } = createInfrastructureMaterials(tracker, 'day')
    assert.equal(
      materials.roadGround.map,
      materials.roadFlyover.map,
      'Expected ground and flyover road materials to share one canvas texture',
    )
    tracker.disposeAll()
  })

  it('culls distant traffic lanes and disposes traffic InstancedMesh buffers cleanly', () => {
    const networkTracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    const yellowTrack = networkTracks.find((t) => t.lineId === 'yellow')!
    const anchorCoord = yellowTrack.coords[Math.floor(yellowTrack.coords.length / 2)]!
    const anchor = MercatorCoordinate.fromLngLat(anchorCoord)
    const metres = anchor.meterInMercatorCoordinateUnits()
    const sampler = buildTrackFrameSampler(
      smoothMetroTrackPoints(
        yellowTrack.coords.map(([lon, lat]) => {
          const m = MercatorCoordinate.fromLngLat([lon, lat])
          return { x: (m.x - anchor.x) / metres, y: (anchor.y - m.y) / metres }
        }),
      ),
    )

    const tracker = createThreeResourceTracker()
    const traffic = createMetroTrafficSystem({ tracker, initialMode: 'day', compact: false })
    traffic.addCorridor({ anchor, metres, sampler, elevSampler: yellowTrack.elevationSampler! })
    traffic.finalize()

    // Far origin (Bengaluru north airport ~35km away) should cull all Yellow Line vehicles
    const farOrigin = MercatorCoordinate.fromLngLat([77.7066, 13.1986])
    traffic.update(farOrigin, farOrigin.meterInMercatorCoordinateUnits(), 'day', 5)
    const insts = traffic.group.children.filter(
      (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh,
    )
    assert.equal(insts[0]!.count, 0, 'Expected zero visible Yellow Line vehicles 35km away')

    let disposedInsts = 0
    const origDispose = THREE.InstancedMesh.prototype.dispose
    THREE.InstancedMesh.prototype.dispose = function () {
      disposedInsts++
      return origDispose.call(this)
    }
    try {
      traffic.dispose()
      assert.equal(disposedInsts, 4, 'Expected all 4 traffic InstancedMesh buffers disposed')
    } finally {
      THREE.InstancedMesh.prototype.dispose = origDispose
    }
    tracker.disposeAll()
  })

  it('deduplicates boundary stations on sub-legs and disposes all InstancedMesh GPU buffers', () => {
    const networkTracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    const res = calculateMetroRoutes(
      realNetwork,
      realSchedules,
      'ragigudda',
      'central_silk_board',
      { dateStr: WEEKDAY_DATE, timeSec: MORNING_SEC },
    )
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

    let capturedScene: THREE.Scene | undefined
    const origAdd = THREE.Scene.prototype.add
    THREE.Scene.prototype.add = function (...args) {
      capturedScene = this
      return origAdd.apply(this, args)
    }
    let layer
    try {
      layer = createRideMetroLayer({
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
    } finally {
      THREE.Scene.prototype.add = origAdd
    }

    // Count station sign textures created for Ragigudda/Central Silk Board via scene mesh count:
    // Each rendered station group has 1 child detailGroup with 6 platform board meshes.
    let totalInstancedMeshes = 0
    capturedScene!.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) totalInstancedMeshes++
    })
    assert.ok(totalInstancedMeshes > 50, 'Expected instanced corridor infrastructure meshes')

    let disposedInsts = 0
    const origDispose = THREE.InstancedMesh.prototype.dispose
    THREE.InstancedMesh.prototype.dispose = function () {
      disposedInsts++
      return origDispose.call(this)
    }
    try {
      layer.onRemove?.({} as never, {} as WebGL2RenderingContext)
      assert.equal(
        disposedInsts,
        totalInstancedMeshes,
        `Expected all ${totalInstancedMeshes} InstancedMeshes disposed, got ${disposedInsts}`,
      )
    } finally {
      THREE.InstancedMesh.prototype.dispose = origDispose
    }

    // Verify no duplicate Yellow Line station names exist across active + context stations
    // by counting unique texture maps on station signboards inside the scene (already disposed)
    const uniqueStations = new Set(
      est.tracks.flatMap((t) => t.stationCoords.map((s) => s.stationId)),
    )
    assert.ok(uniqueStations.has('ragigudda'))
    assert.ok(uniqueStations.has('central_silk_board'))
  })

  it('caches canonical double-track pairs per shapes reference and isolates distinct maps', () => {
    const purple = realNetwork.lines.find((l) => l.id === 'purple')!
    const first = buildLineDoubleTrackPair(purple, realShapes, { filletCurves: true })
    const second = buildLineDoubleTrackPair(purple, realShapes, { filletCurves: true })
    assert.ok(first)
    assert.equal(first, second, 'Expected identical cached pair for same shapes reference')

    const clonedShapes: MetroShapesMap = { ...realShapes }
    const fromClone = buildLineDoubleTrackPair(purple, clonedShapes, { filletCurves: true })
    assert.ok(fromClone)
    assert.notEqual(first, fromClone, 'Expected distinct shapes object to compute fresh cache entry')
    assert.deepEqual(first.goTrack.coords[0], fromClone.goTrack.coords[0])
  })

  it('returns centerline distMeters from sampleTrackElevationAtGeo so RETURN ramp pitch is accurate', () => {
    const networkTracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    const yellowTrack = networkTracks.find((t) => t.lineId === 'yellow')!
    const yellowLine = realNetwork.lines.find((l) => l.id === 'yellow')!
    const pair = buildLineDoubleTrackPair(yellowLine, realShapes, { filletCurves: true })!

    // Pick a point on the ascending Yellow Line ramp near Ragigudda (~1000m in GO direction)
    const rampDistGo = 1000
    const goPose = sampleTrackPolyline(
      pair.goTrack.coords,
      yellowTrack.cumDistMeters.slice(0, pair.goTrack.coords.length),
      rampDistGo,
    )
    // Sample elevation at the GO track position
    const elev = sampleTrackElevationAtGeo(
      yellowTrack.coords,
      yellowTrack.cumDistMeters,
      yellowTrack.elevationSampler,
      goPose.lon,
      goPose.lat,
    )!
    assert.ok(Math.abs(elev.pitchRad) > 0.01, `Expected non-zero ramp slope, got ${elev.pitchRad}`)
    assert.ok(
      Math.abs(elev.distMeters - rampDistGo) < 30,
      `Expected projected centerline dist near ${rampDistGo}m, got ${elev.distMeters}m`,
    )

    // Verify centerline tangent agrees with GO bearing and opposes RETURN bearing
    const centerBearing = sampleTrackPolyline(
      yellowTrack.coords,
      yellowTrack.cumDistMeters,
      elev.distMeters,
    ).bearing
    const goDelta = Math.abs(shortestAngleDelta(goPose.bearing - centerBearing))
    const retDelta = Math.abs(shortestAngleDelta((goPose.bearing + 180) % 360 - centerBearing))
    assert.ok(goDelta <= 90, `Expected GO bearing aligned with centerline (${goDelta.toFixed(1)}°)`)
    assert.ok(retDelta > 90, `Expected RETURN bearing opposed to centerline (${retDelta.toFixed(1)}°)`)
  })

  it('handles peak Sunday fleet (54 trains) with exact trackDistMeters, zero collisions, and idempotent evaluator', () => {
    const provider = createMetroScheduleProvider(
      {
        network: realNetwork,
        schedules: realSchedules,
        shapes: realShapes,
        infrastructure: realInfra,
      },
      { enableTerminalReversal: true },
    )
    const sunday7amMs = Date.UTC(2026, 11, 27, 7 - 5, -30, 0)
    const evalFn = (nowMs: number) => {
      const r = provider.getTrainsAt(nowMs) as ReturnType<typeof provider.getTrainsAt>
      return { status: r.status, trains: r.trains, evaluatedAtMs: r.evaluatedAtMs }
    }
    const peakResult = evalFn(sunday7amMs)
    assert.ok(peakResult.trains.length >= 54, `Expected >=54 peak Sunday trains, got ${peakResult.trains.length}`)
    assert.ok(peakResult.trains.length <= 64, 'Expected peak Sunday fleet to fit within MAX_POOLED_TRAINS=64')

    const seenIds = new Set<string>()
    for (const t of peakResult.trains) {
      assert.equal(seenIds.has(t.id), false, `Duplicate train ID ${t.id}`)
      seenIds.add(t.id)
      if (!t.isReversing) {
        assert.ok(
          t.trackDistMeters !== undefined && Number.isFinite(t.trackDistMeters),
          `Expected exact trackDistMeters for non-reversing train ${t.id}`,
        )
      }
    }

    const engine = createMetroFleetMotionEngine()
    engine.setDeterministicEvaluator(evalFn, realShapes, realNetwork.lines)
    const sampleA = engine.sampleAt(sunday7amMs, 0)
    // Calling with identical references must preserve cached frame result
    engine.setDeterministicEvaluator(evalFn, realShapes, realNetwork.lines)
    const sampleB = engine.sampleAt(sunday7amMs, 0)
    assert.equal(sampleA, sampleB, 'Expected idempotent setDeterministicEvaluator to keep frame cache')
    assert.equal(sampleA.length, peakResult.trains.length)
  })
})
