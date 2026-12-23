import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import * as THREE from 'three'
import { geoDistanceMeters } from '../../src/core/tracking.ts'
import { createThreeResourceTracker } from '../../src/core/ride3d-utils.ts'
import {
  buildMetroNetworkTrackGeometries,
  createMetroFleetMotionEngine,
} from '../../src/features/metro/metro-fleet-motion.ts'
import { createMetroLiveFleet } from '../../src/features/metro/metro-live.ts'
import { createRideMetroLayer } from '../../src/features/metro/metro-ride3d.ts'
import { createMetroScheduleProvider } from '../../src/features/metro/metro-schedule-provider.ts'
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

function istMs(year: number, month: number, day: number, hour: number, minute = 0, sec = 0): number {
  return Date.UTC(year, month - 1, day, hour - 5, minute - 30, sec)
}

describe('Phase 4 Metro Fleet Motion, Model Reuse & 3D Integration', () => {
  const provider = createMetroScheduleProvider({
    network: realNetwork,
    schedules: realSchedules,
    shapes: realShapes,
  })

  it('tracks multiple live-scheduled trains smoothly along shapes with 3-car consist geometry', async () => {
    const fleet = createMetroLiveFleet({ provider })
    const t0 = istMs(2026, 12, 22, 9, 0, 0)
    const snap0 = await fleet.update(t0)
    assert.equal(snap0.status, 'ok')
    assert.ok(snap0.trains.length >= 20)

    const engine = createMetroFleetMotionEngine({ staleAfterMs: 120_000 })
    engine.updateSnapshot({
      trains: snap0.trains,
      shapes: realShapes,
      evaluatedAtMs: snap0.evaluatedAtMs,
      status: snap0.status,
      nowMs: t0,
    })

    const initialSample = engine.sampleAt(t0, 0)
    assert.equal(initialSample.length, snap0.trains.length)

    // Verify all 4 lines are represented and every train has 3 properly spaced cars
    const lines = new Set(initialSample.map((t) => t.record.lineId))
    assert.deepEqual([...lines].sort(), ['green', 'pink', 'purple', 'yellow'])
    for (const train of initialSample) {
      assert.equal(train.cars.length, 3)
      const d01 = geoDistanceMeters(train.cars[0]!, train.cars[1]!)
      const d12 = geoDistanceMeters(train.cars[1]!, train.cars[2]!)
      assert.ok(d01 >= 12 && d01 <= 18, `Expected ~16.5m car spacing (chord >= 12m), got ${d01.toFixed(1)}m`)
      assert.ok(d12 >= 12 && d12 <= 18, `Expected ~16.5m car spacing (chord >= 12m), got ${d12.toFixed(1)}m`)
    }

    // Advance 2 seconds and verify smooth intermediate interpolation without jumps
    const t1 = t0 + 2_000
    const snap1 = await fleet.update(t1)
    engine.updateSnapshot({
      trains: snap1.trains,
      shapes: realShapes,
      evaluatedAtMs: snap1.evaluatedAtMs,
      status: snap1.status,
      nowMs: t1,
    })

    const movingTrainBefore = initialSample.find(
      (t) => t.record.status === 'IN_PROGRESS' && t.record.speedKmh > 15,
    )!
    assert.ok(movingTrainBefore)

    const midSample = engine.sampleAt(t0 + 1_000, 0.016)
    const midTrain = midSample.find((t) => t.record.id === movingTrainBefore.record.id)!
    assert.ok(midTrain)
    const movedStep = geoDistanceMeters(
      { lat: movingTrainBefore.lat, lon: movingTrainBefore.lon },
      { lat: midTrain.lat, lon: midTrain.lon },
    )
    assert.ok(movedStep > 0 && movedStep < 40, `Expected smooth step, got ${movedStep.toFixed(1)}m`)
  })

  it('drops stale train records and cleans up disappeared trains cleanly', async () => {
    const t0 = istMs(2026, 12, 22, 9, 0, 0)
    const snap = provider.getTrainsAt(t0)
    const subset = snap.trains.slice(0, 4)

    const engine = createMetroFleetMotionEngine({ staleAfterMs: 30_000 })
    engine.updateSnapshot({
      trains: subset,
      shapes: realShapes,
      evaluatedAtMs: t0,
      status: 'ok',
      nowMs: t0,
    })
    assert.equal(engine.sampleAt(t0, 0).length, 4)

    // Remove 2 trains in next snapshot
    engine.updateSnapshot({
      trains: subset.slice(0, 2),
      shapes: realShapes,
      evaluatedAtMs: t0 + 2_000,
      status: 'ok',
      nowMs: t0 + 2_000,
    })
    assert.equal(engine.sampleAt(t0 + 2_000, 0).length, 2)

    // Advance past staleAfterMs with no fresh observations -> stale trains pruned
    assert.equal(engine.sampleAt(t0 + 40_000, 0).length, 0)
    engine.clear()
    assert.equal(engine.sampleAt(t0, 0).length, 0)
  })

  it('builds network track geometries with verified Pink Line elevated metadata', () => {
    const tracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes)
    assert.equal(tracks.length, 4)
    const pink = tracks.find((t) => t.lineId === 'pink')
    const purple = tracks.find((t) => t.lineId === 'purple')
    assert.ok(pink && purple)
    assert.equal(pink.grade, 'elevated')
    assert.equal(purple.grade, 'neutral')
    assert.equal(pink.geometrySource, 'shape')
    assert.ok(purple.stationCoords.length === 37)
  })

  it('reuses shared geometries across pooled consists and disposes all 3D resources cleanly', () => {
    const tracker = createThreeResourceTracker()
    const tex = tracker.trackTex(createDestinationLedTexture('TEST'))
    const mkMat = (color: string) =>
      tracker.trackMat(new THREE.MeshStandardMaterial({ color }))
    const mkBasic = (color: string) =>
      tracker.trackMat(new THREE.MeshBasicMaterial({ color }))

    const mats: MetroTrainMaterials = {
      body: mkMat('#ffffff'),
      roof: mkMat('#dddddd'),
      metal: mkMat('#999999'),
      dark: mkMat('#111111'),
      stripe: mkMat('#92278e'),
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

    const factory = createMetroConsistFactory(tracker, mats)
    const trainA = factory.spawnConsist({ destTexture: tex })
    const trainB = factory.spawnConsist()

    // Lead car body meshes must share the exact same BufferGeometry reference
    const meshA = trainA.carGroups[0]!.children[1] as THREE.Mesh
    const meshB = trainB.carGroups[0]!.children[1] as THREE.Mesh
    assert.equal(meshA.geometry, meshB.geometry)

    trainA.setSelected(true)
    trainB.setSelected(false)
    assert.equal(trainA.selectionRing.visible, true)
    assert.equal(trainB.selectionRing.visible, false)

    // Build full network 3D layer and confirm deterministic disposal
    let disposedGeos = 0
    let disposedMats = 0
    let disposedTex = 0
    const origGeoDispose = THREE.BufferGeometry.prototype.dispose
    const origMatDispose = THREE.Material.prototype.dispose
    const origTexDispose = THREE.Texture.prototype.dispose
    THREE.BufferGeometry.prototype.dispose = function () {
      disposedGeos++
      return origGeoDispose.call(this)
    }
    THREE.Material.prototype.dispose = function () {
      disposedMats++
      return origMatDispose.call(this)
    }
    THREE.Texture.prototype.dispose = function () {
      disposedTex++
      return origTexDispose.call(this)
    }

    try {
      const networkTracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes)
      const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))
      const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))
      const layer = createRideMetroLayer({
        tracks: networkTracks,
        linesById,
        stationsById,
        isDark: false,
        getRideState: () => undefined,
      })
      layer.onRemove?.({} as never, {} as WebGL2RenderingContext)
      tracker.disposeAll()

      assert.ok(disposedGeos >= 30, `Expected shared + track geometries disposed, got ${disposedGeos}`)
      assert.ok(disposedMats >= 20, `Expected materials disposed, got ${disposedMats}`)
      assert.ok(disposedTex >= 10, `Expected textures disposed, got ${disposedTex}`)
    } finally {
      THREE.BufferGeometry.prototype.dispose = origGeoDispose
      THREE.Material.prototype.dispose = origMatDispose
      THREE.Texture.prototype.dispose = origTexDispose
    }
  })
})
