import type { TransportMode } from './transport-mode.ts'

export type RideCamera = 'chase' | 'front' | 'window' | 'side' | 'orbit' | 'aerial' | 'map'

export type WindowSide = 'left' | 'right'

export type RideLightingMode = 'day' | 'sunset' | 'night'

export const RIDE_CAMERA_ORDER: readonly RideCamera[] = [
  'chase',
  'front',
  'window',
  'side',
  'orbit',
  'aerial',
  'map',
]

export const METRO_RIDE_CAMERA_ORDER: readonly RideCamera[] = ['chase', 'front', 'orbit']

export function isRideCamera(value: string): value is RideCamera {
  return (RIDE_CAMERA_ORDER as readonly string[]).includes(value)
}

export function isMetroRideCamera(value: string): value is 'chase' | 'front' | 'orbit' {
  return value === 'chase' || value === 'front' || value === 'orbit'
}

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

const EARTH_RADIUS_M = 6_371_000
const EARTH_CIRCUMFERENCE_M = 40_075_016.686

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
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q))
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

export function dampScalar(current: number, target: number, rate: number, dtSec: number): number {
  if (dtSec <= 0) return current
  if (rate >= 100) return target
  return current + (target - current) * (1 - Math.exp(-rate * dtSec))
}

export function dampAngle(current: number, target: number, rate: number, dtSec: number): number {
  if (dtSec <= 0) return current
  if (rate >= 100) return target
  return current + shortestAngleDelta(target - current) * (1 - Math.exp(-rate * dtSec))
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
  const angularDistance = distanceMeters / EARTH_RADIUS_M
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
  fov: number
  elevation: number
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function solveLookAtCamera(params: {
  eye: { lat: number; lon: number; alt: number }
  aim: { lat: number; lon: number; alt: number }
  fov: number
  viewportHeight?: number
  minZoom?: number
  maxZoom?: number
  maxPitch?: number
}): RideCameraTarget {
  const {
    eye,
    aim,
    fov,
    viewportHeight = 800,
    minZoom = 14,
    maxZoom = 21.3,
    maxPitch = 84.5,
  } = params
  const groundDist = Math.max(0.5, geoDistanceMeters(eye, aim))
  const dz = aim.alt - eye.alt
  const dist3D = Math.hypot(groundDist, dz)
  const bearing = geoBearingBetween(eye, aim)
  const rawPitch =
    dz < 0
      ? 90 - (Math.atan2(-dz, groundDist) * 180) / Math.PI
      : 90 + (Math.atan2(dz, groundDist) * 180) / Math.PI
  const pitch = clampNumber(rawPitch, 5, maxPitch)

  const metersPerPxAtZoom0 =
    (EARTH_CIRCUMFERENCE_M * Math.cos((aim.lat * Math.PI) / 180)) / 512
  const cameraToCenterPx =
    (0.5 / Math.tan(((fov * Math.PI) / 180) / 2)) * Math.max(320, viewportHeight)
  const rawZoom = Math.log2((cameraToCenterPx * metersPerPxAtZoom0) / Math.max(1, dist3D))

  return {
    center: [aim.lon, aim.lat],
    zoom: clampNumber(rawZoom, minZoom, maxZoom),
    bearing,
    pitch,
    fov,
    elevation: aim.alt,
  }
}

export function computeRideCameraTarget(params: {
  point: { lat: number; lon: number; bearing?: number }
  camera?: RideCamera
  mode?: TransportMode
  currentBearing: number
  orbitOffset: number
  orbitSpinDegrees: number
  orbitZoom?: number
  orbitPitch?: number
  lookYaw?: number
  lookPitch?: number
  windowSide?: WindowSide
  baseElevationMeters?: number
  pitchRad?: number
  consistMidOffsetMeters?: number
  cabForwardMeters?: number
  windowCoachOffsetMeters?: number
  windowLateralMeters?: number
  viewportWidth?: number
  viewportHeight?: number
  travelDistanceMeters?: number
  isMoving?: boolean
  reducedMotion?: boolean
}): RideCameraTarget {
  const {
    point,
    camera,
    mode = 'bmtc',
    currentBearing,
    orbitOffset,
    orbitSpinDegrees,
    orbitZoom,
    orbitPitch,
    lookYaw = 0,
    lookPitch = 0,
    windowSide = 'right',
    baseElevationMeters = 0,
    pitchRad = 0,
    consistMidOffsetMeters = -14,
    cabForwardMeters = 8.4,
    windowCoachOffsetMeters = -16.5,
    windowLateralMeters = 1.66,
    viewportWidth,
    viewportHeight = 800,
    travelDistanceMeters = 0,
    isMoving = false,
    reducedMotion = false,
  } = params

  const heading = point.bearing ?? currentBearing

  if (!camera) {
    return {
      center: [point.lon, point.lat],
      zoom: 15.4,
      bearing: 0,
      pitch: 0,
      fov: 36.87,
      elevation: 0,
    }
  }

  if (camera === 'map') {
    return {
      center: [point.lon, point.lat],
      zoom: 14.8,
      bearing: 0,
      pitch: 18,
      fov: 40,
      elevation: baseElevationMeters,
    }
  }

  if (camera === 'front') {
    // Positioned ahead of the lead cab nose/windshield so the tracks rush forward with zero car clipping.
    const yawClamped = clampNumber(lookYaw, mode === 'metro' ? -35 : -38, mode === 'metro' ? 35 : 38)
    const pitchOffset = clampNumber(lookPitch, -10, 12)
    const forwardDist = mode === 'metro' ? Math.max(9.0, cabForwardMeters) : cabForwardMeters
    const eyeGeo = advanceGeoPosition(point.lat, point.lon, heading, forwardDist)
    const aimGeo = advanceGeoPosition(
      eyeGeo.lat,
      eyeGeo.lon,
      heading + yawClamped,
      mode === 'metro' ? 76 : 74,
    )
    const swayZ =
      isMoving && !reducedMotion ? 0.015 * Math.sin(travelDistanceMeters * 0.22) : 0
    const gradeAimDelta = mode === 'metro' ? Math.sin(pitchRad) * 76 : 0
    const aimAlt =
      pitchRad === 0
        ? Math.max(baseElevationMeters + 0.35, baseElevationMeters + 1.05 + pitchOffset * 0.35)
        : baseElevationMeters + 1.05 + gradeAimDelta + pitchOffset * 0.35
    return solveLookAtCamera({
      eye: {
        lat: eyeGeo.lat,
        lon: eyeGeo.lon,
        alt: baseElevationMeters + (mode === 'metro' ? 2.95 : 3.15) + swayZ,
      },
      aim: {
        lat: aimGeo.lat,
        lon: aimGeo.lon,
        alt: aimAlt,
      },
      fov: mode === 'metro' ? 54 : 55,
      viewportHeight,
      maxZoom: 21.3,
      maxPitch: 84.5,
    })
  }

  if (camera === 'window') {
    // Eye just outside the passenger window of the coach, angled outward-forward so curves show the lead car.
    const hand = windowSide === 'right' ? 1 : -1
    const sway =
      isMoving && !reducedMotion
        ? 0.014 * Math.sin(travelDistanceMeters * 0.24) +
          0.004 * Math.sin(travelDistanceMeters * 0.95)
        : 0
    const coachCenter =
      windowCoachOffsetMeters !== 0
        ? advanceGeoPosition(
            point.lat,
            point.lon,
            heading,
            windowCoachOffsetMeters,
          )
        : { lat: point.lat, lon: point.lon }
    const sideBearing = heading + hand * 90
    const eyeGeo = advanceGeoPosition(
      coachCenter.lat,
      coachCenter.lon,
      sideBearing,
      windowLateralMeters + sway,
    )
    const yawClamped = clampNumber(lookYaw * hand, -48, 48)
    const outAngle = clampNumber(34 + yawClamped, 14, 128)
    const aimBearing = heading + hand * outAngle
    const pitchTilt = clampNumber(lookPitch, -18, 22)
    const aimGeo = advanceGeoPosition(eyeGeo.lat, eyeGeo.lon, aimBearing, 62)
    return solveLookAtCamera({
      eye: { lat: eyeGeo.lat, lon: eyeGeo.lon, alt: baseElevationMeters + 2.45 + sway * 0.35 },
      aim: {
        lat: aimGeo.lat,
        lon: aimGeo.lon,
        alt: Math.max(baseElevationMeters + 0.15, baseElevationMeters + 0.95 + pitchTilt * 0.45),
      },
      fov: 54,
      viewportHeight,
      maxZoom: 21.3,
      maxPitch: 84.5,
    })
  }

  if (camera === 'chase') {
    if (mode === 'metro') {
      // Close, dramatic rear three-quarter view keeping the 50m consist prominent above the bottom HUD.
      const narrowPullback = viewportWidth !== undefined && viewportWidth < 520 ? 0.38 : 0
      const chaseCenterOffset = consistMidOffsetMeters * 0.92
      const midGeo = advanceGeoPosition(point.lat, point.lon, heading, chaseCenterOffset)
      const gradePitchDeg = (pitchRad * 180) / Math.PI
      return {
        center: [midGeo.lon, midGeo.lat],
        zoom: 19.72 - narrowPullback,
        bearing: shortestAngleDelta(heading + 32 + lookYaw),
        pitch: clampNumber(67 - gradePitchDeg * 0.65 + lookPitch, 28, 76),
        fov: 46,
        elevation: baseElevationMeters + 1.25,
      }
    }
    const midGeo = advanceGeoPosition(point.lat, point.lon, heading, consistMidOffsetMeters * 0.3)
    return {
      center: [midGeo.lon, midGeo.lat],
      zoom: 19.45,
      bearing: shortestAngleDelta(heading + 12 + lookYaw),
      pitch: clampNumber(69 + lookPitch, 30, 82),
      fov: 46,
      elevation: baseElevationMeters + 1.6,
    }
  }

  if (camera === 'side') {
    const midGeo = advanceGeoPosition(point.lat, point.lon, heading, consistMidOffsetMeters)
    return {
      center: [midGeo.lon, midGeo.lat],
      zoom: 19.35,
      bearing: shortestAngleDelta(heading - 82 + lookYaw),
      pitch: clampNumber(72 + lookPitch, 28, 82),
      fov: 44,
      elevation: baseElevationMeters + 1.5,
    }
  }

  if (camera === 'aerial') {
    const aheadGeo = advanceGeoPosition(point.lat, point.lon, heading, 24)
    return {
      center: [aheadGeo.lon, aheadGeo.lat],
      zoom: 17.55,
      bearing: shortestAngleDelta(heading - 34 + lookYaw),
      pitch: clampNumber(52 + lookPitch, 24, 76),
      fov: 48,
      elevation: baseElevationMeters + 1.2,
    }
  }

  // 'orbit'
  const midGeo = advanceGeoPosition(point.lat, point.lon, heading, consistMidOffsetMeters)
  if (mode === 'metro') {
    const narrowPullback = viewportWidth !== undefined && viewportWidth < 520 ? 0.35 : 0
    return {
      center: [midGeo.lon, midGeo.lat],
      zoom: orbitZoom !== undefined ? clampNumber(orbitZoom, 16.8, 20.5) : 19.48 - narrowPullback,
      bearing: shortestAngleDelta(heading + orbitOffset + orbitSpinDegrees),
      pitch: orbitPitch !== undefined ? clampNumber(orbitPitch, 22, 74) : 62,
      fov: 45,
      elevation: baseElevationMeters + 1.4,
    }
  }
  return {
    center: [midGeo.lon, midGeo.lat],
    zoom: orbitZoom !== undefined ? clampNumber(orbitZoom, 17.2, 20.8) : 19.2,
    bearing: shortestAngleDelta(heading + orbitOffset + orbitSpinDegrees),
    pitch: orbitPitch !== undefined ? clampNumber(orbitPitch, 22, 80) : 62,
    fov: 45,
    elevation: baseElevationMeters + 1.5,
  }
}

export function smoothRideCameraPose(
  current: RideCameraTarget,
  target: RideCameraTarget,
  dtSec: number,
  options?: { transitionProgress?: number; reducedMotion?: boolean },
): RideCameraTarget {
  if (options?.reducedMotion || dtSec <= 0) return target
  const blend = options?.transitionProgress ?? 1
  const posRate = 4.5 + blend * 9.5
  const angleRate = 4.2 + blend * 7.8
  const scalarRate = 4.5 + blend * 7.5
  return {
    center: [
      dampScalar(current.center[0], target.center[0], posRate, dtSec),
      dampScalar(current.center[1], target.center[1], posRate, dtSec),
    ],
    zoom: dampScalar(current.zoom, target.zoom, scalarRate, dtSec),
    bearing: dampAngle(current.bearing, target.bearing, angleRate, dtSec),
    pitch: dampScalar(current.pitch, target.pitch, scalarRate, dtSec),
    fov: dampScalar(current.fov, target.fov, scalarRate, dtSec),
    elevation: dampScalar(current.elevation, target.elevation, scalarRate, dtSec),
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
