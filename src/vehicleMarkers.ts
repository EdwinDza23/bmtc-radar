import type { Route, Vehicle } from './types'

export type VehicleMarker = 'bus-blue' | 'bus-vajra' | 'bus-purple' | 'bus-ksrtc'
export type ServiceType = 'ordinary' | 'vajra' | 'airport' | 'electric' | 'ksrtc'

export const serviceTypes: { id: ServiceType; label: string }[] = [
  { id: 'ordinary', label: 'BMTC' },
  { id: 'vajra', label: 'Vajra' },
  { id: 'airport', label: 'Vayu Vajra' },
  { id: 'electric', label: 'Electric' },
  { id: 'ksrtc', label: 'KSRTC' },
]

function findServiceType(vehicle: Vehicle, route?: Route): ServiceType {
  const routeNumber = route?.number.trim() ?? ''
  const serviceText = `${vehicle.routeId} ${vehicle.tripId} ${routeNumber} ${route?.name ?? ''}`

  if (/\b(?:airport|kia|vayu)\b/i.test(serviceText)) return 'airport'
  if (/\bksrtc\b/i.test(serviceText)) return 'ksrtc'
  if (/\bvajra\b/i.test(serviceText) || /^v[-\s]?\d/i.test(routeNumber)) return 'vajra'
  if (/\b(?:electric|ev)\b/i.test(serviceText)) return 'electric'
  return 'ordinary'
}

/** The map asks for every bus several times a second, and the answer only depends on the report. */
const knownServiceTypes = new WeakMap<Vehicle, { route?: Route; service: ServiceType }>()

export function serviceTypeFor(vehicle: Vehicle, route?: Route): ServiceType {
  const known = knownServiceTypes.get(vehicle)
  if (known && known.route === route) return known.service
  const service = findServiceType(vehicle, route)
  knownServiceTypes.set(vehicle, { route, service })
  return service
}

export function vehicleMarker(vehicle: Vehicle, route?: Route): VehicleMarker {
  const service = serviceTypeFor(vehicle, route)
  if (service === 'ksrtc') return 'bus-ksrtc'
  if (service === 'vajra') return 'bus-vajra'
  if (service === 'airport') return 'bus-purple'
  return 'bus-blue'
}
