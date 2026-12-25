import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import * as THREE from 'three'
import { createThreeResourceTracker } from '../../src/core/ride3d-utils.ts'
import {
  buildTrackFrameSampler,
  smoothMetroTrackPoints,
} from '../../src/features/metro/metro-environment3d.ts'
import { sampleTrackElevationAtGeo } from '../../src/features/metro/metro-elevation.ts'
import { buildMetroNetworkTrackGeometries } from '../../src/features/metro/metro-fleet-motion.ts'
import type { MetroInfrastructureSnapshot } from '../../src/features/metro/metro-infrastructure.types.ts'
import {
  buildCorridorInfrastructure,
  createInfrastructureMaterials,
  createSharedPierGeometries,
  sampleInfrastructureFrames,
} from '../../src/features/metro/metro-infrastructure3d.ts'
import { validateMetroInfrastructureSnapshot } from '../../src/features/metro/metro-network.ts'
import { createRideMetroLayer } from '../../src/features/metro/metro-ride3d.ts'
import { calculateMetroRoutes } from '../../src/features/metro/metro-routing.ts'
import { createMetroPositionEstimator } from '../../src/features/metro/metro-tracking.ts'
import {
  buildCorridorTunnels,
  buildUndergroundStationBox,
  createTunnelMaterials,
  createTunnelSharedGeometries,
} from '../../src/features/metro/metro-tunnel3d.ts'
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

const VERIFIED_PURPLE_UG = new Set([
  'cubbon_park',
  'vidhana_soudha',
  'central_college',
  'majestic',
  'ksr_railway_station',
])
const VERIFIED_GREEN_UG = new Set(['majestic', 'chickpete', 'krishna_rajendra_market'])

function buildLocalTrackSampler(coords: readonly [number, number][]) {
  const ref = coords[0]!
  const pts = smoothMetroTrackPoints(
    coords.map(([lon, lat]) => ({
      x: (lon - ref[0]) * 108_400,
      y: (lat - ref[1]) * 111_320,
    })),
  )
  return buildTrackFrameSampler(pts)
}

function assertFiniteGeometry(obj: THREE.Object3D, label: string) {
  let meshCount = 0
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      meshCount++
      const pos = child.geometry.getAttribute('position')
      assert.ok(pos && pos.count > 0, `${label}: empty mesh geometry`)
      const limit = Math.min(pos.count, 120)
      for (let i = 0; i < limit; i++) {
        assert.ok(
          Number.isFinite(pos.getX(i)) &&
            Number.isFinite(pos.getY(i)) &&
            Number.isFinite(pos.getZ(i)),
          `${label}: non-finite vertex at index ${i}`,
        )
      }
    }
  })
  assert.ok(meshCount > 0, `${label}: expected at least one mesh`)
}

describe('Phase 2 Underground Metro Infrastructure', () => {
  const tracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
  const purpleTrack = tracks.find((t) => t.lineId === 'purple')!
  const greenTrack = tracks.find((t) => t.lineId === 'green')!
  const yellowTrack = tracks.find((t) => t.lineId === 'yellow')!
  const pinkTrack = tracks.find((t) => t.lineId === 'pink')!
  const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))

  it('classifies all 88 operational stations accurately across Purple, Green, Yellow, and Pink lines', () => {
    assert.equal(realNetwork.stations.length, 88)
    assert.equal(purpleTrack.elevationSampler?.hasUnderground, true)
    assert.equal(greenTrack.elevationSampler?.hasUnderground, true)
    assert.equal(yellowTrack.elevationSampler?.hasUnderground, false)
    assert.equal(pinkTrack.elevationSampler?.hasUnderground, false)

    const sampleAtStation = (track: typeof purpleTrack, sid: string) => {
      const st = stationsById.get(sid)!
      return sampleTrackElevationAtGeo(
        track.coords,
        track.cumDistMeters,
        track.elevationSampler,
        st.lon,
        st.lat,
      )!
    }

    let elevatedCount = 0
    let undergroundCount = 0
    let atGradeCount = 0

    for (const st of realNetwork.stations) {
      const primaryTrack = tracks.find((t) => st.lineIds.includes(t.lineId))!
      const s = sampleAtStation(primaryTrack, st.id)
      assert.ok(Number.isFinite(s.metroZ), `Non-finite metroZ at ${st.id}`)
      assert.ok(Number.isFinite(s.pitchRad), `Non-finite pitchRad at ${st.id}`)

      if (s.structure === 'underground' && s.metroZ < -1.0) undergroundCount++
      else if (s.structure === 'at_grade') atGradeCount++
      else elevatedCount++
    }

    assert.equal(undergroundCount, 7, 'Expected 7 unique operational underground stations')
    assert.equal(atGradeCount, 1, 'Expected 1 unique at-grade station (Baiyappanahalli)')
    assert.equal(elevatedCount, 80, 'Expected 80 unique operational elevated stations')
    assert.equal(elevatedCount + undergroundCount + atGradeCount, 88)

    // Verify exact station memberships per line
    for (const st of purpleTrack.stationCoords) {
      const s = sampleAtStation(purpleTrack, st.stationId)
      if (VERIFIED_PURPLE_UG.has(st.stationId)) {
        assert.equal(s.structure, 'underground', `Purple ${st.stationId} should be underground`)
        assert.ok(s.metroZ <= -8.0, `Purple ${st.stationId} depth ${s.metroZ}m`)
      } else if (st.stationId === 'baiyappanahalli') {
        assert.equal(s.structure, 'at_grade')
        assert.ok(Math.abs(s.metroZ - 0.45) < 0.25)
      } else {
        assert.ok(s.metroZ >= 9.0, `Purple elevated ${st.stationId} got ${s.metroZ}m`)
      }
    }

    for (const st of greenTrack.stationCoords) {
      const s = sampleAtStation(greenTrack, st.stationId)
      if (VERIFIED_GREEN_UG.has(st.stationId)) {
        assert.equal(s.structure, 'underground', `Green ${st.stationId} should be underground`)
        assert.ok(s.metroZ <= -8.5, `Green ${st.stationId} depth ${s.metroZ}m`)
      } else {
        assert.ok(s.metroZ >= 9.0, `Green elevated ${st.stationId} got ${s.metroZ}m`)
      }
    }
  })

  it('fixes Mantri Square Sampige Road (elevated), KR Market (underground), and Majestic vertical separation', () => {
    const sampige = stationsById.get('mantri_square_sampige_road')!
    const krMarket = stationsById.get('krishna_rajendra_market')!
    const majestic = stationsById.get('majestic')!
    const natlCollege = stationsById.get('national_college')!

    const sampigeElev = sampleTrackElevationAtGeo(
      greenTrack.coords,
      greenTrack.cumDistMeters,
      greenTrack.elevationSampler,
      sampige.lon,
      sampige.lat,
    )!
    assert.equal(sampigeElev.structure, 'elevated_standard')
    assert.ok(sampigeElev.metroZ >= 9.5 && sampigeElev.metroZ <= 10.5)

    const krElev = sampleTrackElevationAtGeo(
      greenTrack.coords,
      greenTrack.cumDistMeters,
      greenTrack.elevationSampler,
      krMarket.lon,
      krMarket.lat,
    )!
    assert.equal(krElev.structure, 'underground')
    assert.ok(krElev.metroZ <= -8.5 && krElev.metroZ >= -9.5)

    const natlElev = sampleTrackElevationAtGeo(
      greenTrack.coords,
      greenTrack.cumDistMeters,
      greenTrack.elevationSampler,
      natlCollege.lon,
      natlCollege.lat,
    )!
    assert.equal(natlElev.structure, 'elevated_standard')
    assert.ok(natlElev.metroZ >= 9.5)

    // Majestic stacked vertical interchange: Purple upper (-8.5m) above Green lower (-16.0m)
    const purpleMaj = sampleTrackElevationAtGeo(
      purpleTrack.coords,
      purpleTrack.cumDistMeters,
      purpleTrack.elevationSampler,
      majestic.lon,
      majestic.lat,
    )!
    const greenMaj = sampleTrackElevationAtGeo(
      greenTrack.coords,
      greenTrack.cumDistMeters,
      greenTrack.elevationSampler,
      majestic.lon,
      majestic.lat,
    )!
    assert.equal(purpleMaj.structure, 'underground')
    assert.equal(greenMaj.structure, 'underground')
    const sep = purpleMaj.metroZ - greenMaj.metroZ
    assert.ok(sep >= 7.0 && sep <= 8.0, `Expected ~7.5m vertical separation at Majestic, got ${sep}m`)
  })

  it('maintains smooth <=4% portal grades and continuous bidirectional tracking through both tunnels', () => {
    for (const track of [purpleTrack, greenTrack]) {
      let maxGradePct = 0
      let prevZ = track.elevationSampler!.sampleAt(0).metroZ
      for (let d = 10; d <= track.totalLengthMeters; d += 10) {
        const s = track.elevationSampler!.sampleAt(d)
        assert.ok(Number.isFinite(s.metroZ) && Number.isFinite(s.pitchRad))
        const gradePct = Math.abs(Math.tan(s.pitchRad)) * 100
        if (gradePct > maxGradePct) maxGradePct = gradePct
        assert.ok(Math.abs(s.metroZ - prevZ) < 0.5, `Abrupt step at ${track.lineId} ${d}m`)
        prevZ = s.metroZ
      }
      assert.ok(
        maxGradePct <= 4.0,
        `${track.lineId} portal peak grade too steep: ${maxGradePct.toFixed(2)}%`,
      )
    }

    // Bidirectional route test across Green Line tunnel (Sampige Road <-> National College)
    const fwd = calculateMetroRoutes(
      realNetwork,
      realSchedules,
      'mantri_square_sampige_road',
      'national_college',
      { dateStr: WEEKDAY_DATE, timeSec: MORNING_SEC },
    )
    const rev = calculateMetroRoutes(
      realNetwork,
      realSchedules,
      'national_college',
      'mantri_square_sampige_road',
      { dateStr: WEEKDAY_DATE, timeSec: MORNING_SEC },
    )
    assert.equal(fwd.status, 'ok')
    assert.equal(rev.status, 'ok')

    const fwdEst = createMetroPositionEstimator({
      journey: fwd.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
      dateStr: WEEKDAY_DATE,
    })
    const revEst = createMetroPositionEstimator({
      journey: rev.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
      dateStr: WEEKDAY_DATE,
    })

    const fwdCars = fwdEst.getConsistCarsAt(
      (fwdEst.journeyStartSec! + fwdEst.journeyEndSec!) * 0.5,
      3,
      16.5,
    )
    const revCars = revEst.getConsistCarsAt(
      (revEst.journeyStartSec! + revEst.journeyEndSec!) * 0.5,
      3,
      16.5,
    )
    assert.ok(fwdCars[0]!.zMeters! < -5.0, 'Forward train should be deep inside Green tunnel')
    assert.ok(revCars[0]!.zMeters! < -5.0, 'Return train should be deep inside Green tunnel')

    // Verify independent parallel tracks on Purple Line (MG Road <-> Magadi Road)
    const pFwd = calculateMetroRoutes(realNetwork, realSchedules, 'mg_road', 'magadi_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    assert.equal(pFwd.status, 'ok')
    const pEst = createMetroPositionEstimator({
      journey: pFwd.routes[0]!,
      network: realNetwork,
      schedules: realSchedules,
      shapes: realShapes,
      infrastructure: realInfra,
      dateStr: WEEKDAY_DATE,
    })
    assert.ok(pEst.tracks[0]!.goTrackCoords && pEst.tracks[0]!.returnTrackCoords)
    assert.equal(pEst.tracks[0]!.elevationSampler?.hasUnderground, true)
  })

  it('builds continuous tunnel shells, 2 portals per line, and excludes elevated piers underground', () => {
    for (const track of [purpleTrack, greenTrack]) {
      const tracker = createThreeResourceTracker()
      const tunnelCtrl = createTunnelMaterials(tracker, 'day')
      const sharedGeos = createTunnelSharedGeometries(tracker)
      const { materials: infraMats } = createInfrastructureMaterials(tracker, 'day')
      const pierGeos = createSharedPierGeometries(tracker)
      const sampler = buildLocalTrackSampler(track.coords)
      const rawElev = track.elevationSampler!
      const elevScale = rawElev.totalLengthMeters / Math.max(1, sampler.totalLength)
      const scaledElev = {
        ...rawElev,
        totalLengthMeters: sampler.totalLength,
        knots: rawElev.knots.map((k) => ({ ...k, distMeters: k.distMeters / elevScale })),
        sampleAt: (d: number) => rawElev.sampleAt(d * elevScale),
      }
      const samples = sampleInfrastructureFrames(sampler, scaledElev, 10)
      const tunnelGroup = new THREE.Group()
      const infraGroup = new THREE.Group()

      const res = buildCorridorTunnels({
        group: tunnelGroup,
        tracker,
        materials: tunnelCtrl.materials,
        sharedGeos,
        sampler,
        elevSampler: scaledElev,
        samples,
        nearAnyStation: () => false,
        compact: false,
      })

      assert.equal(res.portalCount, 2, `${track.lineId} must generate entry and exit portals`)
      assert.ok(res.tunnelMeshCount >= 10, `${track.lineId} expected continuous tunnel shell meshes`)
      assertFiniteGeometry(tunnelGroup, `${track.lineId}-tunnel`)

      // Shells are solid but drawn from inside only: enclosed in the cab, open from above
      const { lining, stationRoof, stationWall, groundLid } = tunnelCtrl.materials
      for (const shell of [lining, stationRoof, stationWall]) {
        assert.equal(shell.side, THREE.BackSide)
        assert.equal(shell.transparent, false)
      }
      assert.equal(groundLid.colorWrite, false)
      const roofHits = (fromBelow: boolean) => {
        const deep = samples.find((s) => s.elev.metroZ < -8)!
        const origin = new THREE.Vector3(deep.frame.x, deep.frame.y, fromBelow ? deep.elev.metroZ + 1 : 30)
        const ray = new THREE.Raycaster(origin, new THREE.Vector3(0, 0, fromBelow ? 1 : -1))
        const shells = tunnelGroup.children.filter((c) => (c as THREE.Mesh).material === lining)
        return ray.intersectObjects(shells, false).length
      }
      assert.ok(roofHits(true) > 0, `${track.lineId} roof must enclose the in-tunnel camera`)
      assert.equal(roofHits(false), 0, `${track.lineId} roof must not hide the train from above`)

      // Verify zero elevated piers spawn inside underground segments
      buildCorridorInfrastructure({
        group: infraGroup,
        tracker,
        materials: infraMats,
        pierGeos,
        sampler,
        elevSampler: scaledElev,
        nearAnyStation: () => false,
        compact: false,
      })
      const dummyPos = new THREE.Vector3()
      const dummyMat = new THREE.Matrix4()
      infraGroup.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh && obj.geometry === pierGeos.colStd) {
          for (let i = 0; i < obj.count; i++) {
            obj.getMatrixAt(i, dummyMat)
            dummyPos.setFromMatrixPosition(dummyMat)
            const proj = sampler.projectPoint(dummyPos.x, dummyPos.y)
            const e = scaledElev.sampleAt(proj.distMeters)
            assert.ok(
              e.metroZ >= 2.8 && e.structure !== 'underground',
              `Elevated pier spawned inside underground zone at ${track.lineId} d=${Math.round(proj.distMeters)}m (z=${e.metroZ})`,
            )
          }
        }
      })

      tracker.disposeAll()
    }
  })

  it('builds underground station boxes for both side and island layouts and disposes cleanly', () => {
    const tracker = createThreeResourceTracker()
    const tunnelCtrl = createTunnelMaterials(tracker, 'night')
    const sharedGeos = createTunnelSharedGeometries(tracker)
    const sampler = buildLocalTrackSampler(purpleTrack.coords.slice(0, 8))
    const samples = [0, 10, 20, 30, 40, 50].map((d) => sampler.sampleAt(Math.min(sampler.totalLength, d)))
    const signGeo = tracker.trackGeo(new THREE.PlaneGeometry(3.6, 1.35))
    const dummyMat = tracker.trackMat(new THREE.MeshBasicMaterial())

    for (const layout of ['side', 'island'] as const) {
      const stationGroup = new THREE.Group()
      const detailGroup = new THREE.Group()
      buildUndergroundStationBox({
        stationGroup,
        detailGroup,
        tracker,
        materials: tunnelCtrl.materials,
        sharedGeos,
        samples,
        stationZ: layout === 'island' ? -16.0 : -8.5,
        stationSpec: {
          stationId: 'majestic',
          infrastructureType: 'underground',
          metroZ: layout === 'island' ? -16.0 : -8.5,
          levelIndex: layout === 'island' ? 1 : 0,
          platformLayout: layout,
          ceilingClearanceMeters: 5.5,
        },
        platformMat: dummyMat,
        edgeMat: dummyMat,
        tactileMat: dummyMat,
        signMatFront: dummyMat,
        signPlaneGeo: signGeo,
        pillarMat: dummyMat,
      })
      assertFiniteGeometry(stationGroup, `underground-station-${layout}`)
    }
    tracker.disposeAll()

    // Full layer disposal check through underground Purple corridor
    const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'mg_road', 'magadi_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_SEC,
    })
    const est = createMetroPositionEstimator({
      journey: res.routes[0]!,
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
        contextTracks: tracks,
        linesById,
        stationsById,
        isDark: false,
        getRideState: () => ({
          camera: 'orbit',
          cars: est.getConsistCarsAt(est.journeyStartSec! + 240),
          activeLineId: 'purple',
          activeLegIndex: 0,
        }),
      })
      layer.onRemove?.({} as never, {} as WebGL2RenderingContext)
      assert.ok(disposedGeos >= 80, `Expected >=80 disposed geometries with tunnels, got ${disposedGeos}`)
    } finally {
      THREE.BufferGeometry.prototype.dispose = origDispose
    }
  })
})
