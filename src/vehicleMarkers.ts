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

export function serviceTypeFor(vehicle: Vehicle, route?: Route): ServiceType {
  const routeNumber = route?.number.trim() ?? ''
  const serviceText = `${vehicle.routeId} ${vehicle.tripId} ${routeNumber} ${route?.name ?? ''}`

  if (/\b(?:airport|kia|vayu)\b/i.test(serviceText)) return 'airport'
  if (/\bksrtc\b/i.test(serviceText)) return 'ksrtc'
  if (/\bvajra\b/i.test(serviceText) || /^v[-\s]?\d/i.test(routeNumber)) return 'vajra'
  if (/\b(?:electric|ev)\b/i.test(serviceText)) return 'electric'
  return 'ordinary'
}

export function vehicleMarker(vehicle: Vehicle, route?: Route): VehicleMarker {
  const service = serviceTypeFor(vehicle, route)
  if (service === 'ksrtc') return 'bus-ksrtc'
  if (service === 'vajra') return 'bus-vajra'
  if (service === 'airport') return 'bus-purple'
  return 'bus-blue'
}
