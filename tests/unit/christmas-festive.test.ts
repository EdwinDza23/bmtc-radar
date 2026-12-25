import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { MercatorCoordinate } from 'maplibre-gl'
import * as THREE from 'three'
import {
  buildSleighFlightPath,
  createChristmasFestiveSystem,
  extractFestiveBuildings,
  footprintClearance,
  resolveProjectionEye,
  sampleSleighPass,
  type ChristmasFestiveUpdateParams,
  type FestiveConsist,
  type FestiveLeg,
} from '../../src/features/christmas/index.ts'
import {
  CHRISTMAS_CITY_RADIUS_METERS,
  CHRISTMAS_SLEIGH_PASS_END_METERS,
  CHRISTMAS_SLEIGH_PASS_START_METERS,
  CHRISTMAS_SLEIGH_REDUCED_AHEAD_METERS,
} from '../../src/features/christmas/christmas-config.ts'
import {
  buildTrackFrameSampler,
  smoothMetroTrackPoints,
} from '../../src/features/metro/metro-environment3d.ts'
import { buildMetroNetworkTrackGeometries } from '../../src/features/metro/metro-fleet-motion.ts'
import type { MetroInfrastructureSnapshot } from '../../src/features/metro/metro-infrastructure.types.ts'
import { validateMetroInfrastructureSnapshot } from '../../src/features/metro/metro-network.ts'
import type { MetroNetworkSnapshot, MetroShapesMap } from '../../src/features/metro/metro.types.ts'

const readJson = (name: string) =>
  JSON.parse(readFileSync(resolve(`public/data/metro/${name}.json`), 'utf8'))
const realTracks = buildMetroNetworkTrackGeometries(
  readJson('network') as MetroNetworkSnapshot,
  readJson('shapes') as MetroShapesMap,
  validateMetroInfrastructureSnapshot(readJson('infrastructure')) as MetroInfrastructureSnapshot,
)

function buildLeg(track: (typeof realTracks)[number]): FestiveLeg {
  const coords = track.centerlineCoords ?? track.coords
  const anchor = MercatorCoordinate.fromLngLat(coords[Math.floor(coords.length / 2)]!)
  const metres = anchor.meterInMercatorCoordinateUnits()
  const points = smoothMetroTrackPoints(
    coords.map(([lon, lat]) => {
      const m = MercatorCoordinate.fromLngLat([lon, lat])
      return { x: (m.x - anchor.x) / metres, y: (anchor.y - m.y) / metres }
    }),
  )
  return {
    group: new THREE.Group(),
    anchor,
    metres,
    frameSampler: buildTrackFrameSampler(points),
    elevSampler: track.elevationSampler!,
    stationCenters: [400, 1500],
  }
}

/** Straight 3 km elevated corridor heading north, 10m above ground. */
function syntheticLeg(): FestiveLeg {
  const sampler = buildTrackFrameSampler([
    { x: 0, y: 0 },
    { x: 0, y: 3000 },
  ])
  return {
    group: new THREE.Group(),
    anchor: { x: 0.5, y: 0.5 },
    metres: 1e-8,
    frameSampler: sampler,
    elevSampler: {
      sampleAt: () => ({ metroZ: 10, structure: 'elevated' }),
    } as unknown as FestiveLeg['elevSampler'],
    stationCenters: [600],
  }
}

function buildCityCell(): { group: THREE.Group; geometry: THREE.BufferGeometry } {
  // One 20m x 14m, 16m tall block in the layout the city builder emits: roof triangles, then walls
  const ring = [
    [0, 0],
    [20, 0],
    [20, 14],
    [0, 14],
  ] as const
  const position: number[] = []
  const normal: number[] = []
  const rooms: number[] = []
  const index: number[] = []
  for (const tri of [
    [0, 1, 2],
    [0, 2, 3],
  ]) {
    const base = position.length / 3
    for (const i of tri) {
      position.push(ring[i]![0], ring[i]![1], 16)
      normal.push(0, 0, 1)
      rooms.push(0, 0, 0)
    }
    index.push(base, base + 1, base + 2)
  }
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = ring[i]!
    const [bx, by] = ring[(i + 1) % 4]!
    const length = Math.hypot(bx - ax, by - ay)
    const base = position.length / 3
    position.push(ax, ay, 0, bx, by, 0, bx, by, 16, ax, ay, 16)
    for (let k = 0; k < 4; k++) normal.push((by - ay) / length, (ax - bx) / length, 0)
    rooms.push(0, 0.05, 0.8, 5, 0.05, 0.8, 5, 5, 0.8, 0, 5, 0.8)
    index.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3))
  geometry.setAttribute('rooms', new THREE.Float32BufferAttribute(rooms, 3))
  geometry.setIndex(index)
  const group = new THREE.Group()
  group.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()))
  return { group, geometry }
}

function buildConsist(y: number): FestiveConsist & { carGroups: THREE.Group[] } {
  const carGroups = [0, 1, 2].map((i) => {
    const car = new THREE.Group()
    car.position.set(2.1, y - i * 16.5, 10.2)
    return car
  })
  return { carGroups }
}

function perspective(): THREE.Matrix4 {
  const camera = new THREE.PerspectiveCamera(46, 1.6, 0.5, 5000)
  camera.position.set(-40, -65, 45)
  camera.up.set(0, 0, 1)
  camera.lookAt(0, 0, 10)
  camera.updateMatrixWorld()
  return camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse)
}

function params(
  overrides: Partial<ChristmasFestiveUpdateParams> = {},
): ChristmasFestiveUpdateParams {
  return {
    timeSec: 1,
    dtSec: 1 / 60,
    lighting: 'day',
    reducedMotion: false,
    frameOrigin: { x: 0.5, y: 0.5 - 500e-8 },
    frameMetres: 1e-8,
    focus: { x: 0, y: 0, bearing: 0 },
    surfaceVisible: true,
    trainsVisible: true,
    consists: [],
    projection: perspective(),
    viewportWidth: 1280,
    viewportHeight: 800,
    ...overrides,
  }
}

describe('Christmas Mode Phase 3: sleigh flight', () => {
  it('follows every real metro corridor smoothly, above stations and inside the clear corridor', () => {
    for (const track of realTracks) {
      const leg = buildLeg(track)
      const { frameSampler, elevSampler } = leg
      const path = buildSleighFlightPath(frameSampler!, elevSampler!)
      const p = new THREE.Vector3()
      let previous: THREE.Vector3 | undefined
      let previousYaw: number | undefined
      for (let d = 0; d <= path.totalLength; d += 10) {
        path.positionAt(d, p)
        const offTrack = Math.sqrt(frameSampler!.projectPoint(p.x, p.y).distSq)
        assert.ok(offTrack < 9, `${track.lineId} is ${offTrack.toFixed(1)}m off track at ${d}m`)
        const railZ = Math.max(0, elevSampler!.sampleAt(d).metroZ)
        assert.ok(p.z - railZ > 8.5, `${track.lineId} too low at ${d}m: ${p.z - railZ}`)
        if (previous) {
          const step = Math.hypot(p.x - previous.x, p.y - previous.y)
          assert.ok(step > 6 && step < 14, `${track.lineId} uneven step ${step} at ${d}m`)
          const yaw = Math.atan2(p.y - previous.y, p.x - previous.x)
          if (previousYaw !== undefined) {
            const turn = Math.abs(
              Math.atan2(Math.sin(yaw - previousYaw), Math.cos(yaw - previousYaw)),
            )
            assert.ok(turn < 0.3, `${track.lineId} kinks ${turn.toFixed(2)} rad at ${d}m`)
          }
          previousYaw = yaw
        }
        previous = p.clone()
      }
      // Past the end of the line the flight continues straight instead of stopping
      const end = path.positionAt(path.totalLength, new THREE.Vector3())
      const beyond = path.positionAt(path.totalLength + 100, new THREE.Vector3())
      assert.ok(Math.abs(Math.hypot(beyond.x - end.x, beyond.y - end.y) - 100) < 1)
    }
  })

  it('always gains on the train and is invisible at both ends of a pass', () => {
    let last = -Infinity
    for (let i = 0; i <= 200; i++) {
      const pass = sampleSleighPass(i / 200)
      assert.ok(pass.ahead > last, 'never flies backwards')
      last = pass.ahead
    }
    assert.equal(sampleSleighPass(0).ahead, CHRISTMAS_SLEIGH_PASS_START_METERS)
    assert.ok(Math.abs(sampleSleighPass(1).ahead - CHRISTMAS_SLEIGH_PASS_END_METERS) < 1e-6)
    assert.equal(sampleSleighPass(0).opacity, 0)
    assert.equal(sampleSleighPass(1).opacity, 0)
    assert.equal(sampleSleighPass(0.5).opacity, 1)
    assert.equal(sampleSleighPass(0.5).climb, 0)
  })

  it('moves without jumps, faces its direction of travel, and handles train reversal', () => {
    const system = createChristmasFestiveSystem({
      lighting: 'day',
      compact: false,
      legs: [syntheticLeg()],
    })
    const { group } = system.sleigh
    const forward = new THREE.Vector3()
    const previous = new THREE.Vector3()
    let tracked = false
    for (let i = 0; i < 60 * 30; i++) {
      system.update(params())
      if (!group.visible) {
        tracked = false
        continue
      }
      if (tracked) {
        const step = group.position.distanceTo(previous)
        assert.ok(step > 0 && step < 1, `frame step ${step}`)
      }
      forward.set(0, 1, 0).applyEuler(group.rotation)
      assert.ok(forward.y > 0.7, 'heads north with the train')
      previous.copy(group.position)
      tracked = true
    }

    // The train turns back: the old pass fades out, then a new one flies the other way
    const southbound = { x: 0, y: 0, bearing: 180 }
    for (let i = 0; i < 60 * 14; i++) system.update(params({ focus: southbound }))
    assert.equal(system.sleigh.state.direction, -1)
    assert.ok(group.visible)
    forward.set(0, 1, 0).applyEuler(group.rotation)
    assert.ok(forward.y < -0.7, 'heads south after reversal')

    system.update(params({ surfaceVisible: false }))
    assert.equal(group.visible, false, 'hidden while underground')
    system.dispose()
  })

  it('holds a still, level formation without trail or twinkle under reduced motion', () => {
    const system = createChristmasFestiveSystem({
      lighting: 'day',
      compact: false,
      legs: [syntheticLeg()],
    })
    const { group } = system.sleigh
    system.update(params({ reducedMotion: true }))
    const start = group.position.clone()
    const rotation = group.rotation.clone()
    for (let i = 0; i < 300; i++) system.update(params({ reducedMotion: true, timeSec: 1 + i }))
    assert.ok(group.visible)
    assert.ok(group.position.distanceTo(start) < 1e-9)
    assert.ok(group.rotation.equals(rotation))
    assert.equal(group.rotation.x, 0)
    assert.equal(system.sleigh.state.aheadMeters, CHRISTMAS_SLEIGH_REDUCED_AHEAD_METERS)
    assert.equal(group.getObjectByName('christmas-sleigh-trail')!.visible, false)
    system.dispose()

    // Portrait phones see less track ahead, so the sleigh keeps closer to the train
    const phone = createChristmasFestiveSystem({
      lighting: 'day',
      compact: true,
      legs: [syntheticLeg()],
    })
    phone.update(params({ reducedMotion: true, viewportWidth: 780, viewportHeight: 1688 }))
    assert.ok(phone.sleigh.state.aheadMeters < CHRISTMAS_SLEIGH_REDUCED_AHEAD_METERS / 2)
    phone.dispose()
  })
})

describe('Christmas Mode Phase 3: trains, city, and lifecycle', () => {
  it('decorates many trains with four draw calls and never changes the train itself', () => {
    const system = createChristmasFestiveSystem({ lighting: 'night', compact: false, legs: [] })
    const consists = [buildConsist(0), buildConsist(120), buildConsist(600)]
    const hidden = buildConsist(50)
    for (const car of hidden.carGroups) car.visible = false
    const childCounts = consists.map((c) => c.carGroups.map((car) => car.children.length))
    system.update(params({ consists: [...consists, hidden] }))

    assert.deepEqual(system.trains.stats, { decoratedCars: 9, garlandCars: 6, drawCalls: 4 })
    assert.deepEqual(
      consists.map((c) => c.carGroups.map((car) => car.children.length)),
      childCounts,
    )
    const cab = system.trains.group.getObjectByName(
      'christmas-train-cab-bulbs',
    ) as THREE.InstancedMesh
    const matrix = new THREE.Matrix4()
    cab.getMatrixAt(0, matrix)
    const nose = new THREE.Vector3(0, 8.3, 0).applyMatrix4(matrix)
    assert.ok(Math.abs(nose.y - 8.3) < 1e-4, 'lead wreath faces forward')
    cab.getMatrixAt(1, matrix)
    nose.set(0, 8.3, 0).applyMatrix4(matrix)
    assert.ok(Math.abs(nose.y - (-33 - 8.3)) < 1e-4, 'tail wreath faces backward')

    system.update(params({ consists, trainsVisible: false }))
    assert.equal(system.trains.stats.drawCalls, 0)
    system.dispose()
  })

  it('reads buildings from a city cell and drops decorations when the cell is evicted', () => {
    const { group: cell, geometry } = buildCityCell()
    const buildings = extractFestiveBuildings(geometry)
    assert.equal(buildings.length, 1)
    assert.equal(buildings[0]!.walls.length, 4)
    assert.equal(buildings[0]!.topZ, 16)
    assert.ok(buildings[0]!.walls[0]!.ny < 0, 'normals point outward')
    assert.equal(footprintClearance(buildings[0]!.walls, 10, 7), 7)
    assert.equal(footprintClearance(buildings[0]!.walls, 30, 7), -1)
    assert.deepEqual(extractFestiveBuildings(new THREE.BoxGeometry(1, 1, 1)), [])

    const city = new THREE.Group()
    city.add(cell)
    const system = createChristmasFestiveSystem({
      lighting: 'night',
      compact: false,
      legs: [],
      cityGroup: city,
    })
    cell.position.set(CHRISTMAS_CITY_RADIUS_METERS + 50, 0, 0)
    system.update(params())
    assert.equal(system.city.stats.decoratedMeshes, 0, 'distant cells stay plain')
    cell.position.set(60, 0, 0)
    system.update(params())
    assert.equal(system.city.stats.decoratedMeshes, 1)
    system.update(params())
    assert.equal(system.city.stats.decoratedMeshes, 1, 'each cell is decorated once')
    geometry.dispose()
    assert.equal(system.city.stats.decoratedMeshes, 0)
    assert.equal(cell.children.length, 1)
    system.dispose()
  })

  it('strings lights on surface stations only', () => {
    const surface = syntheticLeg()
    const underground = syntheticLeg()
    underground.elevSampler = {
      sampleAt: () => ({ metroZ: -14, structure: 'underground' }),
    } as unknown as FestiveLeg['elevSampler']
    const system = createChristmasFestiveSystem({
      lighting: 'day',
      compact: false,
      legs: [surface, underground],
    })
    assert.ok(system.city.stats.stationLightCount > 40)
    assert.equal(surface.group.children.length, 1)
    assert.equal(underground.group.children.length, 0)
    system.dispose()
    assert.equal(surface.group.children.length, 0)
  })

  it('adds no real lights or shadows, follows lighting modes, and trims the compact profile', () => {
    const full = createChristmasFestiveSystem({
      lighting: 'day',
      compact: false,
      legs: [syntheticLeg()],
    })
    const compact = createChristmasFestiveSystem({
      lighting: 'day',
      compact: true,
      legs: [syntheticLeg()],
    })
    let meshes = 0
    let uHalo: { value: number } | undefined
    full.group.traverse((object) => {
      assert.ok(!(object instanceof THREE.Light))
      if (!(object instanceof THREE.Mesh)) return
      meshes++
      assert.equal(object.castShadow, false)
      if (object.name === 'christmas-sleigh-lamps') uHalo = object.material.uniforms.uHalo
    })
    assert.ok(meshes <= 7, `${meshes} meshes`)
    const dayHalo = uHalo!.value
    full.update(params({ lighting: 'sunset' }))
    const sunsetHalo = uHalo!.value
    full.update(params({ lighting: 'night' }))
    assert.ok(dayHalo < sunsetHalo && sunsetHalo < uHalo!.value)

    const trailSize = (system: typeof full) =>
      (
        system.group.getObjectByName('christmas-sleigh-trail') as THREE.Points
      ).geometry.getAttribute('position').count
    assert.ok(trailSize(compact) < trailSize(full))
    assert.ok(compact.city.stats.stationLightCount < full.city.stats.stationLightCount)
    full.dispose()
    compact.dispose()
  })

  it('disposes every geometry and material exactly once and detaches cleanly', () => {
    const { group: cell } = buildCityCell()
    const city = new THREE.Group()
    city.add(cell)
    const leg = syntheticLeg()
    const world = new THREE.Group()
    const system = createChristmasFestiveSystem({
      lighting: 'day',
      compact: false,
      legs: [leg],
      cityGroup: city,
    })
    world.add(system.group)
    system.update(params({ consists: [buildConsist(0)] }))

    const disposals = new Map<object, number>()
    const watch = (resource: THREE.BufferGeometry | THREE.Material) => {
      if (disposals.has(resource)) return
      disposals.set(resource, 0)
      const count = () => disposals.set(resource, disposals.get(resource)! + 1)
      if (resource instanceof THREE.Material) resource.addEventListener('dispose', count)
      else resource.addEventListener('dispose', count)
    }
    for (const root of [world, city, leg.group]) {
      root.traverse((object) => {
        const mesh = object as THREE.Mesh
        if (!mesh.geometry || (root === city && !object.name.startsWith('christmas-'))) return
        watch(mesh.geometry)
        watch(mesh.material as THREE.Material)
      })
    }
    assert.ok(disposals.size >= 14)
    system.dispose()
    system.dispose()
    assert.equal(system.isDisposed, true)
    for (const count of disposals.values()) assert.equal(count, 1)
    assert.equal(world.children.length, 0)
    assert.equal(cell.children.length, 1)
    assert.equal(leg.group.children.length, 0)
    assert.doesNotThrow(() => system.update(params()))
  })

  it('recovers the camera position from the combined projection matrix', () => {
    const eye = new THREE.Vector3()
    assert.equal(resolveProjectionEye(perspective(), eye), true)
    assert.ok(eye.distanceTo(new THREE.Vector3(-40, -65, 45)) < 1e-6)
    assert.equal(resolveProjectionEye(new THREE.Matrix4(), eye), false)
  })
})
