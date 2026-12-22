import type { TransportMode } from './transport-mode.ts'

export type RideCamera = 'chase' | 'front' | 'orbit'

export type JourneyViewMode = 'FOLLOW' | 'RIDE_3D'

export type TrackingSource = 'LIVE' | 'SCHEDULED' | 'ESTIMATED' | 'UNAVAILABLE'

export type TrackingStatus = 'UPCOMING' | 'IN_PROGRESS' | 'AT_STATION' | 'COMPLETED'

export type TrackingPoint = {
  lat: number
  lon: number
  bearing?: number
  speedKmh?: number
}

export type JourneyTrackingState = {
  mode: TransportMode
  journeyId: string
  tripId?: string
  position?: TrackingPoint
  currentStopId?: string
  nextStopId?: string
  nextStopDistanceMeters?: number
  progressPercentage?: number
  trackingSource: TrackingSource
  status: TrackingStatus
  updatedAtMs: number
}

export function geoDistanceMeters(
  a: Pick<TrackingPoint, 'lat' | 'lon'>,
  b: Pick<TrackingPoint, 'lat' | 'lon'>,
): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const dLat = radians(b.lat - a.lat)
  const dLon = radians(b.lon - a.lon)
  const q =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q))
}

export function geoBearingBetween(
  a: Pick<TrackingPoint, 'lat' | 'lon'>,
  b: Pick<TrackingPoint, 'lat' | 'lon'>,
): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const lat1 = radians(a.lat)
  const lat2 = radians(b.lat)
  const dLon = radians(b.lon - a.lon)
  const y = Math.sin(dLon) * Math.cos(lat2)
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

export function shortestAngleDelta(degrees: number): number {
  return (((degrees % 360) + 540) % 360) - 180
}

export function advanceGeoPosition(
  lat: number,
  lon: number,
  bearing: number,
  distanceMeters: number,
): { lat: number; lon: number } {
  if (distanceMeters === 0) return { lat, lon }
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const toDegrees = (angle: number) => (angle * 180) / Math.PI
  const angularDistance = distanceMeters / 6_371_000
  const heading = radians(bearing)
  const latitude = radians(lat)
  const longitude = radians(lon)
  const nextLatitude = Math.asin(
    Math.sin(latitude) * Math.cos(angularDistance) +
      Math.cos(latitude) * Math.sin(angularDistance) * Math.cos(heading),
  )
  const nextLongitude =
    longitude +
    Math.atan2(
      Math.sin(heading) * Math.sin(angularDistance) * Math.cos(latitude),
      Math.cos(angularDistance) - Math.sin(latitude) * Math.sin(nextLatitude),
    )
  return {
    lat: toDegrees(nextLatitude),
    lon: ((toDegrees(nextLongitude) + 540) % 360) - 180,
  }
}

export type RideCameraTarget = {
  center: [number, number]
  zoom: number
  bearing: number
  pitch: number
}

export function computeRideCameraTarget(params: {
  point: { lat: number; lon: number; bearing?: number }
  camera?: RideCamera
  currentBearing: number
  orbitOffset: number
  orbitSpinDegrees: number
  orbitZoom?: number
  orbitPitch?: number
  aheadFrontMeters?: number
  aheadChaseMeters?: number
}): RideCameraTarget {
  const {
    point,
    camera,
    currentBearing,
    orbitOffset,
    orbitSpinDegrees,
    orbitZoom,
    orbitPitch,
    aheadFrontMeters = 150,
    aheadChaseMeters = 52,
  } = params
  const ahead = camera === 'front' ? aheadFrontMeters : camera === 'chase' ? aheadChaseMeters : 0
  const center =
    ahead && point.bearing !== undefined
      ? advanceGeoPosition(point.lat, point.lon, point.bearing, ahead)
      : { lat: point.lat, lon: point.lon }
  const baseBearing = point.bearing ?? currentBearing
  const bearing =
    camera === 'orbit'
      ? shortestAngleDelta(baseBearing + orbitOffset + orbitSpinDegrees)
      : camera
        ? baseBearing
        : 0
  const defaultZoom = camera ? (camera === 'front' ? 17 : 16.6) : 15.4
  const defaultPitch = camera ? (camera === 'front' ? 73 : camera === 'chase' ? 65 : 61) : 0
  return {
    center: [center.lon, center.lat],
    zoom:
      camera === 'orbit' && orbitZoom !== undefined
        ? Math.max(15, Math.min(18, orbitZoom))
        : defaultZoom,
    bearing,
    pitch:
      camera === 'orbit' && orbitPitch !== undefined
        ? Math.max(20, Math.min(78, orbitPitch))
        : defaultPitch,
  }
}

export function isWebGLAvailable(): boolean {
  if (typeof document === 'undefined') return false
  try {
    const canvas = document.createElement('canvas')
    return Boolean(
      window.WebGLRenderingContext &&
      (canvas.getContext('webgl2') ||
        canvas.getContext('webgl') ||
        canvas.getContext('experimental-webgl')),
    )
  } catch {
    return false
  }
}
