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

function rideEyeToCenterMeters(zoom: number, lat: number, fov: number, viewportHeight: number) {
  const metersPerPxAtZoom0 = (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / 512
  const cameraToCenterPx =
    (0.5 / Math.tan(((fov * Math.PI) / 180) / 2)) * Math.max(320, viewportHeight)
  return (cameraToCenterPx * metersPerPxAtZoom0) / 2 ** zoom
}

/**
 * Metres to raise both the camera and the 3D scene so the eye clears sea level. MapLibre re-aims
 * any lower camera, which made views inside the tunnels impossible; the basemap always draws
 * behind the scene, so raising both leaves the picture unchanged.
 */
export function rideSceneLiftMeters(cam: RideCameraTarget, viewportHeight: number): number {
  const eyeAlt =
    cam.elevation +
    rideEyeToCenterMeters(cam.zoom, cam.center[1], cam.fov, viewportHeight) *
      Math.cos((cam.pitch * Math.PI) / 180)
  return Math.max(0, 0.5 - eyeAlt)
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

  const zoom0Meters = rideEyeToCenterMeters(0, aim.lat, fov, viewportHeight)
  const rawZoom = Math.log2(zoom0Meters / Math.max(1, dist3D))
  const zoom = clampNumber(rawZoom, minZoom, maxZoom)

  // MapLibre derives the eye from the center, so solve the center from the eye: clamping pitch or
  // zoom then only tilts the view instead of lifting the eye out of the cab (or the tunnel).
  const eyeToCenter = zoom0Meters / 2 ** zoom
  const pitchFromNadirRad = (pitch * Math.PI) / 180
  const center = advanceGeoPosition(
    eye.lat,
    eye.lon,
    bearing,
    eyeToCenter * Math.sin(pitchFromNadirRad),
  )

  return {
    center: [center.lon, center.lat],
    zoom,
    bearing,
    pitch,
    fov,
    elevation: eye.alt - eyeToCenter * Math.cos(pitchFromNadirRad),
  }
}

/** Rear-car pose that anchors the metro Chase camera inside the bore while underground. */
export type RideTunnelTail = {
  lat: number
  lon: number
  bearing: number
  elevationMeters: number
  pitchRad: number
}

/** Rail depth below which the whole consist and the camera trailing it are inside the portal. */
export const RIDE_TUNNEL_VIEW_DEPTH_METERS = -5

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
  tunnelTail?: RideTunnelTail
  /** Zoom levels the viewer added with the wheel, a pinch, or the zoom buttons. */
  zoomOffset?: number
}): RideCameraTarget {
  const target = computeBaseRideCameraTarget(params)
  return applyRideZoom(target, params)
}

/** Closest and farthest zoom of each outside view; in-vehicle views change the lens instead. */
const RIDE_ZOOM_LIMITS: Record<'follow' | 'map' | 'aerial' | 'outside', readonly [number, number]> = {
  follow: [10, 18],
  map: [11, 18],
  aerial: [16, 20.2],
  outside: [17, 22.4],
}
const RIDE_LENS_FOV_LIMITS = [22, 78] as const

function usesRideLens(camera: RideCamera | undefined, tunnelTail: RideTunnelTail | undefined) {
  return camera === 'front' || camera === 'window' || (camera === 'chase' && Boolean(tunnelTail))
}

function rideZoomLimits(camera: RideCamera | undefined): readonly [number, number] {
  return RIDE_ZOOM_LIMITS[
    !camera ? 'follow' : camera === 'map' || camera === 'aerial' ? camera : 'outside'
  ]
}

/**
 * Keeps a requested zoom inside what the current view can show, so scrolling back responds at once
 * instead of first unwinding an offset that had no visible effect.
 */
export function clampRideZoomOffset(
  offset: number,
  base: Pick<RideCameraTarget, 'zoom' | 'fov'>,
  camera: RideCamera | undefined,
  tunnelTail?: RideTunnelTail,
): number {
  if (usesRideLens(camera, tunnelTail)) {
    const lens = Math.tan((base.fov * Math.PI) / 360)
    const offsetForFov = (fov: number) => Math.log2(lens / Math.tan((fov * Math.PI) / 360))
    return clampNumber(
      offset,
      offsetForFov(RIDE_LENS_FOV_LIMITS[1]),
      offsetForFov(RIDE_LENS_FOV_LIMITS[0]),
    )
  }
  const [min, max] = rideZoomLimits(camera)
  return clampNumber(offset, Math.min(0, min - base.zoom), Math.max(0, max - base.zoom))
}

/** Applies the viewer's zoom to a camera pose without moving an in-vehicle eye. */
export function applyRideZoom(
  target: RideCameraTarget,
  params: { zoomOffset?: number; camera?: RideCamera; tunnelTail?: RideTunnelTail },
): RideCameraTarget {
  if (!params.zoomOffset) return target
  const offset = clampRideZoomOffset(params.zoomOffset, target, params.camera, params.tunnelTail)
  if (!usesRideLens(params.camera, params.tunnelTail)) {
    return { ...target, zoom: target.zoom + offset }
  }
  // Moving the camera would push it out of the cab or the tunnel, so narrow or widen the lens.
  // MapLibre derives the eye from zoom and lens together; adding the offset keeps it in place.
  const lens = Math.tan((target.fov * Math.PI) / 360) / 2 ** offset
  return { ...target, fov: (Math.atan(lens) * 360) / Math.PI, zoom: target.zoom + offset }
}

/** Zoom levels for one wheel event: the same feel for mouse wheels, trackpads and trackpad pinches. */
export function rideWheelZoomDelta(event: {
  deltaY: number
  deltaMode: number
  ctrlKey: boolean
}): number {
  const pixels = event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1)
  return clampNumber(-pixels * (event.ctrlKey ? 0.01 : 0.0028), -0.5, 0.5)
}

type BaseRideCameraParams = Omit<Parameters<typeof computeRideCameraTarget>[0], 'zoomOffset'>

function computeBaseRideCameraTarget(params: BaseRideCameraParams): RideCameraTarget {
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
    tunnelTail,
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
    const eyeAlt = baseElevationMeters + (mode === 'metro' ? 2.95 : 3.15) + swayZ
    // Metro looks 5.5 degrees below the track plane, so ramps tilt the view with the train.
    const aimAlt =
      mode === 'metro'
        ? eyeAlt + Math.tan(pitchRad + ((pitchOffset - 5.5) * Math.PI) / 180) * 76
        : Math.max(baseElevationMeters + 0.35, baseElevationMeters + 1.05 + pitchOffset * 0.35)
    return solveLookAtCamera({
      eye: { lat: eyeGeo.lat, lon: eyeGeo.lon, alt: eyeAlt },
      aim: {
        lat: aimGeo.lat,
        lon: aimGeo.lon,
        alt: aimAlt,
      },
      fov: mode === 'metro' ? 54 : 55,
      viewportHeight,
      maxZoom: 21.3,
      maxPitch: mode === 'metro' ? 88 : 84.5,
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
    if (mode === 'metro' && tunnelTail) {
      // Trail the rear cab inside the bore, over the track and nudged toward the tunnel center.
      const trailMeters = 24
      const behind = advanceGeoPosition(
        tunnelTail.lat,
        tunnelTail.lon,
        tunnelTail.bearing,
        -trailMeters,
      )
      const eyeGeo = advanceGeoPosition(behind.lat, behind.lon, tunnelTail.bearing + 90, 1.2)
      const eyeAlt =
        tunnelTail.elevationMeters + 4.1 - Math.tan(tunnelTail.pitchRad) * trailMeters
      const lookUpRad =
        tunnelTail.pitchRad + ((clampNumber(lookPitch, -10, 8) - 7) * Math.PI) / 180
      const aimGeo = advanceGeoPosition(
        eyeGeo.lat,
        eyeGeo.lon,
        tunnelTail.bearing + clampNumber(lookYaw, -35, 35),
        60,
      )
      return solveLookAtCamera({
        eye: { lat: eyeGeo.lat, lon: eyeGeo.lon, alt: eyeAlt },
        aim: { lat: aimGeo.lat, lon: aimGeo.lon, alt: eyeAlt + Math.tan(lookUpRad) * 60 },
        fov: 54,
        viewportHeight,
        maxZoom: 21.3,
        maxPitch: 88,
      })
    }
    if (mode === 'metro') {
      // Close, dramatic rear three-quarter view keeping the 125m consist prominent above the bottom HUD.
      const narrowPullback = viewportWidth !== undefined && viewportWidth < 520 ? 0.38 : 0
      const chaseCenterOffset = consistMidOffsetMeters * 0.92
      const midGeo = advanceGeoPosition(point.lat, point.lon, heading, chaseCenterOffset)
      const gradePitchDeg = (pitchRad * 180) / Math.PI
      return {
        center: [midGeo.lon, midGeo.lat],
        zoom: 19.35 - narrowPullback,
        bearing: shortestAngleDelta(heading + 32 + lookYaw),
        pitch: clampNumber(67 - gradePitchDeg * 0.65 + lookPitch, 28, 76),
        fov: 46,
        elevation: baseElevationMeters + 1.25,
      }
    }
    const midGeo = advanceGeoPosition(point.lat, point.lon, heading, consistMidOffsetMeters * 0.3)
    return {
      center: [midGeo.lon, midGeo.lat],
      zoom: 20.7,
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
      zoom: mode === 'metro' ? 19.35 : 20.8,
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
    zoom: orbitZoom !== undefined ? clampNumber(orbitZoom, 17.2, 20.8) : 20.4,
    bearing: shortestAngleDelta(heading + orbitOffset + orbitSpinDegrees),
    pitch: orbitPitch !== undefined ? clampNumber(orbitPitch, 22, 80) : 62,
    fov: 45,
    elevation: baseElevationMeters + 1.5,
  }
}

/**
 * Moves the smoothed camera rigidly with its vehicle, so damping only eases framing changes and
 * never trails the train by a distance that varies with speed and frame time.
 */
export function carryRideCameraPose(
  cam: RideCameraTarget,
  from: { lat: number; lon: number; elevation: number },
  to: { lat: number; lon: number; elevation: number },
): RideCameraTarget {
  return {
    ...cam,
    center: [cam.center[0] + to.lon - from.lon, cam.center[1] + to.lat - from.lat],
    elevation: cam.elevation + to.elevation - from.elevation,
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

let webGLSupported = false

export function isWebGLAvailable(): boolean {
  if (webGLSupported) return true
  if (typeof document === 'undefined') return false
  try {
    const canvas = document.createElement('canvas')
    const context = window.WebGLRenderingContext
      ? ((canvas.getContext('webgl2') ??
          canvas.getContext('webgl') ??
          canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null)
      : null
    // Browsers drop the oldest context (the map) once too many are open, so free this one now
    context?.getExtension('WEBGL_lose_context')?.loseContext()
    webGLSupported = context !== null
    return webGLSupported
  } catch {
    return false
  }
}
