import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as THREE from 'three'
import { createThreeResourceTracker } from '../../src/core/ride3d-utils.ts'
import { createShaderGate } from '../../src/core/shader-gate.ts'
import { buildBusGeometry } from '../../src/features/bmtc/bus-body3d.ts'
import { nearestBuses } from '../../src/features/bmtc/nearby-buses.ts'
import { tilesFromFeatures } from '../../src/features/city/city-fallback.ts'
import { createVehicleFleet } from '../../src/features/city/city-fleet3d.ts'
import {
  createRoadNetwork,
  fromCityPoint,
  roadPose,
  toCityPoint,
  type CityRoad,
} from '../../src/features/city/city-roads.ts'
import { createCityStreets } from '../../src/features/city/city-streets.ts'
import { softerPixelRatio } from '../../src/features/city/city-environment3d.ts'
import { createLinesideCulling } from '../../src/features/metro/metro-lineside3d.ts'
import {
  CITY_TILE_UNITS,
  createCityTileSource,
  decodeCityTile,
  ROAD_BRIDGE,
  ROAD_CLASSES,
  ROAD_ONE_WAY,
  ROAD_TUNNEL,
} from '../../src/features/city/city-tiles.ts'
import { createTrafficSimulation } from '../../src/features/city/city-traffic.ts'
import {
  buildVehicleGeometry,
  VEHICLES,
  type VehicleKind,
} from '../../src/features/city/vehicles/vehicle-types.ts'
import type { Vehicle } from '../../src/types.ts'
import { encodeTile, type TileRoad } from './city-tile-fixture.ts'

const TILE = { x: 46876, y: 30372 }
const kindOf = (name: (typeof ROAD_CLASSES)[number]) => ROAD_CLASSES.indexOf(name)
const seeded =
  (seed = 7) =>
  () =>
    (seed = (seed * 16807) % 2147483647) / 2147483647

const networkOf = (roads: TileRoad[]) => {
  const network = createRoadNetwork()
  network.add(TILE.x, TILE.y, decodeCityTile(encodeTile([], [], roads)))
  return network
}
const roadsOf = (network: ReturnType<typeof createRoadNetwork>) =>
  [...network.tiles.values()].flat()

/** Two main roads that cross in the middle of a tile, cut at the crossing as in the real data. */
const CROSSING: TileRoad[] = [
  {
    line: [
      [1000, 8000],
      [8000, 8000],
    ],
    kind: kindOf('secondary'),
  },
  {
    line: [
      [8000, 8000],
      [15000, 8000],
    ],
    kind: kindOf('secondary'),
  },
  {
    line: [
      [8000, 1000],
      [8000, 8000],
    ],
    kind: kindOf('tertiary'),
  },
  {
    line: [
      [8000, 8000],
      [8000, 15000],
    ],
    kind: kindOf('tertiary'),
  },
]

describe('city roads', () => {
  it('converts places to city metres and back', () => {
    const place = { lat: 13.0287, lon: 77.5402 }
    const point = toCityPoint(place.lat, place.lon)
    const back = fromCityPoint(point.x, point.y)
    assert.ok(Math.abs(back.lat - place.lat) < 1e-9 && Math.abs(back.lon - place.lon) < 1e-9)
    assert.ok(toCityPoint(13.1, 77.6).y > toCityPoint(13, 77.6).y, 'north is up')
  })

  it('joins roads where they share a point and drives on the left', () => {
    const roads = roadsOf(networkOf(CROSSING))
    assert.equal(roads.length, 4)
    const shared = roads
      .flatMap((road) => [road.start, road.end])
      .filter((n) => n.ends.length === 4)
    assert.equal(new Set(shared).size, 1)

    // Eastbound: left is north
    const east = roads[0]!
    const pose = roadPose(east, true, 20, east.lanes[0]!)
    const middle = roadPose(east, true, 20)
    assert.ok(pose.dx > 0.99)
    assert.ok(pose.y > middle.y + 1)
    const back = roadPose(east, false, 20, east.lanes[0]!)
    assert.ok(back.dx < -0.99)
    assert.ok(back.y < middle.y - 1)
  })

  it('leaves out tunnels and keeps flyovers apart from the streets below', () => {
    const crossing: TileRoad[] = [
      {
        line: [
          [1000, 8000],
          [15000, 8000],
        ],
        kind: kindOf('primary'),
      },
      {
        line: [
          [8000, 1000],
          [8000, 15000],
        ],
        kind: kindOf('trunk'),
        flags: ROAD_BRIDGE,
      },
      {
        line: [
          [3000, 1000],
          [3000, 15000],
        ],
        kind: kindOf('primary'),
        flags: ROAD_TUNNEL,
      },
    ]
    const roads = roadsOf(networkOf(crossing))
    assert.equal(roads.length, 2)
    assert.deepEqual(
      roads.map((road) => road.apart),
      [false, true],
    )
  })

  it('forgets the roads of a tile that is far behind', () => {
    const network = networkOf(CROSSING)
    const before = network.version()
    network.remove(TILE.x, TILE.y)
    assert.equal(roadsOf(network).length, 0)
    assert.notEqual(network.version(), before)
    assert.equal(network.match({ x: 0, y: 0 }, { dx: 1, dy: 0 }), undefined)
  })
})

describe('buses on real streets', () => {
  const streetsWith = async (roads: TileRoad[]) => {
    const tiles = createCityTileSource((async (url: string) =>
      url.endsWith('index.json')
        ? Response.json({ zoom: 16, tiles: [`${TILE.x}-${TILE.y}`] })
        : new Response(encodeTile([], [], roads))) as typeof fetch)
    const streets = createCityStreets(tiles)
    const middle = roadsOf(networkOf(roads))[0]!
    const place = fromCityPoint(middle.xs[0]!, middle.ys[0]!)
    for (let i = 0; i < 50 && !streets.network.has(TILE.x, TILE.y); i++) {
      streets.keepAround(place)
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    assert.ok(streets.network.has(TILE.x, TILE.y))
    return streets
  }

  it('puts a bus into the kerb lane of its road, whatever side its GPS wandered to', async () => {
    const streets = await streetsWith(CROSSING)
    const road = roadsOf(streets.network)[0]!
    for (const wander of [-4, 0, 5]) {
      const gps = roadPose(road, true, 60, wander)
      const pose = { ...fromCityPoint(gps.x, gps.y), bearing: 90, speedMps: 8 }
      const lane = streets.inLane(`bus${wander}`, pose, 1000)
      const at = toCityPoint(lane.lat, lane.lon)
      const left = at.y - roadPose(road, true, 60).y
      assert.ok(left > 0.5, `expected the left side of the road, got ${left.toFixed(2)} m`)
      assert.ok(left + 2.55 / 2 <= road.width / 2, 'the bus stays off the footpath')
    }
  })

  it('changes lanes smoothly instead of jumping when the GPS wanders', async () => {
    const streets = await streetsWith(CROSSING)
    const road = roadsOf(streets.network)[0]!
    let last: { x: number; y: number } | undefined
    for (let frame = 0; frame < 180; frame++) {
      const wander = frame < 60 ? 0 : 4
      const gps = roadPose(road, true, 40 + frame * 0.13, Math.min(wander, (frame - 60) * 0.05))
      const pose = { ...fromCityPoint(gps.x, gps.y), bearing: 90, speedMps: 8 }
      const lane = streets.inLane('bus', pose, frame * 16.7)
      const at = toCityPoint(lane.lat, lane.lon)
      if (last) assert.ok(Math.hypot(at.x - last.x, at.y - last.y) < 0.35)
      last = at
    }
  })
})

describe('simulated traffic', () => {
  const run = (roads: TileRoad[], seconds: number, live: Parameters<typeof step>[1] = []) => {
    const network = networkOf(roads)
    const traffic = createTrafficSimulation({
      network,
      capacity: 60,
      radius: 400,
      random: seeded(),
    })
    const first = roadsOf(network)[0]!
    const focus = { x: first.xs.at(-1)!, y: first.ys.at(-1)! }
    for (let i = 0; i < seconds * 30; i++) step({ traffic, focus }, live)
    return { traffic, network, focus }
  }
  const step = (
    {
      traffic,
      focus,
    }: Pick<
      { traffic: ReturnType<typeof createTrafficSimulation>; focus: { x: number; y: number } },
      'traffic' | 'focus'
    >,
    live: {
      x: number
      y: number
      dx: number
      dy: number
      speed: number
      length: number
      width: number
    }[],
  ) => traffic.step({ focus, dt: 1 / 30, live, busy: 1 })

  it('fills the streets with mixed vehicles that stay on their road and move', () => {
    const { traffic } = run(CROSSING, 20)
    assert.ok(traffic.vehicles.length > 10)
    assert.ok(new Set(traffic.vehicles.map(({ kind }) => kind)).size >= 4)
    assert.ok(traffic.vehicles.some(({ speed }) => speed > 4))
    for (const vehicle of traffic.vehicles) {
      if (vehicle.turning) continue
      const middle = roadPose(vehicle.road, vehicle.forward, vehicle.along)
      const off = Math.hypot(vehicle.x - middle.x, vehicle.y - middle.y)
      assert.ok(off <= vehicle.road.width / 2, `a ${vehicle.kind} left the road by ${off} m`)
      assert.ok(vehicle.dx * middle.dx + vehicle.dy * middle.dy > 0.8, 'faces where it is going')
    }
  })

  it('never drives against a one-way street', () => {
    const { traffic } = run(
      CROSSING.map((road) => ({ ...road, flags: ROAD_ONE_WAY })),
      15,
    )
    assert.ok(traffic.vehicles.length > 0)
    for (const { road, forward } of traffic.vehicles) assert.ok(!road.oneWay || forward)
  })

  it('stops behind a live bus that stands in its lane', () => {
    const roads: TileRoad[] = [
      {
        line: [
          [1000, 8000],
          [15000, 8000],
        ],
        kind: kindOf('residential'),
        flags: ROAD_ONE_WAY,
      },
    ]
    const road = roadsOf(networkOf(roads))[0]!
    const at = roadPose(road, true, road.length / 2, 0)
    const bus = { x: at.x, y: at.y, dx: at.dx, dy: at.dy, speed: 0, length: 12, width: road.width }
    const { traffic } = run(roads, 40, [bus])
    const inBus = traffic.vehicles.filter(
      ({ along, length }) => Math.abs(along - road.length / 2) < (length + 12) / 2 - 0.5,
    )
    assert.deepEqual(
      inBus.map(({ kind }) => kind),
      [],
    )
    assert.ok(
      traffic.vehicles.some(({ speed }) => speed < 0.3),
      'a queue forms behind the bus',
    )
  })

  it('stands still when time does, as for reduced motion', () => {
    const { traffic, focus } = run(CROSSING, 5)
    const before = traffic.vehicles.map(({ x, y }) => [x, y])
    traffic.step({ focus, dt: 0, live: [], busy: 1 })
    assert.deepEqual(
      traffic.vehicles.slice(0, before.length).map(({ x, y }) => [x, y]),
      before,
    )
  })
})

describe('streets outside the city data', () => {
  const polygon = (lon: number, lat: number, size: number, properties = {}) => ({
    properties,
    geometry: {
      type: 'Polygon' as const,
      coordinates: [
        [
          [lon, lat],
          [lon + size, lat],
          [lon + size, lat + size],
          [lon, lat + size],
          [lon, lat],
        ],
      ],
    },
  })
  const line = (coordinates: [number, number][], properties: Record<string, unknown>) => ({
    properties,
    geometry: { type: 'LineString' as const, coordinates },
  })

  it('builds tiles from the base map, once for each feature', () => {
    const home = polygon(77.3, 12.8, 0.0002)
    const tower = polygon(77.3005, 12.8, 0.0003, { height: 42 })
    const street = line(
      [
        [77.3, 12.799],
        [77.301, 12.799],
        [77.302, 12.799],
      ],
      {
        kind: 'major_road',
        kind_detail: 'primary',
        oneway: 'yes',
      },
    )
    const side = line(
      [
        [77.301, 12.799],
        [77.301, 12.8015],
      ],
      { kind_detail: 'residential' },
    )
    const tunnel = line(
      [
        [77.3, 12.8],
        [77.302, 12.8],
      ],
      { kind_detail: 'primary', is_tunnel: true },
    )
    const tiles = [
      ...tilesFromFeatures([home, tower, home], [street, side, street, tunnel]).values(),
    ]
    const buildings = tiles.flatMap((tile) => [...tile.heights])
    assert.equal(buildings.length, 2)
    assert.ok(buildings.includes(84), 'mapped heights are kept, in half metres')
    assert.ok(buildings.every((height) => height > 5))
    // The main street is cut where the side street joins it
    assert.equal(
      tiles.reduce((sum, tile) => sum + tile.roadClasses.length, 0),
      3,
    )
    const network = createRoadNetwork()
    tiles.forEach((tile, i) => network.add(i, 0, tile))
    assert.equal(roadsOf(network).filter((road: CityRoad) => road.oneWay).length, 2)
  })
})

describe('vehicles', () => {
  const sizeOf = (geometry: THREE.BufferGeometry) => {
    geometry.computeBoundingBox()
    return geometry.boundingBox!.getSize(new THREE.Vector3())
  }

  it('models every kind at its real size, standing on the road, with three levels of detail', () => {
    for (const kind of Object.keys(VEHICLES) as VehicleKind[]) {
      const triangles = ([0, 1, 2] as const).map((detail) => {
        const geometry = buildVehicleGeometry(kind, detail)
        const size = sizeOf(geometry)
        const { length, width } = VEHICLES[kind]
        assert.ok(Math.abs(size.y - length) < 0.35, `${kind} is ${size.y.toFixed(2)} m long`)
        // Mirrors and handlebars reach out a little, and are left out from afar
        assert.ok(size.x > width - 0.35 && size.x < width + 0.6, `${kind}: ${size.x.toFixed(2)} m`)
        assert.ok(Math.abs(geometry.boundingBox!.min.z) < 0.06, `${kind} touches the road`)
        const count = geometry.getIndex()?.count ?? geometry.getAttribute('position').count
        geometry.dispose()
        return count / 3
      })
      assert.ok(triangles[0]! > triangles[1]! && triangles[1]! > triangles[2]!, kind)
      assert.ok(triangles[0]! > 300, `${kind} is more than a box`)
      assert.ok(triangles[2]! < 1200, `${kind} is cheap from afar`)
    }
  })

  it('models a BMTC bus at 12 m', () => {
    const bus = buildBusGeometry()
    const size = sizeOf(bus)
    assert.ok(Math.abs(size.y - 12) < 0.5)
    assert.ok(size.x > 2.5 && size.x < 3.3)
    assert.ok(size.z > 2.8 && size.z < 3.5)
    bus.dispose()
  })

  it('draws a whole street with one mesh for each kind and level, and releases them', () => {
    const tracker = createThreeResourceTracker()
    const fleet = createVehicleFleet({ tracker, capacity: 40, compact: false })
    fleet.begin(new THREE.Vector3(0, 0, 10))
    for (let i = 0; i < 30; i++) {
      fleet.add({
        kind: i % 2 ? 'auto' : 'sedan',
        paint: 0xffffff,
        x: i * 8,
        y: 0,
        z: 0,
        dx: 0,
        dy: 1,
      })
    }
    fleet.end()
    const drawn = fleet.group.children.filter(
      (mesh): mesh is THREE.InstancedMesh => mesh instanceof THREE.InstancedMesh && mesh.count > 0,
    )
    assert.ok(drawn.length <= 7, `${drawn.length} draw calls`)
    fleet.dispose()
    tracker.disposeAll()
    assert.equal(fleet.group.parent, null)
  })
})

describe('live buses around a ride', () => {
  const bus = (id: string, lon: number) => ({ id, lat: 12.97, lon }) as Vehicle
  const motion = {
    poseAt: (id: string) =>
      ({ a: 77.59, b: 77.5905, c: 77.59051, far: 77.62 })[id] === undefined
        ? undefined
        : {
            lat: 12.97,
            lon: ({ a: 77.59, b: 77.5905, c: 77.59051, far: 77.62 } as Record<string, number>)[id]!,
            bearing: 0,
            speedMps: 0,
          },
  }
  const all = ['far', 'c', 'b', 'a', 'unknown'].map((id) => bus(id, 77.59))

  it('takes the nearest ones, never two at one spot nor the ridden bus itself', () => {
    const place = { lat: 12.97, lon: 77.59 }
    const ids = (except?: string) =>
      nearestBuses(all, motion, place, { radius: 450, most: 10, nowMs: 0, except }).map(
        ({ id }) => id,
      )
    assert.deepEqual(ids(), ['a', 'b'])
    assert.deepEqual(ids('a'), ['b'])
    assert.equal(nearestBuses(all, motion, place, { radius: 450, most: 1, nowMs: 0 }).length, 1)
  })
})

describe('Keeping a ride smooth', () => {
  it('softens a sharp screen to an ordinary one, and an ordinary one only a little', () => {
    assert.equal(softerPixelRatio(1), 0.8)
    assert.equal(softerPixelRatio(1.25), 1)
    assert.ok(Math.abs(softerPixelRatio(3) - 2.01) < 1e-9)
    assert.equal(softerPixelRatio(0.75), 0.75)
  })

  it('draws only the piers in sight, and only the nearest into the shadow map', () => {
    const leg = new THREE.Group()
    const block = new THREE.Group()
    block.position.set(0, 50, 0)
    leg.add(block)
    const piers = new THREE.InstancedMesh(
      new THREE.BoxGeometry(),
      new THREE.MeshBasicMaterial(),
      400,
    )
    for (let i = 0; i < 400; i++)
      piers.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * 50, 0, 7))
    block.add(piers)
    const culling = createLinesideCulling(leg, new Set())
    const places = () => {
      const at = new THREE.Matrix4()
      return Array.from({ length: piers.count }, (_, i) => {
        piers.getMatrixAt(i, at)
        return at.elements[12]!
      })
    }
    const shadowCasters = () => {
      const draw = [null, null, null, null, null, null, null] as unknown
      piers.onBeforeShadow(...(draw as Parameters<typeof piers.onBeforeShadow>))
      const count = piers.count
      piers.onAfterShadow(...(draw as Parameters<typeof piers.onAfterShadow>))
      return count
    }

    culling.update(10_000, 50)
    assert.equal(piers.count, 119)
    assert.ok(places().every((x) => Math.abs(x - 10_000) < 3_000))
    assert.equal(shadowCasters(), 11)
    assert.ok(
      places()
        .slice(0, 11)
        .every((x) => Math.abs(x - 10_000) < 300),
    )
    // The other end of the line, then back: no pier may be lost on the way
    culling.update(0, 50)
    assert.equal(piers.count, 60)
    culling.update(10_000, 50)
    assert.equal(piers.count, 119)
    assert.equal(new Set(places()).size, 119)
  })
})

describe('Background shader compiling', () => {
  const setup = () => {
    const scene = new THREE.Scene()
    const material = new THREE.MeshBasicMaterial()
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material)
    scene.add(mesh)
    let isReady = false
    let compiled = 0
    const drawn: boolean[] = []
    const renderer = {
      compile: () => {
        compiled++
        return new Set<THREE.Material>()
      },
      properties: { get: () => ({ currentProgram: { isReady: () => isReady } }) },
      render: () => {
        drawn.push(mesh.visible)
      },
    } as unknown as Parameters<ReturnType<typeof createShaderGate>['render']>[0]
    const finish = () => {
      isReady = true
    }
    return { scene, mesh, renderer, drawn, finish, compiled: () => compiled }
  }

  it('leaves an object out until its shader is ready, then keeps drawing it', () => {
    const { scene, mesh, renderer, drawn, finish, compiled } = setup()
    const gate = createShaderGate(() => 0)
    const camera = new THREE.Camera()
    gate.render(renderer, scene, camera)
    assert.equal(mesh.visible, true, 'only hidden while drawing')
    gate.render(renderer, scene, camera)
    finish()
    gate.render(renderer, scene, camera)
    gate.render(renderer, scene, camera)
    assert.deepEqual(drawn, [false, false, true, true])
    assert.equal(compiled(), 1)
  })

  it('draws it anyway when the browser never reports back', () => {
    const { scene, renderer, drawn } = setup()
    let time = 0
    const gate = createShaderGate(() => time)
    gate.render(renderer, scene, new THREE.Camera())
    time = 5_000
    gate.render(renderer, scene, new THREE.Camera())
    assert.deepEqual(drawn, [false, true])
  })
})
