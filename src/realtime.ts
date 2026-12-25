import { forEachInSlices } from './core/main-thread.ts'
import type { Vehicle } from './types'

const FEED_URL = 'https://maps.reclaim.city/bengaluru/rt/vehicle_positions.pb'

type Field = { number: number; wire: number; value: number | Uint8Array }

function varint(bytes: Uint8Array, start: number): [number, number] {
  let value = 0
  let shift = 0
  let offset = start
  while (offset < bytes.length) {
    const byte = bytes[offset++]!
    value += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) return [value, offset]
    shift += 7
    if (shift > 49) throw new Error('Invalid protobuf varint')
  }
  throw new Error('Unexpected end of protobuf message')
}

function fields(bytes: Uint8Array): Field[] {
  const result: Field[] = []
  let offset = 0
  while (offset < bytes.length) {
    const [key, afterKey] = varint(bytes, offset)
    offset = afterKey
    const number = Math.floor(key / 8)
    const wire = key & 7
    if (wire === 0) {
      const [value, next] = varint(bytes, offset)
      result.push({ number, wire, value })
      offset = next
    } else if (wire === 2) {
      const [length, next] = varint(bytes, offset)
      const end = next + length
      if (end > bytes.length) throw new Error('Invalid protobuf field length')
      result.push({ number, wire, value: bytes.subarray(next, end) })
      offset = end
    } else if (wire === 1) {
      if (offset + 8 > bytes.length) throw new Error('Invalid fixed64 field')
      result.push({ number, wire, value: bytes.subarray(offset, offset + 8) })
      offset += 8
    } else if (wire === 5) {
      if (offset + 4 > bytes.length) throw new Error('Invalid fixed32 field')
      result.push({ number, wire, value: bytes.subarray(offset, offset + 4) })
      offset += 4
    } else {
      throw new Error('Unsupported protobuf wire type')
    }
  }
  return result
}

const textDecoder = new TextDecoder()

function stringField(field: Field | undefined): string {
  if (!(field?.value instanceof Uint8Array)) return ''
  return textDecoder.decode(field.value)
}

function fixed32(field: Field | undefined): number | undefined {
  if (!(field?.value instanceof Uint8Array) || field.value.length < 4) return undefined
  return new DataView(field.value.buffer, field.value.byteOffset, 4).getFloat32(0, true)
}

function parseVehicle(
  message: Uint8Array,
  entityId: string,
  feedTimestamp: number,
): Vehicle | undefined {
  const messageFields = fields(message)
  const trip = messageFields.find((field) => field.number === 1 && field.wire === 2)
  const position = messageFields.find((field) => field.number === 2 && field.wire === 2)
  if (!(trip?.value instanceof Uint8Array) || !(position?.value instanceof Uint8Array))
    return undefined

  const tripFields = fields(trip.value)
  const positionFields = fields(position.value)
  const lat = fixed32(positionFields.find((field) => field.number === 1 && field.wire === 5))
  const lon = fixed32(positionFields.find((field) => field.number === 2 && field.wire === 5))
  if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return undefined

  const timestampField = messageFields.find((field) => field.number === 6 && field.wire === 0)
  const bearing = fixed32(positionFields.find((field) => field.number === 3 && field.wire === 5))
  const reportedSpeed = fixed32(
    positionFields.find((field) => field.number === 5 && field.wire === 5),
  )
  return {
    id: entityId,
    tripId: stringField(tripFields.find((field) => field.number === 1 && field.wire === 2)),
    routeId: stringField(tripFields.find((field) => field.number === 5 && field.wire === 2)),
    lat,
    lon,
    bearing,
    speed:
      reportedSpeed !== undefined && reportedSpeed >= 0 && reportedSpeed <= 45
        ? reportedSpeed
        : undefined,
    timestamp: typeof timestampField?.value === 'number' ? timestampField.value : feedTimestamp,
  }
}

type VehiclePositions = { vehicles: Vehicle[]; timestamp: number }

function readFeedField(field: Field, feed: VehiclePositions): void {
  if (!(field.value instanceof Uint8Array)) return
  if (field.number === 1) {
    const headerTimestamp = fields(field.value).find((part) => part.number === 3 && part.wire === 0)
    if (typeof headerTimestamp?.value === 'number') feed.timestamp = headerTimestamp.value
  }
  if (field.number === 2) {
    const entityFields = fields(field.value)
    const entityId = stringField(entityFields.find((part) => part.number === 1 && part.wire === 2))
    const position = entityFields.find((part) => part.number === 4 && part.wire === 2)
    if (position?.value instanceof Uint8Array) {
      const vehicle = parseVehicle(position.value, entityId, feed.timestamp)
      if (vehicle) feed.vehicles.push(vehicle)
    }
  }
}

export function decodeVehiclePositions(bytes: Uint8Array): VehiclePositions {
  const feed: VehiclePositions = { vehicles: [], timestamp: 0 }
  for (const field of fields(bytes)) readFeedField(field, feed)
  return feed
}

/** The same, for a feed of thousands of buses, without holding up the page. */
export async function decodeVehiclePositionsInSlices(bytes: Uint8Array): Promise<VehiclePositions> {
  const feed: VehiclePositions = { vehicles: [], timestamp: 0 }
  await forEachInSlices(fields(bytes), (field) => readFeedField(field, feed))
  return feed
}

export async function fetchVehicles(signal?: AbortSignal): Promise<VehiclePositions> {
  const response = await fetch(FEED_URL, { cache: 'no-store', signal })
  if (!response.ok) throw new Error(`Live feed returned ${response.status}`)
  const result = await decodeVehiclePositionsInSlices(new Uint8Array(await response.arrayBuffer()))
  if (!result.timestamp) throw new Error('Live feed did not include a timestamp')
  return result
}
