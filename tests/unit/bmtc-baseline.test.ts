import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { decodeVehiclePositions } from '../../src/realtime.ts'
import { closestPattern, nextStopAlongRoute } from '../../src/routeProgress.ts'
import { serviceTypeFor, vehicleMarker } from '../../src/vehicleMarkers.ts'
import {
  distanceMeters,
  filterBmtcRoutes,
  filterBmtcStops,
  matchDirectBmtcJourneys,
  routeDirection,
  vehiclesAtTime,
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

    const routeMap = new Map(routes.map((r) => [r.id, r]))
    const stopMap = new Map(stops.map((s) => [s.id, s]))
    const patterns: Pattern[] = [
      { id: 'p1', routeId: 'r1', direction: '0', headsign: 'Kadugodi', shapeId: 'sh1', stopIds: ['s1', 's2'] },
    ]
    assert.equal(routeDirection(patterns[0]!, stopMap), 'Majestic → Kadugodi')

    const journeys = matchDirectBmtcJourneys(patterns, new Set(['r1']), 's1', 's2', routeMap)
    assert.equal(journeys.length, 1)
    assert.equal(journeys[0]?.stopCount, 1)
    assert.equal(matchDirectBmtcJourneys(patterns, new Set(['r1']), 's2', 's1', routeMap).length, 0)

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
