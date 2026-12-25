import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { decodeVehiclePositions } from '../../src/realtime.ts'
import { closestPattern, nextStopAlongRoute } from '../../src/routeProgress.ts'
import { serviceTypeFor, vehicleMarker } from '../../src/vehicleMarkers.ts'
import {
  buildStopPlaces,
  commonBmtcRouteIds,
  distanceMeters,
  filterBmtcRoutes,
  filterBmtcStops,
  matchDirectBmtcJourneys,
  matchNearbyBmtcJourneys,
  matchOneChangeBmtcJourneys,
  routeDirection,
  vehiclesAtTime,
  walkableStops,
} from '../../src/features/bmtc/bmtc-helpers.ts'
import { formatIstTime, istDayStart } from '../../src/core/time.ts'
import { isTransportMode } from '../../src/core/transport-mode.ts'
import type { Pattern, Route, Stop, Vehicle } from '../../src/types.ts'

function encodeVarint(value: number): number[] {
  const bytes: number[] = []
  let v = value >>> 0
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  bytes.push(v)
  return bytes
}

function encodeVarint64(value: number): number[] {
  const bytes: number[] = []
  let v = BigInt(value)
  while (v >= 0x80n) {
    bytes.push(Number(v & 0x7fn) | 0x80)
    v >>= 7n
  }
  bytes.push(Number(v))
  return bytes
}

function fieldBytes(fieldNumber: number, data: number[]): number[] {
  return [...encodeVarint((fieldNumber << 3) | 2), ...encodeVarint(data.length), ...data]
}

function fieldVarint(fieldNumber: number, value: number): number[] {
  return [...encodeVarint((fieldNumber << 3) | 0), ...encodeVarint64(value)]
}

function fieldFixed32(fieldNumber: number, value: number): number[] {
  const buffer = new ArrayBuffer(4)
  new DataView(buffer).setFloat32(0, value, true)
  return [...encodeVarint((fieldNumber << 3) | 5), ...new Uint8Array(buffer)]
}

function fieldString(fieldNumber: number, text: string): number[] {
  return fieldBytes(fieldNumber, [...new TextEncoder().encode(text)])
}

function buildFeedMessage(params: {
  timestamp: number
  entityId: string
  tripId: string
  routeId: string
  lat: number
  lon: number
  bearing?: number
  speed?: number
}): Uint8Array {
  const header = [
    ...fieldString(1, '2.0'),
    ...fieldVarint(3, params.timestamp),
  ]
  const trip = [
    ...fieldString(1, params.tripId),
    ...fieldString(5, params.routeId),
  ]
  const position = [
    ...fieldFixed32(1, params.lat),
    ...fieldFixed32(2, params.lon),
    ...(params.bearing === undefined ? [] : fieldFixed32(3, params.bearing)),
    ...(params.speed === undefined ? [] : fieldFixed32(5, params.speed)),
  ]
  const vehicle = [
    ...fieldBytes(1, trip),
    ...fieldBytes(2, position),
    ...fieldVarint(6, params.timestamp),
  ]
  const entity = [
    ...fieldString(1, params.entityId),
    ...fieldBytes(4, vehicle),
  ]
  return new Uint8Array([...fieldBytes(1, header), ...fieldBytes(2, entity)])
}

describe('BMTC realtime protobuf decoder', () => {
  it('decodes header timestamp and vehicle position payload', () => {
    const timestamp = 1_766_400_000
    const bytes = buildFeedMessage({
      timestamp,
      entityId: 'KA01FA1234',
      tripId: 'trip-1',
      routeId: 'BMTC:route-1',
      lat: 12.9716,
      lon: 77.5946,
      bearing: 90,
      speed: 11.5,
    })
    const decoded = decodeVehiclePositions(bytes)
    assert.equal(decoded.timestamp, timestamp)
    assert.equal(decoded.vehicles.length, 1)
    const vehicle = decoded.vehicles[0]!
    assert.equal(vehicle.id, 'KA01FA1234')
    assert.equal(vehicle.tripId, 'trip-1')
    assert.equal(vehicle.routeId, 'BMTC:route-1')
    assert.ok(Math.abs(vehicle.lat - 12.9716) < 1e-4)
    assert.ok(Math.abs(vehicle.lon - 77.5946) < 1e-4)
    assert.equal(vehicle.bearing, 90)
    assert.ok(vehicle.speed !== undefined && Math.abs(vehicle.speed - 11.5) < 1e-4)
  })

  it('drops unrealistic speed readings above 45 m/s and rejects truncated messages', () => {
    const bytes = buildFeedMessage({
      timestamp: 1_766_400_000,
      entityId: 'v2',
      tripId: 't2',
      routeId: 'r2',
      lat: 12.97,
      lon: 77.59,
      speed: 120,
    })
    const decoded = decodeVehiclePositions(bytes)
    assert.equal(decoded.vehicles[0]?.speed, undefined)
    assert.throws(() => decodeVehiclePositions(bytes.subarray(0, 4)))
  })
})

describe('BMTC service classification and markers', () => {
  const baseVehicle: Vehicle = {
    id: 'bus-1',
    routeId: 'r1',
    tripId: 't1',
    lat: 12.97,
    lon: 77.59,
    timestamp: 1_766_400_000,
  }

  it('classifies service types and icons consistently', () => {
    const makeRoute = (number: string, name = ''): Route => ({
      id: 'r1',
      number,
      name,
      color: '158263',
      patternCount: 1,
      patternBucket: 0,
    })
    assert.equal(serviceTypeFor(baseVehicle, makeRoute('335E')), 'ordinary')
    assert.equal(vehicleMarker(baseVehicle, makeRoute('335E')), 'bus-blue')

    assert.equal(serviceTypeFor(baseVehicle, makeRoute('V-335E', 'Vajra')), 'vajra')
    assert.equal(vehicleMarker(baseVehicle, makeRoute('V-335E', 'Vajra')), 'bus-vajra')

    assert.equal(serviceTypeFor(baseVehicle, makeRoute('KIA-9', 'Airport')), 'airport')
    assert.equal(vehicleMarker(baseVehicle, makeRoute('KIA-9', 'Airport')), 'bus-purple')

    assert.equal(serviceTypeFor(baseVehicle, makeRoute('E-1', 'Electric')), 'electric')
    assert.equal(serviceTypeFor(baseVehicle, makeRoute('KSRTC-1', 'KSRTC')), 'ksrtc')
    assert.equal(vehicleMarker(baseVehicle, makeRoute('KSRTC-1', 'KSRTC')), 'bus-ksrtc')
  })
})

describe('BMTC route progress matching', () => {
  const stops = new Map<string, Stop>([
    ['s1', { id: 's1', name: 'Stop 1', lat: 12.97, lon: 77.58, routes: ['r1'] }],
    ['s2', { id: 's2', name: 'Stop 2', lat: 12.97, lon: 77.59, routes: ['r1'] }],
    ['s3', { id: 's3', name: 'Stop 3', lat: 12.97, lon: 77.60, routes: ['r1'] }],
  ])
  const forward: Pattern = {
    id: 'p-fwd',
    routeId: 'r1',
    direction: '0',
    headsign: 'Stop 3',
    shapeId: 'sh1',
    stopIds: ['s1', 's2', 's3'],
  }
  const reverse: Pattern = {
    id: 'p-rev',
    routeId: 'r1',
    direction: '1',
    headsign: 'Stop 1',
    shapeId: 'sh2',
    stopIds: ['s3', 's2', 's1'],
  }

  it('selects closest pattern using position and bearing and identifies next stop', () => {
    const vehicle: Vehicle = {
      id: 'v1',
      routeId: 'r1',
      tripId: 't1',
      lat: 12.97,
      lon: 77.585,
      bearing: 90,
      timestamp: 1_766_400_000,
    }
    const matched = closestPattern([forward, reverse], stops, vehicle)
    assert.equal(matched?.id, 'p-fwd')

    const next = nextStopAlongRoute(
      forward,
      [
        [77.58, 12.97],
        [77.59, 12.97],
        [77.60, 12.97],
      ],
      stops,
      vehicle,
    )
    assert.equal(next?.stop.id, 's2')
    assert.ok(next !== undefined && next.distance > 400 && next.distance < 700)
  })
})

describe('BMTC direct journeys between places with several stop records', () => {
  const route: Route = { id: 'r1', number: '500D', name: 'Hebbala - Silk Board', color: '158263', patternCount: 2, patternBucket: 0 }
  const routeMap = new Map([[route.id, route]])
  const stops: Stop[] = [
    { id: 'heb-south', name: 'Hebbala', lat: 13.0385, lon: 77.5893, routes: ['r1'] },
    { id: 'heb-north', name: 'Hebbala', lat: 13.0392, lon: 77.5895, routes: ['r1'] },
    { id: 'silk-in', name: 'Central Silk Board', lat: 12.9167, lon: 77.6214, routes: ['r1'] },
    { id: 'silk-out', name: 'Central Silk Board', lat: 12.9169, lon: 77.6214, routes: ['r1'] },
    { id: 'silk-platform', name: 'Central Silk Board - Platform 1A', lat: 12.9178, lon: 77.6235, routes: [] },
    { id: 'far-hebbala', name: 'Hebbala', lat: 12.8, lon: 77.4, routes: [] },
  ]
  const patterns: Pattern[] = [
    { id: 'south', routeId: 'r1', direction: '0', headsign: 'Silk Board', shapeId: 'a', stopIds: ['heb-south', 'mid', 'silk-in'] },
    { id: 'north', routeId: 'r1', direction: '1', headsign: 'Hebbala', shapeId: 'b', stopIds: ['silk-out', 'mid', 'heb-north'] },
  ]
  const { places, placeByStopId } = buildStopPlaces(stops)
  const search = (fromId: string, toId: string) => {
    const from = placeByStopId.get(fromId)!.members
    const to = placeByStopId.get(toId)!.members
    const ids = (group: Stop[]) => new Set(group.map((stop) => stop.id))
    return matchDirectBmtcJourneys(patterns, commonBmtcRouteIds(from, to), ids(from), ids(to), routeMap)
  }

  it('groups road sides and platforms, but not distant namesakes', () => {
    const membersOf = (id: string) => placeByStopId.get(id)!.members.map((stop) => stop.id)
    assert.equal(places.length, 3)
    assert.deepEqual(membersOf('heb-south'), ['heb-south', 'heb-north'])
    assert.deepEqual(membersOf('silk-platform'), ['silk-in', 'silk-out', 'silk-platform'])
    assert.deepEqual(membersOf('far-hebbala'), ['far-hebbala'])
  })

  it('puts the single stop at the centre of the sides buses use, and tells namesakes apart', () => {
    const hebbala = placeByStopId.get('heb-north')!
    assert.ok(Math.abs(hebbala.lat - 13.03885) < 1e-6 && Math.abs(hebbala.lon - 77.5894) < 1e-6)
    assert.deepEqual(hebbala.routes, ['r1'])
    assert.equal(hebbala.near, 'Central Silk Board')
    const silk = placeByStopId.get('silk-platform')!
    assert.equal(silk.name, 'Central Silk Board')
    assert.ok(Math.abs(silk.lat - 12.9168) < 1e-6, 'unused platforms do not move the marker')
    assert.equal(silk.near, undefined)
  })

  it('joins spelling variants, and stops linked by one in between', () => {
    const variant = (id: string, name: string, lat: number): Stop => ({ id, name, lat, lon: 77.6, routes: [id] })
    const merged = buildStopPlaces([
      variant('a', '9th Block Jayanagara', 12.9),
      variant('b', 'CS-9th block  Jayanagara', 12.908),
      variant('c', '9th Block Jayanagara', 12.904),
    ]).places
    assert.equal(merged.length, 1)
    assert.equal(merged[0]!.name, '9th Block Jayanagara')
    assert.deepEqual([...merged[0]!.routes].sort(), ['a', 'b', 'c'])
  })

  it('finds the bus whichever side of the road or platform is picked, in the right direction', () => {
    for (const from of ['heb-south', 'heb-north']) {
      for (const to of ['silk-in', 'silk-out', 'silk-platform']) {
        assert.deepEqual(search(from, to).map((j) => [j.pattern.id, j.stopCount]), [['south', 2]])
        assert.deepEqual(search(to, from).map((j) => [j.pattern.id, j.stopCount]), [['north', 2]])
      }
    }
  })

  it('offers a bus from a stop within walking distance, but not one further away', () => {
    const near: Stop = { id: 'near', name: 'Canara Bank', lat: 13.0357, lon: 77.5891, routes: [] }
    const far: Stop = { id: 'far', name: 'Far Layout', lat: 13.06, lon: 77.5891, routes: [] }
    const all = [...stops, near, far]
    const silk = walkableStops([stops[2]!], all)
    const fromNear = matchNearbyBmtcJourneys(patterns, walkableStops([near], all), silk, 13_000, routeMap)
    assert.deepEqual(fromNear.map((j) => [j.pattern.id, j.walk?.boardStopId, j.walk?.alightStopId]), [['south', 'heb-south', 'silk-in']])
    assert.ok(fromNear[0]!.walk!.boardMeters > 250 && fromNear[0]!.walk!.boardMeters < 400)
    assert.equal(fromNear[0]!.walk!.alightMeters, 0)
    assert.equal(matchNearbyBmtcJourneys(patterns, walkableStops([far], all), silk, 13_000, routeMap).length, 0)
    // Walking further than the trip itself is never suggested.
    assert.equal(matchNearbyBmtcJourneys(patterns, walkableStops([near], all), silk, 200, routeMap).length, 0)
  })

  it('still reports nothing when no bus connects the places', () => {
    assert.equal(search('far-hebbala', 'silk-in').length, 0)
  })
})

describe('BMTC journeys with one change of bus', () => {
  const makeRoute = (id: string): Route => ({ id, number: id, name: id, color: '158263', patternCount: 1, patternBucket: 0 })
  const makeStop = (id: string, name: string, lat: number): Stop => ({ id, name, lat, lon: 77.6, routes: [] })
  const makePattern = (id: string, stopIds: string[]): Pattern => ({ id: `p-${id}`, routeId: id, direction: '0', headsign: '', shapeId: '', stopIds })
  const stopMap = new Map(
    [
      makeStop('a', 'Start', 13.0),
      makeStop('hub-1', 'Hub', 12.95),
      makeStop('hub-2', 'Hub - Platform 2', 12.951),
      makeStop('far-hub', 'Hub', 12.8),
      makeStop('x', 'Between', 12.92),
      makeStop('b', 'End', 12.9),
    ].map((stop) => [stop.id, stop]),
  )
  const routeMap = new Map(['R1', 'R2', 'R3'].map((id) => [id, makeRoute(id)]))
  const search = (patterns: Pattern[]) =>
    matchOneChangeBmtcJourneys(patterns, new Map([['a', 0]]), new Map([['b', 0]]), 11_000, routeMap, stopMap)

  it('joins two buses at one place, even across platforms', () => {
    const [trip, ...rest] = search([makePattern('R1', ['a', 'hub-1']), makePattern('R2', ['hub-2', 'x', 'b'])])
    assert.equal(rest.length, 0)
    assert.deepEqual(trip!.map((leg) => [leg.route.id, leg.walk?.boardStopId, leg.walk?.alightStopId, leg.stopCount]), [
      ['R1', 'a', 'hub-1', 1],
      ['R2', 'hub-2', 'b', 2],
    ])
    assert.ok(trip![1].walk!.boardMeters > 100 && trip![1].walk!.boardMeters < 125)
  })

  it('rejects wrong directions, distant namesakes and changing onto the same route', () => {
    assert.equal(search([makePattern('R1', ['hub-1', 'a']), makePattern('R2', ['hub-1', 'b'])]).length, 0)
    assert.equal(search([makePattern('R1', ['a', 'hub-1']), makePattern('R2', ['b', 'hub-1'])]).length, 0)
    assert.equal(search([makePattern('R1', ['a', 'hub-1']), makePattern('R2', ['far-hub', 'b'])]).length, 0)
    assert.equal(search([makePattern('R1', ['a', 'hub-1']), makePattern('R1', ['hub-1', 'b'])]).length, 0)
  })

  it('puts trips on live buses first, even when they take more stops', () => {
    const patterns = [
      makePattern('R1', ['a', 'hub-1']),
      makePattern('R2', ['hub-1', 'x', 'b']),
      makePattern('R3', ['hub-1', 'b']),
    ]
    const plan = (live: string[], limit?: number) =>
      matchOneChangeBmtcJourneys(patterns, new Map([['a', 0]]), new Map([['b', 0]]), 11_000, routeMap, stopMap, new Set(live), limit)
        .map((legs) => legs[1].route.id)
    assert.deepEqual(plan(['R1', 'R2']), ['R2', 'R3'])
    assert.deepEqual(plan(['R1', 'R2'], 1), ['R2'], 'the live trip survives the cut')
    assert.deepEqual(plan([]), ['R3', 'R2'])

    const direct = [makePattern('R1', ['a', 'b']), makePattern('R2', ['a', 'x', 'b'])]
    const ids = new Set(['R1', 'R2'])
    const numbers = (trips: { route: Route }[]) => trips.map((trip) => trip.route.id)
    assert.deepEqual(numbers(matchDirectBmtcJourneys(direct, ids, new Set(['a']), new Set(['b']), routeMap, new Set(['R2']), 1)), ['R2'])
    assert.deepEqual(numbers(matchDirectBmtcJourneys(direct, ids, new Set(['a']), new Set(['b']), routeMap)), ['R1', 'R2'])
    assert.deepEqual(
      numbers(matchNearbyBmtcJourneys(direct, new Map([['a', 50]]), new Map([['b', 0]]), 11_000, routeMap, new Set(['R2']), 1)),
      ['R2'],
    )
  })

  it('lists the trip with fewer stops first', () => {
    const trips = search([
      makePattern('R1', ['a', 'hub-1']),
      makePattern('R2', ['hub-1', 'x', 'b']),
      makePattern('R3', ['hub-1', 'b']),
    ])
    assert.deepEqual(trips.map((legs) => legs[1].route.id), ['R3', 'R2'])
  })
})

describe('BMTC extracted helpers and shared core contracts', () => {
  it('filters routes/stops, matches direct journeys, and interpolates playback snapshots', () => {
    const routes: Route[] = [
      { id: 'r1', number: '335E', name: 'Majestic - Kadugodi', color: '158263', patternCount: 1, patternBucket: 0 },
      { id: 'r2', number: '500D', name: 'Hebbal - Silk Board', color: '158263', patternCount: 1, patternBucket: 1 },
    ]
    const stops: Stop[] = [
      { id: 's1', name: 'Majestic', lat: 12.976, lon: 77.571, routes: ['r1'] },
      { id: 's2', name: 'Indiranagar', lat: 12.978, lon: 77.64, routes: ['r1'] },
    ]
    assert.equal(filterBmtcRoutes(routes, ' 335e ')[0]?.id, 'r1')
    assert.equal(filterBmtcStops(stops, 'indira')[0]?.id, 's2')

    const named = (name: string, routeCount: number): Stop => ({
      id: name, name, lat: 12.9, lon: 77.6, routes: Array.from({ length: routeCount }, (_, i) => `${i}`),
    })
    const search = (query: string) =>
      filterBmtcStops(
        [named('Airtel Office Koramangala', 2), named('Koramangala', 4), named('Koramangala 1st Block', 78), named('White field Bus Stand', 51)],
        query,
      ).map((stop) => stop.name)
    assert.deepEqual(search('koramangala'), ['Koramangala 1st Block', 'Koramangala', 'Airtel Office Koramangala'])
    assert.deepEqual(search('Whitefield'), ['White field Bus Stand'])
    assert.deepEqual(search('1st block koramangala'), ['Koramangala 1st Block'])

    const routeMap = new Map(routes.map((r) => [r.id, r]))
    const stopMap = new Map(stops.map((s) => [s.id, s]))
    const patterns: Pattern[] = [
      { id: 'p1', routeId: 'r1', direction: '0', headsign: 'Kadugodi', shapeId: 'sh1', stopIds: ['s1', 's2'] },
    ]
    assert.equal(routeDirection(patterns[0]!, stopMap), 'Majestic → Kadugodi')

    const journeys = matchDirectBmtcJourneys(patterns, new Set(['r1']), new Set(['s1']), new Set(['s2']), routeMap)
    assert.equal(journeys.length, 1)
    assert.equal(journeys[0]?.stopCount, 1)
    assert.equal(matchDirectBmtcJourneys(patterns, new Set(['r1']), new Set(['s2']), new Set(['s1']), routeMap).length, 0)

    assert.ok(distanceMeters(12.976, 77.571, 12.978, 77.64) > 7_000)

    const interpolated = vehiclesAtTime(
      [
        { timestamp: 1_000_000, vehicles: [{ id: 'v1', routeId: 'r1', tripId: 't1', lat: 12.9, lon: 77.5, timestamp: 1000 }] },
        { timestamp: 1_010_000, vehicles: [{ id: 'v1', routeId: 'r1', tripId: 't1', lat: 13.0, lon: 77.6, timestamp: 1010 }] },
      ],
      1_005_000,
    )
    assert.equal(interpolated.length, 1)
    assert.ok(Math.abs(interpolated[0]!.lat - 12.95) < 1e-6)
    assert.equal(isTransportMode('bmtc'), true)
    assert.equal(isTransportMode('metro'), true)
    assert.equal(isTransportMode('train'), false)

    const ts = Date.UTC(2026, 11, 22, 12, 0, 0)
    assert.equal(formatIstTime(ts), '17:30')
    assert.ok(istDayStart(ts) < ts)
  })
})
