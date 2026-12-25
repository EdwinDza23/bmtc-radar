import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { MercatorCoordinate } from 'maplibre-gl'
import * as THREE from 'three'
import { createThreeResourceTracker } from '../../src/core/ride3d-utils.ts'
import {
  buildTrackSnowRibbonGeometry,
  CHRISTMAS_TRACK_SNOW_FIELD_SIZE,
  CHRISTMAS_TRACK_SNOW_FIELD_SIZE_COMPACT,
  CHRISTMAS_TRACK_SNOW_SCATTER_COMPACT_PARTICLES,
  CHRISTMAS_TRACK_SNOW_SCATTER_REDUCED_PARTICLES,
  createChristmasSnowSystem,
  createChristmasTrackSnowSystem,
} from '../../src/features/christmas/index.ts'
import { buildTrackElevationSampler, type TrackElevationSampler } from '../../src/features/metro/metro-elevation.ts'
import {
  buildTrackFrameSampler,
  smoothMetroTrackPoints,
} from '../../src/features/metro/metro-environment3d.ts'
import { buildMetroNetworkTrackGeometries } from '../../src/features/metro/metro-fleet-motion.ts'
import type { MetroInfrastructureSnapshot } from '../../src/features/metro/metro-infrastructure.types.ts'
import { validateMetroInfrastructureSnapshot } from '../../src/features/metro/metro-network.ts'
import { createRideMetroLayer } from '../../src/features/metro/metro-ride3d.ts'
import { METRO_TRACK_HALF_SPACING_METERS } from '../../src/features/metro/metro-track-geometry.ts'
import type {
  MetroLine,
  MetroNetworkSnapshot,
  MetroShapesMap,
  MetroStation,
} from '../../src/features/metro/metro.types.ts'

const realNetwork = JSON.parse(
  readFileSync(resolve('public/data/metro/network.json'), 'utf8'),
) as MetroNetworkSnapshot
const realShapes = JSON.parse(
  readFileSync(resolve('public/data/metro/shapes.json'), 'utf8'),
) as MetroShapesMap
const realInfra = validateMetroInfrastructureSnapshot(
  JSON.parse(readFileSync(resolve('public/data/metro/infrastructure.json'), 'utf8')),
) as MetroInfrastructureSnapshot

const ORIGIN_LON = 77.5946
const ORIGIN_LAT = 12.9716
const ORIGIN_MERC = MercatorCoordinate.fromLngLat([ORIGIN_LON, ORIGIN_LAT])
const ORIGIN_METRES = ORIGIN_MERC.meterInMercatorCoordinateUnits()

function makeSyntheticElevSampler(
  totalLengthMeters: number,
  fn: (d: number) => { metroZ: number; structure: 'elevated' | 'at_grade' | 'underground' },
): TrackElevationSampler {
  return {
    lineId: 'test',
    totalLengthMeters,
    knots: [
      {
        distMeters: 0,
        metroZ: fn(0).metroZ,
        structure: fn(0).structure,
        roadWidthMeters: 16,
        viaductWidthMeters: 8.6,
        pillarSpacingMeters: 28,
      },
      {
        distMeters: totalLengthMeters,
        metroZ: fn(totalLengthMeters).metroZ,
        structure: fn(totalLengthMeters).structure,
        roadWidthMeters: 16,
        viaductWidthMeters: 8.6,
        pillarSpacingMeters: 28,
      },
    ],
    hasDoubleDecker: false,
    hasElevated: true,
    hasUnderground: true,
    sampleAt(d: number) {
      const clamped = Math.max(0, Math.min(totalLengthMeters, d))
      const res = fn(clamped)
      return {
        metroZ: res.metroZ,
        pitchRad: 0,
        structure: res.structure,
        roadWidthMeters: 16,
        viaductWidthMeters: 8.6,
        pillarSpacingMeters: 28,
      }
    },
  }
}

describe('Christmas Mode Phase 2: Track Snow Accumulation & Train Displacement', () => {
  it('builds curved, double-track snow ribbons hugging viaduct decks and clamping inside stations', () => {
    const networkTracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    const purpleTrack = networkTracks.find((t) => t.lineId === 'purple')!
    const anchorCoord = purpleTrack.coords[Math.floor(purpleTrack.coords.length / 2)]!
    const anchor = MercatorCoordinate.fromLngLat(anchorCoord)
    const metres = anchor.meterInMercatorCoordinateUnits()
    const localPts = smoothMetroTrackPoints(
      purpleTrack.coords.map(([lon, lat]) => {
        const m = MercatorCoordinate.fromLngLat([lon, lat])
        return { x: (m.x - anchor.x) / metres, y: (anchor.y - m.y) / metres }
      }),
    )
    const sampler = buildTrackFrameSampler(localPts)
    const stationsById = new Map<string, MetroStation>(realNetwork.stations.map((s) => [s.id, s]))
    const elevSampler =
      purpleTrack.elevationSampler ??
      buildTrackElevationSampler({
        lineId: purpleTrack.lineId,
        coords: purpleTrack.coords,
        cumDistMeters: purpleTrack.cumDistMeters,
        stationsById,
        profile: purpleTrack.corridorProfile,
        fallbackGrade: purpleTrack.grade,
      })

    const stationCenters = purpleTrack.stationCoords.map((st) => {
      const m = MercatorCoordinate.fromLngLat([st.lon, st.lat])
      return sampler.projectPoint((m.x - anchor.x) / metres, (anchor.y - m.y) / metres).distMeters
    })

    const geo = buildTrackSnowRibbonGeometry({
      sampler,
      elevSampler,
      stationCenters,
      compact: false,
    })
    assert.ok(geo, 'Expected non-null snow ribbon geometry for Purple Line')

    const pos = geo.getAttribute('position')!
    const lat = geo.getAttribute('aLat')!
    const arc = geo.getAttribute('aArcDist')!
    const exp = geo.getAttribute('aExposure')!

    let sawElevatedOpen = false
    let sawStationSheltered = false
    let minZ = Infinity
    let maxZ = -Infinity

    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i)
      const l = Math.abs(lat.getX(i))
      const d = arc.getX(i)
      const e = exp.getX(i)
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z

      // Must never emit vertices deep inside underground tunnel bore
      assert.ok(z >= -1.25, `Expected no snow vertices inside underground tunnel, got z=${z}`)
      // Must stay inside ±4.3m viaduct parapets
      assert.ok(l <= 4.13, `Expected snow inside viaduct deck parapets, got |lat|=${l}`)

      const elev = elevSampler.sampleAt(d)
      if (elev.metroZ > 5) {
        assert.ok(
          Math.abs(z - elev.metroZ) < 0.25,
          `Expected snow flush on viaduct deck: z=${z}, metroZ=${elev.metroZ}`,
        )
        if (e > 0.9) sawElevatedOpen = true
        if (stationCenters.some((sc) => Math.abs(d - sc) < 20)) {
          assert.ok(l <= 3.85, `Expected snow clamped clear of station platform walls (±3.95m), got |lat|=${l}`)
          assert.ok(e < 0.6, `Expected sheltered lower exposure inside station canopy, got ${e}`)
          sawStationSheltered = true
        }
      }
    }

    assert.equal(sawElevatedOpen, true, 'Expected open elevated viaduct snow coverage')
    assert.equal(sawStationSheltered, true, 'Expected sheltered station bay coverage')
    assert.ok(maxZ - minZ > 6, 'Expected snow ribbon to follow elevation changes and ramps')

    // Verify winding order produces +Z outward normals on first triangle
    const idx = geo.getIndex()!
    const v0 = new THREE.Vector3().fromBufferAttribute(pos, idx.getX(0))
    const v1 = new THREE.Vector3().fromBufferAttribute(pos, idx.getX(1))
    const v2 = new THREE.Vector3().fromBufferAttribute(pos, idx.getX(2))
    const triNormal = v1.clone().sub(v0).cross(v2.clone().sub(v0)).normalize()
    assert.ok(triNormal.z > 0.9, `Expected +Z upward face normal, got (${triNormal.toArray().join(', ')})`)

    geo.dispose()
  })

  it('excludes underground tunnel sections cleanly and tapers exposure at portal ramps', () => {
    const sampler = buildTrackFrameSampler([
      { x: 0, y: 0 },
      { x: 0, y: 400 },
    ])
    const elevSampler = makeSyntheticElevSampler(400, (d) => {
      if (d < 100) return { metroZ: 8, structure: 'elevated' }
      if (d < 200) {
        const t = (d - 100) / 100
        return { metroZ: 8 - t * 18, structure: t > 0.65 ? 'underground' : 'at_grade' }
      }
      if (d < 320) return { metroZ: -10, structure: 'underground' }
      return { metroZ: 8, structure: 'elevated' }
    })

    const geo = buildTrackSnowRibbonGeometry({
      sampler,
      elevSampler,
      stationCenters: [],
    })
    assert.ok(geo)
    const arc = geo.getAttribute('aArcDist')!
    const exp = geo.getAttribute('aExposure')!
    let sawPortalTaper = false
    for (let i = 0; i < arc.count; i++) {
      const d = arc.getX(i)
      const e = exp.getX(i)
      assert.ok(!(d >= 200 && d <= 315), `Unexpected snow vertex inside tunnel at d=${d}`)
      if (d > 140 && d < 180 && e > 0 && e < 0.8) sawPortalTaper = true
    }
    assert.equal(sawPortalTaper, true, 'Expected smooth portal exposure taper entering tunnel')
    geo.dispose()
  })

  it('accumulates gradually while snowfall is active and pauses when snowfall stops', () => {
    const phase1Snow = createChristmasSnowSystem({ particleCount: 256, lighting: 'day' })
    const trackSnow = createChristmasTrackSnowSystem({
      accumulateSec: 20,
      initialAccumulation: 0,
    })

    const baseUpdate = {
      frameOrigin: ORIGIN_MERC,
      frameMetres: ORIGIN_METRES,
      lighting: 'day' as const,
      cars: [],
      projectLonLat: () => ({ x: 0, y: 0 }),
    }

    assert.equal(phase1Snow.isSnowing, true)
    assert.equal(trackSnow.accumulation, 0)

    for (let i = 1; i <= 40; i++) {
      trackSnow.update({
        ...baseUpdate,
        timeSec: i * 0.25,
        dtSec: 0.25,
        snowfallActive: phase1Snow.isSnowing,
        snowfallIntensity: phase1Snow.snowfallIntensity,
      })
    }
    assert.ok(
      trackSnow.accumulation >= 0.48 && trackSnow.accumulation <= 0.52,
      `Expected ~0.5 accumulation after 10s/20s, got ${trackSnow.accumulation}`,
    )

    // Hide Phase 1 snowfall -> accumulation must pause
    phase1Snow.setVisible(false)
    assert.equal(phase1Snow.isSnowing, false)
    const pausedLevel = trackSnow.accumulation
    for (let i = 41; i <= 60; i++) {
      trackSnow.update({
        ...baseUpdate,
        timeSec: i * 0.25,
        dtSec: 0.25,
        snowfallActive: phase1Snow.isSnowing,
        snowfallIntensity: phase1Snow.snowfallIntensity,
      })
    }
    assert.equal(trackSnow.accumulation, pausedLevel)

    trackSnow.dispose()
    phase1Snow.dispose()
  })

  it('displaces GO and RETURN double tracks independently and emits scatter particles when moving', () => {
    const trackSnow = createChristmasTrackSnowSystem({
      initialAccumulation: 0.85,
      fieldSize: 256,
      windowMeters: 220,
      seed: 101,
    })

    // Train A moving NORTH (bearing 0°) on GO track (x = -2.1m)
    trackSnow.update({
      timeSec: 1.0,
      dtSec: 0.1,
      frameOrigin: ORIGIN_MERC,
      frameMetres: ORIGIN_METRES,
      lighting: 'day',
      snowfallActive: true,
      snowfallIntensity: 1,
      cars: [
        {
          lat: ORIGIN_LAT,
          lon: ORIGIN_LON,
          localX: -METRO_TRACK_HALF_SPACING_METERS,
          localY: 0,
          bearing: 0,
          zMeters: 10.18,
          speedMps: 16,
          carKey: 'go-train:0',
          isLead: true,
        },
      ],
      projectLonLat: () => ({ x: 0, y: 0 }),
    })

    const goCenter = trackSnow.sampleFieldAtGridPos(-METRO_TRACK_HALF_SPACING_METERS, 0)
    const goBermRight = trackSnow.sampleFieldAtGridPos(-METRO_TRACK_HALF_SPACING_METERS + 1.82, 0)
    const goPlowAhead = trackSnow.sampleFieldAtGridPos(-METRO_TRACK_HALF_SPACING_METERS, 8.9)
    const returnCenter = trackSnow.sampleFieldAtGridPos(METRO_TRACK_HALF_SPACING_METERS, 0)

    assert.ok(goCenter.clear > 0.85, `Expected GO center cleared, got ${goCenter.clear}`)
    assert.ok(goBermRight.berm > 0.45, `Expected GO right side berm pushed up, got ${goBermRight.berm}`)
    assert.ok(goPlowAhead.clear > 0.15, `Expected plow lead ahead of nose, got ${goPlowAhead.clear}`)
    assert.equal(returnCenter.clear, 0, 'Expected opposite RETURN track completely untouched')
    assert.equal(returnCenter.berm, 0, 'Expected zero berm bleed onto opposite RETURN track')
    assert.ok(trackSnow.emittedScatterCount > 0, 'Expected moving train to emit snow scatter particles')

    // Now send Train B SOUTH (bearing 180°) on RETURN track (x = +2.1m) simultaneously
    const scatterBefore = trackSnow.emittedScatterCount
    trackSnow.update({
      timeSec: 1.1,
      dtSec: 0.1,
      frameOrigin: ORIGIN_MERC,
      frameMetres: ORIGIN_METRES,
      lighting: 'night',
      snowfallActive: true,
      snowfallIntensity: 1,
      cars: [
        {
          lat: ORIGIN_LAT,
          lon: ORIGIN_LON,
          localX: -METRO_TRACK_HALF_SPACING_METERS,
          localY: 1.6,
          bearing: 0,
          zMeters: 10.18,
          speedMps: 16,
          carKey: 'go-train:0',
          isLead: true,
        },
        {
          lat: ORIGIN_LAT,
          lon: ORIGIN_LON,
          localX: METRO_TRACK_HALF_SPACING_METERS,
          localY: 0,
          bearing: 180,
          zMeters: 10.18,
          speedMps: 18,
          carKey: 'ret-train:0',
          isLead: true,
        },
      ],
      projectLonLat: () => ({ x: 0, y: 0 }),
    })

    const retAfter = trackSnow.sampleFieldAtGridPos(METRO_TRACK_HALF_SPACING_METERS, 0)
    const goStill = trackSnow.sampleFieldAtGridPos(-METRO_TRACK_HALF_SPACING_METERS, 0)
    const centerPlinth = trackSnow.sampleFieldAtGridPos(0, 0)
    assert.ok(retAfter.clear > 0.85, `Expected RETURN center cleared independently, got ${retAfter.clear}`)
    assert.ok(goStill.clear > 0.8, `Expected GO wake preserved when RETURN train passes, got ${goStill.clear}`)
    assert.ok(centerPlinth.clear < 0.05, `Expected central divider ridge preserved, got ${centerPlinth.clear}`)
    assert.ok(trackSnow.emittedScatterCount > scatterBefore, 'Expected RETURN train to scatter snow')

    // Stationary and underground cars must not emit scatter or carve underground snow
    const beforeStatic = trackSnow.emittedScatterCount
    trackSnow.update({
      timeSec: 1.2,
      dtSec: 0.1,
      frameOrigin: ORIGIN_MERC,
      frameMetres: ORIGIN_METRES,
      lighting: 'night',
      snowfallActive: true,
      snowfallIntensity: 1,
      cars: [
        {
          lat: ORIGIN_LAT,
          lon: ORIGIN_LON,
          localX: 12,
          localY: 0,
          bearing: 0,
          zMeters: -10, // underground
          speedMps: 20,
          carKey: 'ug-train:0',
          isLead: true,
        },
        {
          lat: ORIGIN_LAT,
          lon: ORIGIN_LON,
          localX: -12,
          localY: 0,
          bearing: 0,
          zMeters: 10.18,
          speedMps: 0, // dwelling at station
          carKey: 'dwell-train:0',
          isLead: true,
        },
      ],
      projectLonLat: () => ({ x: 0, y: 0 }),
    })
    assert.equal(trackSnow.emittedScatterCount, beforeStatic)
    assert.equal(trackSnow.sampleFieldAtGridPos(12, 0).clear, 0)

    trackSnow.dispose()
  })

  it('recovers cleared tracks gradually during snowfall and supports multiple passes', () => {
    const trackSnow = createChristmasTrackSnowSystem({
      initialAccumulation: 1,
      recoverySec: 10,
      fieldSize: 128,
      windowMeters: 160,
    })

    // First train clears GO track at (0, 0)
    trackSnow.update({
      timeSec: 0.1,
      dtSec: 0.1,
      frameOrigin: ORIGIN_MERC,
      frameMetres: ORIGIN_METRES,
      lighting: 'day',
      snowfallActive: true,
      snowfallIntensity: 1,
      cars: [
        {
          lat: ORIGIN_LAT,
          lon: ORIGIN_LON,
          localX: 0,
          localY: 0,
          bearing: 0,
          zMeters: 10,
          speedMps: 15,
          carKey: 't1:0',
          isLead: true,
        },
      ],
      projectLonLat: () => ({ x: 0, y: 0 }),
    })
    const clearedPeak = trackSnow.sampleFieldAtGridPos(0, 0).clear
    assert.ok(clearedPeak > 0.9)

    // Advance 5 seconds with no train -> cleared path should roughly halve
    for (let i = 1; i <= 25; i++) {
      trackSnow.update({
        timeSec: 0.1 + i * 0.2,
        dtSec: 0.2,
        frameOrigin: ORIGIN_MERC,
        frameMetres: ORIGIN_METRES,
        lighting: 'day',
        snowfallActive: true,
        snowfallIntensity: 1,
        cars: [],
        projectLonLat: () => ({ x: 0, y: 0 }),
      })
    }
    const midRecovery = trackSnow.sampleFieldAtGridPos(0, 0).clear
    assert.ok(
      midRecovery < clearedPeak && midRecovery > 0.25 && midRecovery < 0.7,
      `Expected ~50% recovery after 5s/10s, got ${midRecovery}`,
    )

    // Second train passes same section -> refreshes full clearance
    trackSnow.update({
      timeSec: 5.5,
      dtSec: 0.1,
      frameOrigin: ORIGIN_MERC,
      frameMetres: ORIGIN_METRES,
      lighting: 'day',
      snowfallActive: true,
      snowfallIntensity: 1,
      cars: [
        {
          lat: ORIGIN_LAT,
          lon: ORIGIN_LON,
          localX: 0,
          localY: 0,
          bearing: 0,
          zMeters: 10,
          speedMps: 15,
          carKey: 't2:0',
          isLead: true,
        },
      ],
      projectLonLat: () => ({ x: 0, y: 0 }),
    })
    assert.ok(trackSnow.sampleFieldAtGridPos(0, 0).clear > 0.9)

    // Advance 12s -> recovers completely back to 0
    for (let i = 1; i <= 60; i++) {
      trackSnow.update({
        timeSec: 5.5 + i * 0.2,
        dtSec: 0.2,
        frameOrigin: ORIGIN_MERC,
        frameMetres: ORIGIN_METRES,
        lighting: 'day',
        snowfallActive: true,
        snowfallIntensity: 1,
        cars: [],
        projectLonLat: () => ({ x: 0, y: 0 }),
      })
    }
    assert.equal(trackSnow.sampleFieldAtGridPos(0, 0).clear, 0)

    trackSnow.dispose()
  })

  it('enforces bounded memory, compact & reduced-motion budgets, and clean disposal', () => {
    const standard = createChristmasTrackSnowSystem({ compact: false, reducedMotion: false })
    assert.equal(standard.stats.fieldSize, CHRISTMAS_TRACK_SNOW_FIELD_SIZE)
    assert.equal(standard.stats.fieldMemoryBytes, 256 * 256 * 4)

    const compact = createChristmasTrackSnowSystem({ compact: true, reducedMotion: false })
    assert.equal(compact.stats.fieldSize, CHRISTMAS_TRACK_SNOW_FIELD_SIZE_COMPACT)
    assert.equal(compact.stats.fieldMemoryBytes, 128 * 128 * 4)
    assert.equal(compact.stats.maxScatterParticles, CHRISTMAS_TRACK_SNOW_SCATTER_COMPACT_PARTICLES)

    compact.update({
      timeSec: 1,
      dtSec: 0.1,
      frameOrigin: ORIGIN_MERC,
      frameMetres: ORIGIN_METRES,
      lighting: 'sunset',
      snowfallActive: true,
      reducedMotion: true,
      cars: [],
      projectLonLat: () => ({ x: 0, y: 0 }),
    })
    assert.equal(
      compact.stats.activeScatterBudget,
      CHRISTMAS_TRACK_SNOW_SCATTER_REDUCED_PARTICLES,
    )

    // External tracker disposal discipline
    const tracker = createThreeResourceTracker()
    let texDisposed = 0
    let geoDisposed = 0
    const tracked = createChristmasTrackSnowSystem({ tracker, compact: true })
    const origTexDispose = tracked.fieldTexture.dispose.bind(tracked.fieldTexture)
    const origGeoDispose = tracked.scatterPoints.geometry.dispose.bind(tracked.scatterPoints.geometry)
    tracked.fieldTexture.dispose = () => {
      texDisposed++
      origTexDispose()
    }
    tracked.scatterPoints.geometry.dispose = () => {
      geoDisposed++
      origGeoDispose()
    }
    tracked.dispose()
    assert.equal(texDisposed, 0)
    assert.equal(geoDisposed, 0)
    tracker.disposeAll()
    assert.equal(texDisposed, 1)
    assert.equal(geoDisposed, 1)

    standard.dispose()
    standard.dispose() // idempotent
    compact.dispose()
    assert.equal(standard.isDisposed, true)
    assert.equal(compact.isDisposed, true)
  })

  it('integrates cleanly with createRideMetroLayer and preserves Christmas-off behavior', () => {
    const networkTracks = buildMetroNetworkTrackGeometries(realNetwork, realShapes, realInfra)
    const purpleTrack = networkTracks.find((t) => t.lineId === 'purple')!
    const linesById = new Map<string, MetroLine>(realNetwork.lines.map((l) => [l.id, l]))
    const stationsById = new Map<string, MetroStation>(realNetwork.stations.map((s) => [s.id, s]))

    const layer = createRideMetroLayer({
      tracks: [purpleTrack],
      linesById,
      stationsById,
      isDark: false,
      christmasMode: false,
      getRideState: () => undefined,
    })

    // Ensure layer builds and disposes cleanly with Christmas Mode off
    assert.equal(layer.id, 'metro-ride-3d')
    assert.doesNotThrow(() => layer.onRemove?.({} as never, {} as never))
  })
})
