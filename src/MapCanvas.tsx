import { useEffect, useMemo, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, Map as MapInstance } from 'maplibre-gl'
import type { FeatureCollection, Point } from 'geojson'
import type { Route, Stop, Vehicle } from './types'
import {
  computeRideCameraTarget,
  dampAngle,
  dampScalar,
  geoDistanceMeters,
  isWebGLAvailable,
  shortestAngleDelta,
  smoothRideCameraPose,
  type RideCamera,
  type RideCameraTarget,
  type RideLightingMode,
  type WindowSide,
} from './core/tracking'
import type { TransportMode } from './core/transport-mode'
import { decodePolyline } from './core/polyline'
import type {
  MetroLine,
  MetroLineSegment,
  MetroNetworkFilterCategory,
  MetroShapesMap,
  MetroStation,
} from './features/metro/metro.types'
import {
  METRO_INTERACTIVE_LINE_LAYERS,
  METRO_INTERACTIVE_STATION_LAYERS,
  METRO_INTERACTIVE_TRAIN_LAYERS,
  buildMetroFleetGeoJson,
  buildMetroJourneyGeoJson,
  buildMetroLinesGeoJson,
  buildMetroSelectedLineGeoJson,
  buildMetroStationsGeoJson,
  buildMetroTrainGeoJson,
  ensureMetroLayers,
  getMetroJourneyBounds,
  getMetroLinesBounds,
  removeMetroLayersAndSources,
  updateMetroLayerData,
} from './features/metro/metro-map-layers'
import {
  createMetroFleetMotionEngine,
  type InterpolatedFleetTrain,
  type MetroFleetMotionEngine,
} from './features/metro/metro-fleet-motion'
import type { MetroLiveTrainRecord } from './features/metro/metro-live'
import { sampleTrackElevationAtGeo } from './features/metro/metro-elevation'
import type { MetroJourneyOption } from './features/metro/metro-routing'
import type { MetroLegTrackGeometry, MetroTrackingState } from './features/metro/metro-tracking'
import { sampleTrackPolyline } from './features/metro/metro-tracking'
import { vehicleMarker } from './vehicleMarkers'
import { Button } from './components/ui/button'
import { Compass, House, LocateFixed, Minus, Plus } from 'lucide-react'

export { decodePolyline }

type MetroMapProps = {
  lines: MetroLine[]
  stations: MetroStation[]
  segments: MetroLineSegment[]
  shapes: MetroShapesMap
  activeFilters: MetroNetworkFilterCategory[]
  selectedLineId: string
  selectedStationId: string
  selectedJourney?: MetroJourneyOption
  followActive?: boolean
  ride?: { camera: RideCamera; windowSide?: WindowSide; lighting?: RideLightingMode }
  trackingSnapshot?: MetroTrackingState
  estimatorTracks?: MetroLegTrackGeometry[]
  networkTracks?: MetroLegTrackGeometry[]
  fleetRideActive?: boolean
  fleetEvaluatedAtMs?: number
  fleetStatus?: 'ok' | 'error'
  /** Optional synchronous deterministic evaluator (e.g. timetable simulation) for lag-free motion. */
  fleetEvaluator?: (nowMs: number) => {
    status: 'ok' | 'error'
    trains: readonly MetroLiveTrainRecord[]
    evaluatedAtMs: number
  }
  cameraResetCount?: number
  getLiveTracking?: () =>
    | {
        state: MetroTrackingState
        cars: {
          lat: number
          lon: number
          bearing: number
          lineId: string
          zMeters?: number
          pitchRad?: number
        }[]
      }
    | undefined
  onTrackingTelemetry?: (state: MetroTrackingState) => void
  onFleetTrainTelemetry?: (record: MetroLiveTrainRecord) => void
  onRideWebGLUnavailable?: () => void
  onSelectLine: (lineId: string) => void
  onSelectStation: (stationId: string) => void
  fleetTrains?: MetroLiveTrainRecord[]
  selectedTrainId?: string
  followTrainId?: string
  onSelectTrain?: (trainId: string) => void
}

type Props = {
  mode?: TransportMode
  routes: Route[]
  stops: Stop[]
  vehicles: Vehicle[]
  line?: [number, number][]
  focusedStop?: Stop
  onStop: (stopId: string) => void
  onVehicle: (vehicleId: string) => void
  metro?: MetroMapProps
  locateRequest: number
  location?: { lat: number; lon: number }
  onLocate: (position: { lat: number; lon: number } | undefined, errorMessage?: string) => void
  onRequestLocate: () => void
  sidebarCollapsed: boolean
  mapTheme: 'light' | 'dark'
  followVehicleId?: string
  ride?: {
    vehicleId: string
    camera: RideCamera
    windowSide?: WindowSide
    lighting?: RideLightingMode
  }
  mapTimestamp?: number | null
}

const BMTC_LAYER_IDS = [
  'route-casing',
  'route-line',
  'stop-clusters',
  'stop-dots',
  'stop-labels',
  'vehicle-clusters',
  'vehicle-cluster-count',
  'vehicle-icons',
  'vehicle-fallback-dots',
] as const

const METRO_2D_RIDE_HIDE_LAYERS = [
  'metro-lines-casing',
  'metro-lines-proposed',
  'metro-lines-approved-planned',
  'metro-lines-under-construction',
  'metro-lines-suspended',
  'metro-lines-operational',
  'metro-selected-line-casing',
  'metro-selected-line-core',
  'metro-journey-casing',
  'metro-journey-line',
  'metro-station-selected-ring',
  'metro-station-interchange-labels',
  'metro-station-labels',
  'metro-stations-circles',
  'metro-station-interchange-halo',
  'metro-journey-stops-halo',
  'metro-journey-stops-circles',
  'metro-journey-stops-labels',
] as const

const empty: FeatureCollection = { type: 'FeatureCollection', features: [] }

function mapPadding(map: MapInstance, sidebarCollapsed: boolean) {
  const canvas = map.getCanvas()
  if (canvas.clientWidth <= 700) {
    if (sidebarCollapsed) return { top: 76, bottom: 76, left: 20, right: 20 }
    return {
      top: 50,
      bottom: Math.min(canvas.clientHeight * 0.64 + 24, canvas.clientHeight - 120),
      left: 20,
      right: 20,
    }
  }
  return { top: 76, bottom: 100, left: sidebarCollapsed ? 82 : 456, right: 108 }
}

type VehicleMotion = {
  lat: number
  lon: number
  bearing?: number
  speed?: number
  timestamp: number
}

function distanceMeters(
  a: Pick<VehicleMotion, 'lat' | 'lon'>,
  b: Pick<VehicleMotion, 'lat' | 'lon'>,
) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const dLat = radians(b.lat - a.lat)
  const dLon = radians(b.lon - a.lon)
  const q =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q))
}

function bearingBetween(a: VehicleMotion, b: VehicleMotion) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const lat1 = radians(a.lat)
  const lat2 = radians(b.lat)
  const dLon = radians(b.lon - a.lon)
  const y = Math.sin(dLon) * Math.cos(lat2)
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

function shortestAngle(degrees: number) {
  return (((degrees % 360) + 540) % 360) - 180
}

function advancePosition(lat: number, lon: number, bearing: number, distance: number) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const degrees = (angle: number) => (angle * 180) / Math.PI
  const angularDistance = distance / 6_371_000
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
  return { lat: degrees(nextLatitude), lon: ((degrees(nextLongitude) + 540) % 360) - 180 }
}

const STOP_CLUSTER_BADGE_ID = 'stop-cluster-badge'

function roundedRectPath(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  context.beginPath()
  context.moveTo(x + radius, y)
  context.lineTo(x + width - radius, y)
  context.quadraticCurveTo(x + width, y, x + width, y + radius)
  context.lineTo(x + width, y + height - radius)
  context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height)
  context.lineTo(x + radius, y + height)
  context.quadraticCurveTo(x, y + height, x, y + height - radius)
  context.lineTo(x, y + radius)
  context.quadraticCurveTo(x, y, x + radius, y)
  context.closePath()
}

function createStopClusterBadge(isDark: boolean): {
  image: ImageData
  metadata: {
    pixelRatio: number
    sdf: boolean
    stretchX: [number, number][]
    stretchY: [number, number][]
    content: [number, number, number, number]
  }
} {
  const pixelRatio = 2
  const width = 48
  const height = 28
  const canvas = document.createElement('canvas')
  canvas.width = width * pixelRatio
  canvas.height = height * pixelRatio
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not render stop cluster badge')

  context.scale(pixelRatio, pixelRatio)

  // Horizontal transit-sign pill (43x22) centered vertically at y=14
  context.save()
  context.shadowColor = isDark ? 'rgba(0, 0, 0, 0.52)' : 'rgba(17, 46, 35, 0.22)'
  context.shadowBlur = 2.6
  context.shadowOffsetY = 1.1
  roundedRectPath(context, 2.5, 3, 43, 22, 6.5)
  context.fillStyle = isDark ? '#132620' : '#fffdf9'
  context.fill()
  context.restore()

  roundedRectPath(context, 2.5, 3, 43, 22, 6.5)
  context.lineWidth = 1.4
  context.strokeStyle = isDark ? '#45b58d' : '#2d8d6c'
  context.stroke()

  // Fixed left emerald icon chip (18x18) holding the bus-stop signpost glyph
  const chipColor = isDark ? '#1e7a5d' : '#168567'
  roundedRectPath(context, 4.5, 5, 18, 18, 4.5)
  context.fillStyle = chipColor
  context.fill()

  // Bus-stop signpost: sign head with mini front-bus emblem, pole, and curb base
  context.fillStyle = '#ffffff'
  roundedRectPath(context, 9.2, 6.8, 8.6, 7.6, 1.9)
  context.fill()

  context.fillStyle = chipColor
  roundedRectPath(context, 10.5, 8.1, 6.0, 2.6, 0.6)
  context.fill()
  context.beginPath()
  context.arc(11.4, 12.6, 0.72, 0, Math.PI * 2)
  context.arc(15.6, 12.6, 0.72, 0, Math.PI * 2)
  context.fill()

  context.fillStyle = '#ffffff'
  context.fillRect(12.75, 14.3, 1.5, 4.6)
  roundedRectPath(context, 10.5, 18.5, 6.0, 1.3, 0.65)
  context.fill()

  return {
    image: context.getImageData(0, 0, canvas.width, canvas.height),
    metadata: {
      pixelRatio,
      sdf: false,
      stretchX: [[52, 76]],
      stretchY: [[14, 42]],
      content: [52, 14, 78, 42],
    },
  }
}

async function loadVectorMarker(name: string): Promise<ImageData> {
  const image = new Image()
  image.src = `/markers/${name}.svg`
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not render bus marker image')
  context.drawImage(image, 0, 0, 128, 128)
  return context.getImageData(0, 0, 128, 128)
}

function pointCollection<T extends { id: string; lat: number; lon: number }>(
  entries: T[],
  properties: (entry: T) => Record<string, string | number | boolean>,
): FeatureCollection<Point, Record<string, string | number | boolean>> {
  return {
    type: 'FeatureCollection' as const,
    features: entries.map((entry) => ({
      type: 'Feature' as const,
      id: entry.id,
      geometry: { type: 'Point' as const, coordinates: [entry.lon, entry.lat] },
      properties: properties(entry),
    })),
  }
}

export function MapCanvas({
  mode = 'bmtc',
  routes,
  stops,
  vehicles,
  line,
  focusedStop,
  onStop,
  onVehicle,
  metro,
  locateRequest,
  location,
  onLocate,
  onRequestLocate,
  sidebarCollapsed,
  mapTheme,
  followVehicleId,
  ride,
  mapTimestamp,
}: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapInstance | null>(null)
  const viewRef = useRef<
    { center: [number, number]; zoom: number; bearing: number; pitch: number } | undefined
  >(undefined)
  const callbacks = useRef({ onStop, onVehicle })
  const modeRef = useRef<TransportMode>(mode)
  const metroCallbacksRef = useRef({
    onSelectLine: metro?.onSelectLine,
    onSelectStation: metro?.onSelectStation,
    onSelectTrain: metro?.onSelectTrain,
    onTrackingTelemetry: metro?.onTrackingTelemetry,
    onFleetTrainTelemetry: metro?.onFleetTrainTelemetry,
    onRideWebGLUnavailable: metro?.onRideWebGLUnavailable,
  })
  const metroLiveRef = useRef(metro?.getLiveTracking)
  const metroRideRef = useRef(metro?.ride)
  const metroFollowRef = useRef(Boolean(metro?.followActive))
  const metroFleetRideRef = useRef(Boolean(metro?.fleetRideActive))
  const metroSelectedTrainRef = useRef(metro?.selectedTrainId ?? '')
  const metroFollowTrainRef = useRef(metro?.followTrainId ?? '')
  const metroFleetRecordsRef = useRef(metro?.fleetTrains ?? [])
  const metroFleetMotionRef = useRef<MetroFleetMotionEngine | undefined>(undefined)
  const metroSampledTrainsRef = useRef<InterpolatedFleetTrain[]>([])
  const lastFleetHiddenRef = useRef(false)
  const followPausedByPanRef = useRef(false)
  const vehiclesRef = useRef(vehicles)
  const syncVehiclesRef = useRef<(() => void) | null>(null)
  const motionRef = useRef(new Map<string, VehicleMotion>())
  const trackedVehicleIdRef = useRef(ride?.vehicleId ?? followVehicleId)
  const lastTrackedVehicleRef = useRef<{ id: string; vehicle: Vehicle } | undefined>(undefined)
  const rideRef = useRef(ride)
  const mapTimestampRef = useRef(mapTimestamp)
  const wasRiding = useRef(false)
  const returnView = useRef<
    { center: [number, number]; zoom: number; bearing: number; pitch: number } | undefined
  >(undefined)
  const pointerDown = useRef(false)
  const activePointers = useRef(new Set<number>())
  const dragPrevRef = useRef<{ x: number; y: number } | null>(null)
  const orbitOffset = useRef(0)
  const orbitZoomRef = useRef<number | undefined>(undefined)
  const orbitPitchRef = useRef<number | undefined>(undefined)
  const orbitSpinRef = useRef(0)
  const orbitInteractionUntilRef = useRef(0)
  const lookYawRef = useRef(0)
  const lookPitchRef = useRef(0)
  const lastRideHeading = useRef(0)
  const cameraKey = useRef('')
  const transitionBlendRef = useRef(1)
  const smoothedCameraRef = useRef<RideCameraTarget | undefined>(undefined)
  const smoothedBusPoseRef = useRef<{ id: string; lat: number; lon: number; bearing: number } | undefined>(undefined)
  const smoothedMetroElevRef = useRef(0)
  const lastFovRef = useRef(36.87)
  const handledLocateRequest = useRef(0)
  const isRiding = Boolean(ride || (mode === 'metro' && metro?.ride))
  const [ready, setReady] = useState(false)
  const [mapInitError, setMapInitError] = useState(false)
  const [rideLayerState, setRideLayerState] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle',
  )
  const [stopClusterTooltip, setStopClusterTooltip] = useState<{
    x: number
    y: number
    count: number
    placement: 'top' | 'bottom'
  } | null>(null)
  const [metroStationTooltip, setMetroStationTooltip] = useState<{
    x: number
    y: number
    name: string
    isInterchange: boolean
    lines: string
  } | null>(null)
  const hoveredStopClusterId = useRef<number | null>(null)
  const loadedMapRef = useRef<MapInstance | null>(null)
  const lastFocusedMetroLineRef = useRef('')
  const lastFocusedMetroStationRef = useRef('')
  const lastFocusedMetroJourneyRef = useRef('')
  const lastFocusedMetroTrainRef = useRef('')
  const lastHandledCameraResetRef = useRef(0)
  const routesById = useMemo(() => new Map(routes.map((route) => [route.id, route])), [routes])
  callbacks.current = { onStop, onVehicle }
  modeRef.current = mode
  metroCallbacksRef.current = {
    onSelectLine: metro?.onSelectLine,
    onSelectStation: metro?.onSelectStation,
    onSelectTrain: metro?.onSelectTrain,
    onTrackingTelemetry: metro?.onTrackingTelemetry,
    onFleetTrainTelemetry: metro?.onFleetTrainTelemetry,
    onRideWebGLUnavailable: metro?.onRideWebGLUnavailable,
  }
  metroLiveRef.current = metro?.getLiveTracking
  metroRideRef.current = metro?.ride
  metroFollowRef.current = Boolean(metro?.followActive)
  metroFleetRideRef.current = Boolean(metro?.fleetRideActive)
  metroSelectedTrainRef.current = metro?.selectedTrainId ?? ''
  metroFollowTrainRef.current = metro?.followTrainId ?? ''
  metroFleetRecordsRef.current = metro?.fleetTrains ?? []
  vehiclesRef.current = vehicles
  rideRef.current = ride
  trackedVehicleIdRef.current = ride?.vehicleId ?? followVehicleId
  mapTimestampRef.current = mapTimestamp

  useEffect(() => {
    if (!container.current) return
    setReady(false)
    setMapInitError(false)
    let map: MapInstance
    try {
      map = new maplibregl.Map({
        container: container.current,
        style:
          mapTheme === 'dark'
            ? 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
            : 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
        center: viewRef.current?.center ?? [77.5946, 12.9716],
        zoom: viewRef.current?.zoom ?? 11,
        bearing: viewRef.current?.bearing ?? 0,
        pitch: viewRef.current?.pitch ?? 0,
        minZoom: 9,
        maxZoom: 18,
        attributionControl: false,
        cooperativeGestures: false,
      })
    } catch (error) {
      console.warn('Map WebGL initialization failed:', error)
      setMapInitError(true)
      return
    }
    mapRef.current = map
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left')
    map.scrollZoom.enable()
    map.touchZoomRotate.enable()
    map.dragRotate.enable()
    map.doubleClickZoom.enable()
    map.on('moveend', () => {
      const center = map.getCenter()
      viewRef.current = {
        center: [center.lng, center.lat],
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      }
    })

    map.on('style.load', () => {
      if (mapRef.current !== map || loadedMapRef.current === map) return
      const isDark = mapTheme === 'dark'
      map.addSource('stops', {
        type: 'geojson',
        data: empty,
        cluster: true,
        clusterRadius: 42,
        clusterMaxZoom: 14,
      })
      map.addSource('vehicles', {
        type: 'geojson',
        data: empty,
        cluster: true,
        clusterRadius: 48,
        clusterMaxZoom: 12,
      })
      map.addSource('active-route', { type: 'geojson', data: empty })
      map.addSource('user-location', { type: 'geojson', data: empty })
      map.addLayer({
        id: 'route-casing',
        type: 'line',
        source: 'active-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#0e1714' : '#fffdf9',
          'line-width': 9,
          'line-opacity': 0.9,
        },
      })
      map.addLayer({
        id: 'route-line',
        type: 'line',
        source: 'active-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#28c495' : '#168567',
          'line-width': 5,
          'line-opacity': 0.94,
        },
      })
      const stopBadge = createStopClusterBadge(isDark)
      if (!map.hasImage(STOP_CLUSTER_BADGE_ID)) {
        map.addImage(STOP_CLUSTER_BADGE_ID, stopBadge.image, stopBadge.metadata)
      }
      map.addLayer({
        id: 'stop-clusters',
        type: 'symbol',
        source: 'stops',
        filter: ['has', 'point_count'],
        layout: {
          'icon-image': STOP_CLUSTER_BADGE_ID,
          'icon-text-fit': 'both',
          'icon-allow-overlap': false,
          'text-field': ['get', 'point_count_abbreviated'],
          'text-size': 11.5,
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': isDark ? '#d8f8eb' : '#144c3c',
        },
      })
      map.addLayer({
        id: 'stop-dots',
        type: 'circle',
        source: 'stops',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 2, 13, 4, 17, 6],
          'circle-color': isDark ? '#13241e' : '#fffdf9',
          'circle-stroke-color': isDark ? '#4fc49c' : '#558d77',
          'circle-stroke-width': 1.4,
        },
      })
      map.addLayer({
        id: 'stop-labels',
        type: 'symbol',
        source: 'stops',
        minzoom: 14.2,
        maxzoom: 19,
        filter: ['!', ['has', 'point_count']],
        layout: {
          'text-field': ['get', 'stopName'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 14.2, 9, 16.5, 11],
          'text-offset': [0, 1.15],
          'text-anchor': 'top',
          'text-optional': true,
          'text-max-width': 10,
        },
        paint: {
          'text-color': isDark ? '#cde5da' : '#345447',
          'text-halo-color': isDark ? '#0e1714' : '#fffdf9',
          'text-halo-width': 1.4,
        },
      })
      map.addLayer({
        id: 'vehicle-clusters',
        type: 'circle',
        source: 'vehicles',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': isDark ? '#1a2e3d' : '#dcecf4',
          'circle-stroke-color': isDark ? '#488db8' : '#fffdf9',
          'circle-stroke-width': 2,
          'circle-radius': ['step', ['get', 'point_count'], 15, 10, 18, 30, 22],
        },
      })
      map.addLayer({
        id: 'vehicle-cluster-count',
        type: 'symbol',
        source: 'vehicles',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-size': 11,
          'text-allow-overlap': true,
        },
        paint: { 'text-color': isDark ? '#c6e5f7' : '#15506e' },
      })
      const bindVehicleLayerEvents = (layerId: string) => {
        map.on('click', layerId, (event) => {
          if (modeRef.current !== 'bmtc') return
          const vehicleId = String(event.features?.[0]?.properties?.vehicleId ?? '')
          if (vehicleId) callbacks.current.onVehicle(vehicleId)
        })
        map.on('mouseenter', layerId, () => {
          if (modeRef.current === 'bmtc') map.getCanvas().style.cursor = 'pointer'
        })
        map.on('mouseleave', layerId, () => {
          if (modeRef.current === 'bmtc') map.getCanvas().style.cursor = ''
        })
      }

      const markerNames = ['bus-blue', 'bus-vajra', 'bus-purple', 'bus-ksrtc'] as const
      void Promise.all(
        markerNames.map(async (name) => [name, await loadVectorMarker(name)] as const),
      )
        .then((markers) => {
          if (mapRef.current !== map || !map.isStyleLoaded()) return
          for (const [name, image] of markers) {
            if (!map.hasImage(name)) map.addImage(name, image, { pixelRatio: 2 })
          }
          if (!map.getLayer('vehicle-icons')) {
            map.addLayer({
              id: 'vehicle-icons',
              type: 'symbol',
              source: 'vehicles',
              filter: ['!', ['has', 'point_count']],
              layout: {
                'icon-image': ['get', 'marker'],
                'icon-size': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  9,
                  0.34,
                  12,
                  0.43,
                  15,
                  0.56,
                  18,
                  0.7,
                ],
                'icon-rotate': ['get', 'bearing'],
                'icon-rotation-alignment': 'map',
                'icon-allow-overlap': false,
                'icon-ignore-placement': false,
                visibility: modeRef.current === 'bmtc' ? 'visible' : 'none',
              },
            })
            bindVehicleLayerEvents('vehicle-icons')
          }
        })
        .catch((error) => {
          console.error('Bus vector markers could not be loaded:', error)
          if (mapRef.current !== map || !map.isStyleLoaded()) return
          if (!map.getLayer('vehicle-fallback-dots')) {
            map.addLayer({
              id: 'vehicle-fallback-dots',
              type: 'circle',
              source: 'vehicles',
              filter: ['!', ['has', 'point_count']],
              layout: {
                visibility: modeRef.current === 'bmtc' ? 'visible' : 'none',
              },
              paint: {
                'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 5, 13, 7, 17, 9],
                'circle-color': '#1479c9',
                'circle-stroke-color': '#fffdf9',
                'circle-stroke-width': 2.5,
              },
            })
            bindVehicleLayerEvents('vehicle-fallback-dots')
          }
        })
      map.addLayer({
        id: 'user-ring',
        type: 'circle',
        source: 'user-location',
        paint: {
          'circle-radius': 13,
          'circle-color': '#2e79d4',
          'circle-opacity': 0.13,
          'circle-stroke-width': 1,
          'circle-stroke-color': '#2e79d4',
        },
      })
      map.addLayer({
        id: 'user-dot',
        type: 'circle',
        source: 'user-location',
        paint: {
          'circle-radius': 5,
          'circle-color': '#2e79d4',
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
        },
      })

      const clearStopClusterTooltip = () => {
        if (hoveredStopClusterId.current === null) return
        hoveredStopClusterId.current = null
        setStopClusterTooltip(null)
      }
      map.on('click', 'stop-clusters', (event) => {
        if (modeRef.current !== 'bmtc') return
        const feature = event.features?.[0]
        if (!feature) return
        clearStopClusterTooltip()
        const source = map.getSource('stops') as GeoJSONSource
        const clusterId = Number(feature.properties?.cluster_id)
        void source.getClusterExpansionZoom(clusterId).then((zoom) => {
          const coordinates = (feature.geometry as Point).coordinates as [number, number]
          map.easeTo({ center: coordinates, zoom })
        })
      })
      map.on('mousemove', 'stop-clusters', (event) => {
        if (modeRef.current !== 'bmtc') {
          clearStopClusterTooltip()
          return
        }
        const feature = event.features?.[0]
        if (!feature) {
          clearStopClusterTooltip()
          return
        }
        const clusterId = Number(feature.properties?.cluster_id)
        const count = Number(feature.properties?.point_count ?? 0)
        if (!count || hoveredStopClusterId.current === clusterId) return
        hoveredStopClusterId.current = clusterId
        const coordinates = (feature.geometry as Point).coordinates as [number, number]
        const projected = map.project(coordinates)
        const canvasWidth = map.getCanvas().clientWidth
        const x = Math.max(98, Math.min(canvasWidth - 98, projected.x))
        const placement = projected.y < 72 ? 'bottom' : 'top'
        setStopClusterTooltip({ x, y: projected.y, count, placement })
      })
      map.on('mouseleave', 'stop-clusters', clearStopClusterTooltip)
      map.on('movestart', () => {
        clearStopClusterTooltip()
        setMetroStationTooltip(null)
      })
      map.on('click', 'stop-dots', (event) => {
        if (modeRef.current !== 'bmtc') return
        const stopId = String(event.features?.[0]?.properties?.stopId ?? '')
        if (stopId) callbacks.current.onStop(stopId)
      })
      const expandVehicleCluster = (event: maplibregl.MapLayerMouseEvent) => {
        if (modeRef.current !== 'bmtc') return
        const feature = event.features?.[0]
        if (!feature) return
        const source = map.getSource('vehicles') as GeoJSONSource
        const clusterId = Number(feature.properties?.cluster_id)
        void source.getClusterExpansionZoom(clusterId).then((zoom) => {
          const coordinates = (feature.geometry as Point).coordinates as [number, number]
          map.easeTo({ center: coordinates, zoom })
        })
      }
      map.on('click', 'vehicle-clusters', expandVehicleCluster)
      map.on('click', 'vehicle-cluster-count', expandVehicleCluster)
      for (const layer of [
        'stop-clusters',
        'stop-dots',
        'stop-labels',
        'vehicle-clusters',
        'vehicle-cluster-count',
      ]) {
        map.on('mouseenter', layer, () => {
          if (modeRef.current === 'bmtc') map.getCanvas().style.cursor = 'pointer'
        })
        map.on('mouseleave', layer, () => {
          if (modeRef.current === 'bmtc') map.getCanvas().style.cursor = ''
        })
      }
      map.on('click', (event) => {
        if (modeRef.current !== 'metro') return
        const trainLayers = METRO_INTERACTIVE_TRAIN_LAYERS.filter((id) => map.getLayer(id))
        if (trainLayers.length) {
          const trainHits = map.queryRenderedFeatures(event.point, {
            layers: [...trainLayers],
          })
          const trainId = String(trainHits[0]?.properties?.trainId ?? '')
          if (trainId) {
            metroCallbacksRef.current.onSelectTrain?.(trainId)
            return
          }
        }
        const stationLayers = METRO_INTERACTIVE_STATION_LAYERS.filter((id) => map.getLayer(id))
        if (stationLayers.length) {
          const stationHits = map.queryRenderedFeatures(event.point, {
            layers: [...stationLayers],
          })
          const stationId = String(stationHits[0]?.properties?.stationId ?? '')
          if (stationId) {
            metroCallbacksRef.current.onSelectStation?.(stationId)
            return
          }
        }
        const lineLayers = METRO_INTERACTIVE_LINE_LAYERS.filter((id) => map.getLayer(id))
        if (lineLayers.length) {
          const lineHits = map.queryRenderedFeatures(event.point, {
            layers: [...lineLayers],
          })
          const lineId = String(lineHits[0]?.properties?.lineId ?? '')
          if (lineId) {
            metroCallbacksRef.current.onSelectLine?.(lineId)
          }
        }
      })
      map.on('mousemove', (event) => {
        if (modeRef.current !== 'metro') return
        const trainLayers = METRO_INTERACTIVE_TRAIN_LAYERS.filter((id) => map.getLayer(id))
        const trainHits = trainLayers.length
          ? map.queryRenderedFeatures(event.point, { layers: [...trainLayers] })
          : []
        if (trainHits[0]?.properties?.trainId) {
          map.getCanvas().style.cursor = 'pointer'
          setMetroStationTooltip(null)
          return
        }
        const stationLayers = METRO_INTERACTIVE_STATION_LAYERS.filter((id) => map.getLayer(id))
        const lineLayers = METRO_INTERACTIVE_LINE_LAYERS.filter((id) => map.getLayer(id))
        const stationHits = stationLayers.length
          ? map.queryRenderedFeatures(event.point, { layers: [...stationLayers] })
          : []
        if (stationHits[0]?.properties?.stationId) {
          map.getCanvas().style.cursor = 'pointer'
          const props = stationHits[0].properties
          const coords = (stationHits[0].geometry as Point).coordinates as [number, number]
          const projected = map.project(coords)
          const canvasWidth = map.getCanvas().clientWidth
          setMetroStationTooltip({
            x: Math.max(100, Math.min(canvasWidth - 100, projected.x)),
            y: projected.y,
            name: String(props.name ?? ''),
            isInterchange: Boolean(props.isInterchange),
            lines: String(props.lineShortNames ?? ''),
          })
          return
        }
        setMetroStationTooltip(null)
        const lineHits = lineLayers.length
          ? map.queryRenderedFeatures(event.point, { layers: [...lineLayers] })
          : []
        map.getCanvas().style.cursor = lineHits.length ? 'pointer' : ''
      })
      map.on('mouseout', () => setMetroStationTooltip(null))
      loadedMapRef.current = map
      setReady(true)
    })
    map.on('error', (event) => {
      if (event.error) console.warn('Map layer issue:', event.error.message)
    })

    return () => {
      loadedMapRef.current = null
      hoveredStopClusterId.current = null
      setStopClusterTooltip(null)
      map.remove()
      mapRef.current = null
    }
  }, [mapTheme])

  const activeRideCamera = mode === 'metro' ? metro?.ride?.camera : ride?.camera
  const activeRideLighting: RideLightingMode =
    (mode === 'metro' ? metro?.ride?.lighting : ride?.lighting) ??
    (mapTheme === 'dark' ? 'night' : 'day')

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map) return
    if (isRiding && !wasRiding.current) {
      const center = map.getCenter()
      returnView.current = {
        center: [center.lng, center.lat],
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      }
      orbitZoomRef.current = undefined
      orbitPitchRef.current = undefined
      orbitSpinRef.current = 0
      lookYawRef.current = 0
      lookPitchRef.current = 0
      smoothedCameraRef.current = undefined
      cameraKey.current = ''
      map.setMaxZoom(21.5)
      map.setMaxPitch(85)
      map.setCenterClampedToGround(false)
      wasRiding.current = true
    } else if (!isRiding && wasRiding.current) {
      wasRiding.current = false
      orbitZoomRef.current = undefined
      orbitPitchRef.current = undefined
      orbitInteractionUntilRef.current = 0
      lookYawRef.current = 0
      lookPitchRef.current = 0
      smoothedCameraRef.current = undefined
      smoothedBusPoseRef.current = undefined
      smoothedMetroElevRef.current = 0
      cameraKey.current = ''
      map.setMaxZoom(18)
      map.setMaxPitch(60)
      map.setCenterClampedToGround(true)
      map.setCenterElevation(0)
      if (Math.abs(lastFovRef.current - 36.87) > 0.1) {
        map.setVerticalFieldOfView(36.87)
        lastFovRef.current = 36.87
      }
      if (returnView.current) map.easeTo({ ...returnView.current, duration: 650 })
      returnView.current = undefined
    }
  }, [ready, isRiding])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || !isRiding) return

    const nativeBuildings = (map.getStyle().layers ?? [])
      .map((layer) => {
        const sl = 'source-layer' in layer ? layer['source-layer'] : undefined
        if (
          layer.type !== 'fill' ||
          !('source' in layer) ||
          typeof layer.source !== 'string' ||
          (sl !== 'building' && sl !== 'buildings')
        )
          return undefined
        return { id: layer.id, source: layer.source, sourceLayer: sl }
      })
      .filter((layer): layer is { id: string; source: string; sourceLayer: string } =>
        Boolean(layer),
      )
    const hiddenBuildingLayers: { id: string; prevOpacity: unknown }[] = []
    const buildingSource = nativeBuildings[0]
    const before = map.getStyle().layers?.find((layer) => layer.type === 'symbol')?.id

    for (const layer of nativeBuildings) {
      if (mode === 'metro') {
        // Keep CARTO building layers visible at opacity 0 so MapLibre keeps loading/retaining z15+ building tiles
        const prevOpacity = map.getPaintProperty(layer.id, 'fill-opacity')
        map.setPaintProperty(layer.id, 'fill-opacity', 0)
        hiddenBuildingLayers.push({ id: layer.id, prevOpacity })
      } else {
        map.setLayoutProperty(layer.id, 'visibility', 'none')
        hiddenBuildingLayers.push({ id: layer.id, prevOpacity: undefined })
      }
    }

    if (!map.getLayer('ride-atmosphere-veil')) {
      map.addLayer(
        {
          id: 'ride-atmosphere-veil',
          type: 'background',
          paint: {
            'background-color': '#0b1524',
            'background-opacity': 0,
          },
        },
        before,
      )
    }

    if (
      mode === 'bmtc' &&
      buildingSource?.source &&
      buildingSource.sourceLayer &&
      !map.getLayer('bmtc-ride-buildings')
    ) {
      map.addLayer(
        {
          id: 'bmtc-ride-buildings',
          type: 'fill-extrusion',
          source: buildingSource.source,
          'source-layer': buildingSource.sourceLayer,
          minzoom: 14,
          paint: {
            'fill-extrusion-color': mapTheme === 'dark' ? '#3d4c5c' : '#dad5cb',
            'fill-extrusion-height': ['coalesce', ['get', 'render_height'], ['get', 'height'], 8],
            'fill-extrusion-base': [
              'coalesce',
              ['get', 'render_min_height'],
              ['get', 'min_height'],
              0,
            ],
            'fill-extrusion-opacity': 0.72,
            'fill-extrusion-vertical-gradient': true,
          },
        },
        before,
      )
    }

    return () => {
      if (mapRef.current === map) {
        try {
          map.setSky(undefined as never)
        } catch {
          // Ignore if style already disposed
        }
        if (map.getLayer('bmtc-ride-buildings')) map.removeLayer('bmtc-ride-buildings')
        if (map.getLayer('ride-atmosphere-veil')) map.removeLayer('ride-atmosphere-veil')
        for (const item of hiddenBuildingLayers) {
          if (!map.getLayer(item.id)) continue
          if (item.prevOpacity !== undefined) {
            try {
              map.setPaintProperty(item.id, 'fill-opacity', item.prevOpacity as never)
            } catch {
              // Ignore if style disposed
            }
          } else {
            map.setLayoutProperty(item.id, 'visibility', 'visible')
          }
        }
      }
    }
  }, [isRiding, mapTheme, mode, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || !isRiding) return

    const skyByMode: Record<RideLightingMode, Parameters<MapInstance['setSky']>[0]> = {
      day: {
        'sky-color': '#6baee8',
        'horizon-color': '#d7eaf7',
        'fog-color': '#dcecf5',
        'sky-horizon-blend': 0.75,
        'horizon-fog-blend': 0.7,
        'fog-ground-blend': 0.35,
        'atmosphere-blend': 0.85,
      },
      sunset: {
        'sky-color': '#354b8c',
        'horizon-color': '#f59f6b',
        'fog-color': '#e8a882',
        'sky-horizon-blend': 0.82,
        'horizon-fog-blend': 0.8,
        'fog-ground-blend': 0.4,
        'atmosphere-blend': 0.9,
      },
      night: {
        'sky-color': '#081224',
        'horizon-color': '#233252',
        'fog-color': '#18243b',
        'sky-horizon-blend': 0.78,
        'horizon-fog-blend': 0.75,
        'fog-ground-blend': 0.45,
        'atmosphere-blend': 0.9,
      },
    }

    try {
      map.setSky(skyByMode[activeRideLighting])
    } catch {
      // Sky rendering unsupported in fallback style
    }

    if (map.getLayer('bmtc-ride-buildings')) {
      const buildingColor =
        activeRideLighting === 'night'
          ? '#2c3947'
          : activeRideLighting === 'sunset'
            ? '#9a8e94'
            : mapTheme === 'dark'
              ? '#495a6b'
              : '#dad5cb'
      map.setPaintProperty('bmtc-ride-buildings', 'fill-extrusion-color', buildingColor)
      map.setPaintProperty(
        'bmtc-ride-buildings',
        'fill-extrusion-opacity',
        activeRideCamera === 'map' ? 0.35 : 0.72,
      )
    }

    if (map.getLayer('ride-atmosphere-veil')) {
      const veilColor =
        activeRideLighting === 'night'
          ? '#07111e'
          : activeRideLighting === 'sunset'
            ? '#3d1f18'
            : '#eef4fa'
      const veilOpacity =
        mode === 'metro'
          ? activeRideLighting === 'night'
            ? 0.05
            : activeRideLighting === 'sunset'
              ? 0.06
              : 0
          : activeRideLighting === 'night'
            ? mapTheme === 'dark'
              ? 0.08
              : 0.46
            : activeRideLighting === 'sunset'
              ? mapTheme === 'dark'
                ? 0.14
                : 0.18
              : 0
      map.setPaintProperty('ride-atmosphere-veil', 'background-color', veilColor)
      map.setPaintProperty('ride-atmosphere-veil', 'background-opacity', veilOpacity)
    }

    // Synchronize basemap surface, parks, water, and roads with Day/Sunset/Night during Metro 3D Ride
    const styleLayers = map.getStyle()?.layers ?? []
    const savedPaint: { id: string; prop: 'background-color' | 'fill-color' | 'line-color'; value: unknown }[] = []
    if (mode === 'metro') {
      const setAndSave = (
        id: string,
        prop: 'background-color' | 'fill-color' | 'line-color',
        val: string,
      ) => {
        if (!map.getLayer(id)) return
        const prev = map.getPaintProperty(id, prop)
        savedPaint.push({ id, prop, value: prev })
        map.setPaintProperty(id, prop, val)
      }
      const palette =
        activeRideLighting === 'night'
          ? {
              bg: '#101926',
              park: '#162d2c',
              residential: '#142030',
              water: '#0c2036',
              minorRoad: '#213144',
              majorRoad: '#324861',
              roadCase: '#0b131e',
            }
          : activeRideLighting === 'sunset'
            ? {
                bg: '#c7b8a8',
                park: '#889e78',
                residential: '#bfb0a0',
                water: '#7594aa',
                minorRoad: '#dbd0c2',
                majorRoad: '#efe3d4',
                roadCase: '#8e7f72',
              }
            : {
                bg: '#e6e5df',
                park: '#c3dcb7',
                residential: '#deddd6',
                water: '#a5cde0',
                minorRoad: '#f6f5f1',
                majorRoad: '#ffffff',
                roadCase: '#b6b1a7',
              }

      setAndSave('background', 'background-color', palette.bg)
      for (const id of ['landcover', 'park_national_park', 'park_nature_reserve', 'landuse']) {
        setAndSave(id, 'fill-color', palette.park)
      }
      setAndSave('landuse_residential', 'fill-color', palette.residential)
      setAndSave('water', 'fill-color', palette.water)
      setAndSave('waterway', 'line-color', palette.water)

      for (const layer of styleLayers) {
        if (layer.type !== 'line') continue
        const id = layer.id
        if (id === 'road_path_areas') {
          setAndSave(id, 'line-color', palette.residential)
        } else if (id.startsWith('road_') || id.startsWith('bridge_') || id.startsWith('tunnel_')) {
          if (id.endsWith('_case') || id.endsWith('_case_noramp') || id.endsWith('_case_ramp')) {
            setAndSave(id, 'line-color', palette.roadCase)
          } else if (id.includes('minor') || id.includes('service') || id.includes('path')) {
            setAndSave(id, 'line-color', palette.minorRoad)
          } else if (id.includes('_fill')) {
            setAndSave(id, 'line-color', palette.majorRoad)
          }
        } else if (id === 'rail' || id === 'rail_dash' || id === 'tunnel_rail' || id === 'tunnel_rail_dash') {
          setAndSave(id, 'line-color', palette.roadCase)
        }
      }
    }

    return () => {
      if (mapRef.current === map && savedPaint.length > 0) {
        for (const item of savedPaint) {
          if (map.getLayer(item.id)) {
            try {
              map.setPaintProperty(item.id, item.prop, item.value as never)
            } catch {
              // Ignore if style changed
            }
          }
        }
      }
    }
  }, [activeRideCamera, activeRideLighting, isRiding, mapTheme, mode, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || loadedMapRef.current !== map) return
    const hideClutter = isRiding && activeRideCamera !== 'map'

    if (mode === 'bmtc') {
      for (const id of ['stop-clusters', 'stop-dots', 'stop-labels', 'vehicle-clusters', 'vehicle-cluster-count']) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', hideClutter ? 'none' : 'visible')
      }
      const markerLayer = map.getLayer('vehicle-icons')
        ? 'vehicle-icons'
        : map.getLayer('vehicle-fallback-dots')
          ? 'vehicle-fallback-dots'
          : undefined
      if (markerLayer) {
        if (ride && activeRideCamera !== 'map') {
          map.setFilter(markerLayer, [
            'all',
            ['!', ['has', 'point_count']],
            ['!=', ['get', 'vehicleId'], ride.vehicleId],
          ])
        } else {
          map.setFilter(markerLayer, ['!', ['has', 'point_count']])
        }
      }
    } else if (mode === 'metro') {
      for (const id of METRO_2D_RIDE_HIDE_LAYERS) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', hideClutter ? 'none' : 'visible')
      }
    }
  }, [activeRideCamera, isRiding, mode, ready, ride?.vehicleId])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || loadedMapRef.current !== map) return
    if (!isRiding || activeRideCamera === 'map') {
      map.dragPan.enable()
      map.dragRotate.enable()
      return
    }
    if (activeRideCamera === 'orbit') {
      map.dragPan.disable()
      map.dragRotate.enable()
    } else {
      map.dragPan.disable()
      map.dragRotate.disable()
    }
    return () => {
      if (mapRef.current === map) {
        map.dragPan.enable()
        map.dragRotate.enable()
      }
    }
  }, [activeRideCamera, isRiding, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || mode !== 'bmtc' || !ride) return
    let cancelled = false

    if (map.getLayer('bmtc-ride-bus')) {
      setRideLayerState('ready')
    } else {
      setRideLayerState('loading')
      void import('./ride3d')
        .then(({ createRideBusLayer }) => {
          if (
            cancelled ||
            mapRef.current !== map ||
            rideRef.current?.vehicleId !== ride.vehicleId ||
            map.getLayer('bmtc-ride-bus')
          )
            return
          map.addLayer(
            createRideBusLayer(() => {
              const currentRide = rideRef.current
              if (!currentRide) return undefined
              const pose = smoothedBusPoseRef.current
              if (pose && pose.id === currentRide.vehicleId) {
                return {
                  lat: pose.lat,
                  lon: pose.lon,
                  bearing: pose.bearing,
                  camera: currentRide.camera,
                  lighting: currentRide.lighting,
                }
              }
              const motion = motionRef.current.get(currentRide.vehicleId)
              if (!motion) return undefined
              return {
                lat: motion.lat,
                lon: motion.lon,
                bearing: motion.bearing,
                camera: currentRide.camera,
                lighting: currentRide.lighting,
              }
            }),
          )
          setRideLayerState('ready')
        })
        .catch((error: unknown) => {
          if (cancelled) return
          console.warn('The 3D bus layer could not be loaded:', error)
          setRideLayerState('error')
        })
    }

    return () => {
      cancelled = true
      if (mapRef.current === map) {
        if (map.getLayer('bmtc-ride-bus')) map.removeLayer('bmtc-ride-bus')
        const markerLayer = map.getLayer('vehicle-icons')
          ? 'vehicle-icons'
          : map.getLayer('vehicle-fallback-dots')
            ? 'vehicle-fallback-dots'
            : undefined
        if (markerLayer) map.setFilter(markerLayer, ['!', ['has', 'point_count']])
        setRideLayerState('idle')
      }
    }
  }, [mapTheme, mode, ready, ride?.vehicleId])

  useEffect(() => {
    if (mode !== 'metro') {
      metroFleetMotionRef.current?.clear()
      metroFleetMotionRef.current = undefined
      metroSampledTrainsRef.current = []
      return
    }
    if (!metroFleetMotionRef.current) {
      metroFleetMotionRef.current = createMetroFleetMotionEngine()
    }
    if (metro) {
      metroFleetMotionRef.current.setDeterministicEvaluator(
        metro.fleetEvaluator,
        metro.shapes,
        metro.lines,
      )
      metroSampledTrainsRef.current = metroFleetMotionRef.current.sampleAt(Date.now(), 0)
    }
  }, [metro?.fleetEvaluator, metro?.lines, metro?.shapes, mode])

  useEffect(() => {
    if (mode !== 'metro' || !metro || metro.fleetEvaluator) return
    if (!metroFleetMotionRef.current) {
      metroFleetMotionRef.current = createMetroFleetMotionEngine()
    }
    metroFleetMotionRef.current.updateSnapshot({
      trains: metro.fleetTrains ?? [],
      shapes: metro.shapes,
      lines: metro.lines,
      evaluatedAtMs: metro.fleetEvaluatedAtMs ?? Date.now(),
      status: metro.fleetStatus ?? 'ok',
    })
    metroSampledTrainsRef.current = metroFleetMotionRef.current.sampleAt(Date.now(), 0)
  }, [
    metro?.fleetEvaluatedAtMs,
    metro?.fleetEvaluator,
    metro?.fleetStatus,
    metro?.fleetTrains,
    metro?.lines,
    metro?.shapes,
    mode,
  ])

  useEffect(() => {
    const map = mapRef.current
    const metroJourneyId = metro?.selectedJourney?.id ?? ''
    const isFleetRide = Boolean(metro?.fleetRideActive)
    const activeTracks = isFleetRide
      ? (metro?.networkTracks ?? [])
      : (metro?.estimatorTracks ?? [])
    if (
      !ready ||
      !map ||
      mode !== 'metro' ||
      !metro?.ride ||
      (!isFleetRide && !metroJourneyId) ||
      activeTracks.length === 0
    ) {
      return
    }
    if (!isWebGLAvailable()) {
      setRideLayerState('error')
      metroCallbacksRef.current.onRideWebGLUnavailable?.()
      return
    }

    let cancelled = false
    const linesById = new Map(metro.lines.map((item) => [item.id, item]))
    const stationsById = new Map(metro.stations.map((item) => [item.id, item]))
    const selectedJourney = metro.selectedJourney
    const trackLinesPresent = new Set(activeTracks.map((t) => t.lineId))

    if (map.getLayer('metro-ride-3d')) {
      setRideLayerState('ready')
    } else {
      setRideLayerState('loading')
      void import('./features/metro/metro-ride3d')
        .then(({ createRideMetroLayer }) => {
          if (
            cancelled ||
            mapRef.current !== map ||
            modeRef.current !== 'metro' ||
            !metroRideRef.current ||
            map.getLayer('metro-ride-3d')
          ) {
            return
          }
          map.addLayer(
            createRideMetroLayer({
              tracks: activeTracks,
              contextTracks: isFleetRide ? undefined : metro.networkTracks,
              linesById,
              stationsById,
              map,
              isDark: mapTheme === 'dark',
              getRideState: () => {
                const currentRide = metroRideRef.current
                if (!currentRide) return undefined

                if (metroFleetRideRef.current) {
                  const sampled =
                    metroFleetMotionRef.current?.sampleAt(Date.now(), 0) ??
                    metroSampledTrainsRef.current
                  const visibleSampled = sampled.filter((t) => trackLinesPresent.has(t.record.lineId))
                  const activeList = visibleSampled.length > 0 ? visibleSampled : sampled
                  if (activeList.length === 0) return undefined

                  const selectedId =
                    metroSelectedTrainRef.current || metroFollowTrainRef.current
                  const selected =
                    activeList.find((t) => t.record.id === selectedId) ?? activeList[0]!
                  const nextName = selected.record.nextStationId
                    ? stationsById.get(selected.record.nextStationId)?.name
                    : undefined
                  const destLabel =
                    selected.record.headsign || nextName || 'NAMMA METRO'

                  return {
                    camera: currentRide.camera,
                    cars: selected.cars,
                    activeLineId: selected.record.lineId,
                    activeLegIndex: 0,
                    lighting: currentRide.lighting,
                    destinationLabel: destLabel,
                    focusOrigin: { lat: selected.lat, lon: selected.lon },
                    trains: activeList.map((t) => {
                      const tNext = t.record.nextStationId
                        ? stationsById.get(t.record.nextStationId)?.name
                        : undefined
                      return {
                        id: t.record.id,
                        lineId: t.record.lineId,
                        cars: t.cars,
                        isSelected: t.record.id === selected.record.id,
                        destinationLabel: t.record.headsign || tNext || 'NAMMA METRO',
                      }
                    }),
                  }
                }

                const live = metroLiveRef.current?.()
                if (!live) return undefined
                const activeLeg = selectedJourney?.legs[live.state.activeLegIndex]
                const legDestName = activeLeg
                  ? stationsById.get(activeLeg.alightStationId)?.name
                  : undefined
                const leadCar = live.cars[0]
                const fleetSampled =
                  metroFleetMotionRef.current?.sampleAt(Date.now(), 0) ??
                  metroSampledTrainsRef.current
                const extraFleetTrains = fleetSampled
                  .filter((t) => {
                    if (!trackLinesPresent.has(t.record.lineId)) return false
                    if (live.state.tripId && t.record.tripId === live.state.tripId) return false
                    if (
                      leadCar &&
                      geoDistanceMeters(
                        { lat: leadCar.lat, lon: leadCar.lon },
                        { lat: t.lat, lon: t.lon },
                      ) < 120
                    ) {
                      return false
                    }
                    return true
                  })
                  .map((t) => ({
                    id: t.record.id,
                    lineId: t.record.lineId,
                    cars: t.cars,
                    isSelected: false,
                  }))

                return {
                  camera: currentRide.camera,
                  cars: live.cars,
                  activeLineId: live.state.activeLineId,
                  activeLegIndex: live.state.activeLegIndex,
                  lighting: currentRide.lighting,
                  destinationLabel: legDestName ?? 'NAMMA METRO',
                  trains:
                    extraFleetTrains.length > 0
                      ? [
                          {
                            id: '__journey__',
                            lineId: live.state.activeLineId ?? '',
                            cars: live.cars,
                            isSelected: false,
                            destinationLabel: legDestName ?? 'NAMMA METRO',
                          },
                          ...extraFleetTrains,
                        ]
                      : undefined,
                }
              },
              onInitError: () => {
                if (cancelled) return
                setRideLayerState('error')
                metroCallbacksRef.current.onRideWebGLUnavailable?.()
              },
            }),
          )
          setRideLayerState('ready')
        })
        .catch((error: unknown) => {
          if (cancelled) return
          console.warn('The 3D Metro layer could not be loaded:', error)
          setRideLayerState('error')
          metroCallbacksRef.current.onRideWebGLUnavailable?.()
        })
    }

    return () => {
      cancelled = true
      if (mapRef.current === map) {
        if (map.getLayer('metro-ride-3d')) map.removeLayer('metro-ride-3d')
        setRideLayerState('idle')
      }
    }
  }, [
    mapTheme,
    metro?.estimatorTracks,
    metro?.fleetRideActive,
    metro?.lines,
    metro?.networkTracks,
    metro?.selectedJourney?.id,
    Boolean(metro?.ride),
    mode,
    ready,
  ])

  useEffect(() => {
    const map = mapRef.current
    const bmtcId = ride?.vehicleId ?? followVehicleId
    const metroJourneyId = metro?.selectedJourney?.id ?? ''
    const hasJourneyTracking = Boolean((metro?.followActive || (metro?.ride && !metro?.fleetRideActive)) && metroJourneyId)
    const hasFleetTracking = Boolean(metro?.followTrainId || (metro?.ride && metro?.fleetRideActive))
    const hasFleetTrains = (metro?.fleetTrains?.length ?? 0) > 0
    const active =
      ready &&
      map &&
      ((mode === 'bmtc' && Boolean(bmtcId)) ||
        (mode === 'metro' && (hasJourneyTracking || hasFleetTracking || hasFleetTrains)))

    if (!active || !map) {
      if (map && mode === 'metro') {
        const trainSource = map.getSource('metro-train-marker') as GeoJSONSource | undefined
        trainSource?.setData(empty)
      }
      return
    }

    const linesById = new Map((metro?.lines ?? []).map((item) => [item.id, item]))
    const stationsById = new Map((metro?.stations ?? []).map((item) => [item.id, item]))
    const journeyTracks = metro?.estimatorTracks ?? []
    const networkTracks = metro?.networkTracks ?? []
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    const canvas = map.getCanvas()
    followPausedByPanRef.current = false
    let last2dMarkerUpdate = 0
    let last2dFleetUpdate = 0

    const currentRideCam = (): RideCamera | undefined =>
      mode === 'metro' ? metroRideRef.current?.camera : rideRef.current?.camera

    const onPointerDown = (event: PointerEvent) => {
      activePointers.current.add(event.pointerId)
      pointerDown.current = true
      dragPrevRef.current = { x: event.clientX, y: event.clientY }
      if (currentRideCam() === 'orbit') {
        orbitInteractionUntilRef.current = performance.now() + 1400
      }
      if (!currentRideCam()) followPausedByPanRef.current = true
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!pointerDown.current || !dragPrevRef.current) return
      const cam = currentRideCam()
      if (cam === 'orbit') {
        orbitInteractionUntilRef.current = performance.now() + 1400
        return
      }
      if (!cam || cam === 'map') return
      const dx = event.clientX - dragPrevRef.current.x
      const dy = event.clientY - dragPrevRef.current.y
      dragPrevRef.current = { x: event.clientX, y: event.clientY }
      lookYawRef.current = Math.max(-55, Math.min(55, lookYawRef.current + dx * 0.2))
      lookPitchRef.current = Math.max(-18, Math.min(20, lookPitchRef.current - dy * 0.14))
    }

    const onPointerUp = (event: PointerEvent) => {
      activePointers.current.delete(event.pointerId)
      pointerDown.current = activePointers.current.size > 0
      if (pointerDown.current) return
      dragPrevRef.current = null
      if (currentRideCam() === 'orbit') {
        orbitOffset.current = shortestAngle(
          map.getBearing() - lastRideHeading.current - orbitSpinRef.current,
        )
        orbitZoomRef.current = map.getZoom()
        orbitPitchRef.current =
          modeRef.current === 'metro'
            ? Math.max(24, Math.min(76, map.getPitch()))
            : map.getPitch()
        orbitInteractionUntilRef.current = performance.now() + 1400
      }
    }

    const onWheel = (event: WheelEvent) => {
      if (currentRideCam() === 'orbit') {
        event.preventDefault()
        event.stopPropagation()
        const minZoom = modeRef.current === 'metro' ? 16.8 : 17.2
        const maxZoom = modeRef.current === 'metro' ? 20.6 : 20.8
        const baseZoom = orbitZoomRef.current ?? map.getZoom()
        const delta = Math.sign(event.deltaY) * Math.min(0.65, Math.abs(event.deltaY) * 0.0028)
        orbitZoomRef.current = Math.max(minZoom, Math.min(maxZoom, baseZoom - delta))
        orbitInteractionUntilRef.current = performance.now() + 1500
      }
    }

    const onDblClick = () => {
      lookYawRef.current = 0
      lookPitchRef.current = 0
      orbitOffset.current = 0
      orbitZoomRef.current = undefined
      orbitPitchRef.current = undefined
      orbitInteractionUntilRef.current = 0
      followPausedByPanRef.current = false
    }

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    canvas.addEventListener('dblclick', onDblClick)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)

    let frame = 0
    let prevNow = performance.now()
    let prevPosKey = ''
    let lastTelemetryMs = 0
    let lastMilestoneKey = ''
    let lastFleetTelemetryMs = 0
    let lastFleetMilestoneKey = ''

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick)
      const dtSec = Math.min(0.05, Math.max(0.001, (now - prevNow) / 1000))
      prevNow = now
      if (document.visibilityState !== 'visible') return

      let point: { lat: number; lon: number; bearing?: number } | undefined
      let camera: RideCamera | undefined
      let windowSide: WindowSide = 'right'
      let baseElev = 0
      let trackPitchRad = 0
      let consistMidOffset = -14
      let cabForward = 8.4
      let windowCoachOffset = -16.5
      let windowLateral = 1.66
      let travelDistance = 0
      let isMoving = false
      let nextKey = ''

      if (mode === 'metro') {
        const wallNowMs = Date.now()
        const sampledFleet = metroFleetMotionRef.current
          ? metroFleetMotionRef.current.sampleAt(wallNowMs, dtSec)
          : []
        metroSampledTrainsRef.current = sampledFleet

        const isJourneyMode =
          (metroFollowRef.current || (Boolean(metroRideRef.current) && !metroFleetRideRef.current)) &&
          Boolean(metroJourneyId)
        const isFleetMode =
          !isJourneyMode &&
          (Boolean(metroFollowTrainRef.current) ||
            (Boolean(metroRideRef.current) && metroFleetRideRef.current))

        const rideCam = metroRideRef.current?.camera
        const hide2dFleet = Boolean(metroRideRef.current)
        const fleetSyncIntervalMs = isFleetMode ? 33 : 50
        if (!hide2dFleet && now - last2dFleetUpdate >= fleetSyncIntervalMs) {
          last2dFleetUpdate = now
          const fleetSource = map.getSource('metro-fleet-trains') as GeoJSONSource | undefined
          if (fleetSource) {
            const interpolatedRecords: MetroLiveTrainRecord[] = sampledFleet.map((t) => ({
              ...t.record,
              lat: t.lat,
              lon: t.lon,
              bearing: t.bearing,
            }))
            fleetSource.setData(
              buildMetroFleetGeoJson(
                interpolatedRecords,
                linesById,
                metroSelectedTrainRef.current,
                false,
                stationsById,
              ),
            )
          }
        }

        // Push throttled live telemetry for the selected/followed fleet train so HUD cards stay in sync
        const activeFleetHudId = metroSelectedTrainRef.current || metroFollowTrainRef.current
        if (activeFleetHudId && metroCallbacksRef.current.onFleetTrainTelemetry) {
          const hudTrain = sampledFleet.find((t) => t.record.id === activeFleetHudId)
          if (hudTrain) {
            const fleetMilestoneKey = `${hudTrain.record.id}:${hudTrain.record.status}:${hudTrain.record.direction}:${hudTrain.record.reversalPhase ?? ''}:${hudTrain.record.currentStationId ?? ''}:${hudTrain.record.nextStationId ?? ''}`
            if (fleetMilestoneKey !== lastFleetMilestoneKey || now - lastFleetTelemetryMs >= 500) {
              lastFleetMilestoneKey = fleetMilestoneKey
              lastFleetTelemetryMs = now
              metroCallbacksRef.current.onFleetTrainTelemetry({
                ...hudTrain.record,
                lat: hudTrain.lat,
                lon: hudTrain.lon,
                bearing: hudTrain.bearing,
              })
            }
          }
        }

        if (isJourneyMode) {
          const live = metroLiveRef.current?.()
          if (!live) return

          camera = rideCam
          windowSide = metroRideRef.current?.windowSide ?? 'right'

          // Keep React HUD telemetry decoupled from 60fps animation: emit ~1Hz or on station/status changes
          const milestoneKey = `${live.state.status}:${live.state.currentStationId ?? ''}:${live.state.nextStationId ?? ''}:${live.state.activeLegIndex}`
          if (
            metroCallbacksRef.current.onTrackingTelemetry &&
            (milestoneKey !== lastMilestoneKey || now - lastTelemetryMs >= 1000)
          ) {
            lastMilestoneKey = milestoneKey
            lastTelemetryMs = now
            metroCallbacksRef.current.onTrackingTelemetry(live.state)
          }

          // Keep 2D train marker fresh in 2D Follow and in geographical Map camera mode
          const show2dMarker = !camera || camera === 'map'
          if (show2dMarker && now - last2dMarkerUpdate >= 60) {
            last2dMarkerUpdate = now
            const trainSource = map.getSource('metro-train-marker') as GeoJSONSource | undefined
            trainSource?.setData(buildMetroTrainGeoJson(live.state, linesById, false))
          } else if (!show2dMarker && now - last2dMarkerUpdate >= 250) {
            last2dMarkerUpdate = now
            const trainSource = map.getSource('metro-train-marker') as GeoJSONSource | undefined
            trainSource?.setData(empty)
          }

          if (live.state.trackingSource === 'UNAVAILABLE' || !live.state.position) return
          point = live.state.position
          const activeLegTrack = journeyTracks[live.state.activeLegIndex]
          const legElevSample = activeLegTrack?.elevationSampler?.sampleAt(
            live.state.activeLegDistanceMeters,
          )
          const targetElev =
            live.cars[0]?.zMeters ??
            (legElevSample
              ? legElevSample.metroZ + 0.18
              : activeLegTrack?.grade === 'elevated'
                ? 10.18
                : 0.36)
          smoothedMetroElevRef.current = dampScalar(smoothedMetroElevRef.current, targetElev, 6, dtSec)
          baseElev = smoothedMetroElevRef.current
          trackPitchRad = live.cars[0]?.pitchRad ?? legElevSample?.pitchRad ?? 0
          consistMidOffset = -16.5
          cabForward = 9.0
          travelDistance = live.state.activeLegDistanceMeters
          isMoving = live.state.status === 'IN_PROGRESS'
          nextKey = `metro:${metroJourneyId}:${camera ?? 'follow'}`
        } else if (isFleetMode) {
          const targetTrainId = metroFollowTrainRef.current || metroSelectedTrainRef.current
          const targetTrain =
            sampledFleet.find((t) => t.record.id === targetTrainId) ?? sampledFleet[0]
          if (!targetTrain) return

          camera = metroFleetRideRef.current ? rideCam : undefined
          windowSide = metroRideRef.current?.windowSide ?? 'right'
          point = {
            lat: targetTrain.lat,
            lon: targetTrain.lon,
            bearing: targetTrain.bearing,
          }
          const lineTrack = networkTracks.find((t) => t.lineId === targetTrain.record.lineId)
          const fleetElevSample = lineTrack
            ? sampleTrackElevationAtGeo(
                lineTrack.coords,
                lineTrack.cumDistMeters,
                lineTrack.elevationSampler,
                targetTrain.lon,
                targetTrain.lat,
              )
            : undefined
          const targetElev = fleetElevSample
            ? fleetElevSample.metroZ + 0.18
            : lineTrack?.grade === 'elevated'
              ? 10.18
              : 0.36
          smoothedMetroElevRef.current = dampScalar(smoothedMetroElevRef.current, targetElev, 6, dtSec)
          baseElev = smoothedMetroElevRef.current
          if (fleetElevSample && lineTrack) {
            // Use the projected centerline distance (not directional track distMeters,
            // which is reversed on RETURN trains) so elevation ramp pitch sign is exact.
            const trackBearing = sampleTrackPolyline(
              lineTrack.coords,
              lineTrack.cumDistMeters,
              fleetElevSample.distMeters,
            ).bearing
            const sameDir =
              Math.abs(shortestAngleDelta((targetTrain.bearing ?? trackBearing) - trackBearing)) <=
              90
            trackPitchRad = sameDir ? fleetElevSample.pitchRad : -fleetElevSample.pitchRad
          }
          consistMidOffset = -16.5
          cabForward = 9.0
          travelDistance = targetTrain.distMeters ?? 0
          isMoving = targetTrain.record.status === 'IN_PROGRESS'
          nextKey = `metro-fleet:${targetTrain.record.id}:${camera ?? 'follow'}`
        } else {
          // Idle 2D exploration: fleet trains glide smoothly without overriding user camera.
          return
        }
      } else if (bmtcId) {
        const motion = motionRef.current.get(bmtcId)
        if (!motion) return
        const displaySeconds =
          mapTimestampRef.current === null || mapTimestampRef.current === undefined
            ? Date.now() / 1000
            : mapTimestampRef.current / 1000
        const elapsed = Math.max(0, Math.min(18, displaySeconds - motion.timestamp))
        const rawTarget =
          motion.speed !== undefined && motion.bearing !== undefined && elapsed > 0
            ? advancePosition(motion.lat, motion.lon, motion.bearing, motion.speed * elapsed)
            : { lat: motion.lat, lon: motion.lon }
        const rawBearing = motion.bearing ?? map.getBearing()

        // Smoothly blend incoming 20s GPS updates to avoid abrupt jumps while preserving true position
        const prevPose = smoothedBusPoseRef.current
        if (
          !prevPose ||
          prevPose.id !== bmtcId ||
          distanceMeters(prevPose, rawTarget) > 400
        ) {
          smoothedBusPoseRef.current = {
            id: bmtcId,
            lat: rawTarget.lat,
            lon: rawTarget.lon,
            bearing: rawBearing,
          }
        } else {
          smoothedBusPoseRef.current = {
            id: bmtcId,
            lat: dampScalar(prevPose.lat, rawTarget.lat, 3.6, dtSec),
            lon: dampScalar(prevPose.lon, rawTarget.lon, 3.6, dtSec),
            bearing: dampAngle(prevPose.bearing, rawBearing, 4.8, dtSec),
          }
        }

        const busPose = smoothedBusPoseRef.current
        point = { lat: busPose.lat, lon: busPose.lon, bearing: busPose.bearing }
        camera = rideRef.current?.vehicleId === bmtcId ? rideRef.current.camera : undefined
        windowSide = rideRef.current?.windowSide ?? 'right'
        consistMidOffset = 0
        cabForward = 6.0
        windowCoachOffset = 0
        windowLateral = 1.4
        isMoving = (motion.speed ?? 0) > 0.5
        nextKey = `bmtc:${bmtcId}:${camera ?? 'follow'}`
      }

      if (!point) return

      const posKey = `${point.lat.toFixed(6)},${point.lon.toFixed(6)},${(point.bearing ?? 0).toFixed(2)}`
      const vehicleMoved = posKey !== prevPosKey
      prevPosKey = posKey

      // Trigger repaint for 3D Three.js layers even when pointer is held or camera is still
      if (camera && (vehicleMoved || mode === 'metro')) {
        map.triggerRepaint()
      }

      const isOrbitDragging = pointerDown.current && camera === 'orbit'
      if (pointerDown.current && !isOrbitDragging) return
      if (!camera && followPausedByPanRef.current) return

      lastRideHeading.current = point.bearing ?? map.getBearing()
      if (camera === 'orbit' && !reducedMotion && now >= orbitInteractionUntilRef.current) {
        orbitSpinRef.current = (orbitSpinRef.current + dtSec * 10) % 360
      }

      if (cameraKey.current !== nextKey) {
        cameraKey.current = nextKey
        lookYawRef.current = 0
        lookPitchRef.current = 0
        transitionBlendRef.current = 0
        if (!smoothedCameraRef.current) {
          const c = map.getCenter()
          smoothedCameraRef.current = {
            center: [c.lng, c.lat],
            zoom: map.getZoom(),
            bearing: map.getBearing(),
            pitch: map.getPitch(),
            fov: lastFovRef.current,
            elevation: baseElev,
          }
        }
      }

      transitionBlendRef.current = Math.min(1, transitionBlendRef.current + dtSec / 0.65)

      const target = computeRideCameraTarget({
        point,
        camera,
        mode,
        currentBearing: map.getBearing(),
        orbitOffset: orbitOffset.current,
        orbitSpinDegrees: orbitSpinRef.current,
        orbitZoom: orbitZoomRef.current,
        orbitPitch: orbitPitchRef.current,
        lookYaw: lookYawRef.current,
        lookPitch: lookPitchRef.current,
        windowSide,
        baseElevationMeters: baseElev,
        pitchRad: trackPitchRad,
        consistMidOffsetMeters: consistMidOffset,
        cabForwardMeters: cabForward,
        windowCoachOffsetMeters: windowCoachOffset,
        windowLateralMeters: windowLateral,
        viewportWidth: map.getCanvas().clientWidth || 1280,
        viewportHeight: map.getCanvas().clientHeight || 800,
        travelDistanceMeters: travelDistance,
        isMoving,
        reducedMotion,
      })

      const prevCam = smoothedCameraRef.current ?? target
      const nextCam = smoothRideCameraPose(prevCam, target, dtSec, {
        transitionProgress: transitionBlendRef.current,
        reducedMotion,
      })
      if (isOrbitDragging) {
        nextCam.bearing = map.getBearing()
        nextCam.pitch = map.getPitch()
        nextCam.zoom = map.getZoom()
      }
      smoothedCameraRef.current = nextCam

      if (Math.abs(nextCam.fov - lastFovRef.current) > 0.05) {
        map.setVerticalFieldOfView(nextCam.fov)
        lastFovRef.current = nextCam.fov
      }

      const curCenter = map.getCenter()
      const poseChanged =
        Math.abs(curCenter.lng - nextCam.center[0]) > 1e-7 ||
        Math.abs(curCenter.lat - nextCam.center[1]) > 1e-7 ||
        Math.abs(map.getZoom() - nextCam.zoom) > 0.0004 ||
        Math.abs(shortestAngle(map.getBearing() - nextCam.bearing)) > 0.015 ||
        Math.abs(map.getPitch() - nextCam.pitch) > 0.015 ||
        Math.abs(map.getCenterElevation() - nextCam.elevation) > 0.01

      if (poseChanged) {
        map.jumpTo({
          center: nextCam.center,
          zoom: nextCam.zoom,
          bearing: nextCam.bearing,
          pitch: nextCam.pitch,
          elevation: nextCam.elevation,
        })
      }
    }

    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('dblclick', onDblClick)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      activePointers.current.clear()
      pointerDown.current = false
      dragPrevRef.current = null
    }
  }, [
    followVehicleId,
    metro?.estimatorTracks,
    metro?.followActive,
    metro?.followTrainId,
    metro?.fleetRideActive,
    Boolean(metro?.fleetTrains?.length),
    metro?.lines,
    metro?.networkTracks,
    metro?.ride?.camera,
    metro?.ride?.windowSide,
    metro?.selectedJourney?.id,
    metro?.stations,
    mode,
    ready,
    ride?.camera,
    ride?.vehicleId,
    ride?.windowSide,
  ])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || loadedMapRef.current !== map) return
    const isDark = mapTheme === 'dark'
    if (mode === 'metro') {
      for (const id of BMTC_LAYER_IDS) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none')
      }
      hoveredStopClusterId.current = null
      setStopClusterTooltip(null)
      ensureMetroLayers(map, isDark)
      if (isRiding && activeRideCamera !== 'map') {
        for (const id of METRO_2D_RIDE_HIDE_LAYERS) {
          if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none')
        }
      }
    } else {
      setMetroStationTooltip(null)
      lastFocusedMetroLineRef.current = ''
      lastFocusedMetroStationRef.current = ''
      lastFocusedMetroJourneyRef.current = ''
      removeMetroLayersAndSources(map)
      for (const id of BMTC_LAYER_IDS) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible')
      }
    }
  }, [mapTheme, mode, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || loadedMapRef.current !== map || mode !== 'metro' || !metro) return
    ensureMetroLayers(map, mapTheme === 'dark')
    if (isRiding && activeRideCamera !== 'map') {
      for (const id of METRO_2D_RIDE_HIDE_LAYERS) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none')
      }
    }
    const linesById = new Map(metro.lines.map((item) => [item.id, item]))
    updateMetroLayerData(map, {
      lines: buildMetroLinesGeoJson(
        metro.lines,
        metro.shapes,
        metro.activeFilters,
        metro.selectedLineId,
        Boolean(metro.selectedJourney),
      ),
      selectedLine: buildMetroSelectedLineGeoJson(metro.lines, metro.shapes, metro.selectedLineId),
      stations: buildMetroStationsGeoJson(
        metro.stations,
        linesById,
        metro.activeFilters,
        metro.selectedStationId,
        metro.selectedLineId,
        metro.segments,
      ),
    })
  }, [
    mapTheme,
    metro?.activeFilters,
    metro?.lines,
    metro?.segments,
    metro?.selectedJourney,
    metro?.selectedLineId,
    metro?.selectedStationId,
    metro?.shapes,
    metro?.stations,
    mode,
    ready,
  ])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || loadedMapRef.current !== map || mode !== 'metro' || !metro) return
    const linesById = new Map(metro.lines.map((item) => [item.id, item]))
    const stationsById = new Map(metro.stations.map((item) => [item.id, item]))
    const journeyGeo = buildMetroJourneyGeoJson(
      metro.selectedJourney,
      linesById,
      stationsById,
      metro.shapes,
      metro.followActive || metro.ride ? metro.trackingSnapshot : undefined,
    )
    updateMetroLayerData(map, {
      journeyRoute: journeyGeo.route,
      journeyStops: journeyGeo.stops,
    })
  }, [
    metro?.followActive,
    metro?.lines,
    metro?.ride,
    metro?.selectedJourney,
    metro?.shapes,
    metro?.stations,
    metro?.trackingSnapshot?.currentStationId,
    metro?.trackingSnapshot?.nextStationId,
    metro?.trackingSnapshot?.status,
    mode,
    ready,
  ])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || loadedMapRef.current !== map || mode !== 'metro' || !metro) return
    const emptyPoints: FeatureCollection<Point> = { type: 'FeatureCollection', features: [] }
    if (!metro.followActive && !metro.ride) {
      updateMetroLayerData(map, { train: emptyPoints })
      return
    }
    if (metro.ride && metro.ride.camera !== 'map') {
      updateMetroLayerData(map, { train: emptyPoints })
    }
  }, [metro?.followActive, metro?.ride?.camera, Boolean(metro?.ride), mode, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || loadedMapRef.current !== map || mode !== 'metro' || !metro) return
    const hideMarkers = Boolean(metro.ride)
    if (hideMarkers) {
      if (lastFleetHiddenRef.current) return
      lastFleetHiddenRef.current = true
      updateMetroLayerData(map, {
        fleetTrains: { type: 'FeatureCollection', features: [] },
      })
      return
    }
    lastFleetHiddenRef.current = false
    const linesById = new Map(metro.lines.map((item) => [item.id, item]))
    const stationsById = new Map(metro.stations.map((item) => [item.id, item]))
    const liveSampled = metroFleetMotionRef.current?.sampleAt(Date.now(), 0)
    const records: MetroLiveTrainRecord[] =
      liveSampled && liveSampled.length > 0
        ? liveSampled.map((t) => ({ ...t.record, lat: t.lat, lon: t.lon, bearing: t.bearing }))
        : (metro.fleetTrains ?? [])
    updateMetroLayerData(map, {
      fleetTrains: buildMetroFleetGeoJson(
        records,
        linesById,
        metro.selectedTrainId ?? '',
        false,
        stationsById,
      ),
    })
  }, [
    metro?.fleetTrains,
    metro?.lines,
    metro?.ride,
    metro?.selectedTrainId,
    metro?.stations,
    mode,
    ready,
  ])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || mode !== 'metro' || !metro) return
    const selectedId = metro.selectedTrainId ?? ''
    if (!selectedId) {
      lastFocusedMetroTrainRef.current = ''
      return
    }
    if (lastFocusedMetroTrainRef.current === selectedId) return
    lastFocusedMetroTrainRef.current = selectedId
    if (metro.followTrainId || metro.ride || metro.followActive || pointerDown.current) return
    const sampled = metroFleetMotionRef.current?.getTrainById(selectedId)
    const target = sampled ?? metro.fleetTrains?.find((train) => train.id === selectedId)
    if (!target) return
    map.easeTo({
      center: [target.lon, target.lat],
      zoom: Math.max(map.getZoom(), 14.2),
      padding: mapPadding(map, sidebarCollapsed),
      duration: 600,
    })
  }, [
    metro?.fleetTrains,
    metro?.followActive,
    metro?.followTrainId,
    metro?.ride,
    metro?.selectedTrainId,
    mode,
    ready,
    sidebarCollapsed,
  ])

  useEffect(() => {
    const map = mapRef.current
    const resetCount = metro?.cameraResetCount ?? 0
    if (!ready || !map || mode !== 'metro' || resetCount === 0) return
    if (lastHandledCameraResetRef.current === resetCount) return
    lastHandledCameraResetRef.current = resetCount

    lookYawRef.current = 0
    lookPitchRef.current = 0
    orbitOffset.current = 0
    orbitZoomRef.current = undefined
    orbitPitchRef.current = undefined
    orbitInteractionUntilRef.current = 0
    followPausedByPanRef.current = false
    transitionBlendRef.current = 0

    if (!metro?.ride) {
      const targetId = metro?.followTrainId || metro?.selectedTrainId || ''
      const sampled = targetId ? metroFleetMotionRef.current?.getTrainById(targetId) : undefined
      const target =
        sampled ??
        (targetId ? metro?.fleetTrains?.find((train) => train.id === targetId) : undefined)
      if (target) {
        map.easeTo({
          center: [target.lon, target.lat],
          zoom: Math.max(map.getZoom(), 14.8),
          bearing: 0,
          pitch: 0,
          padding: mapPadding(map, sidebarCollapsed),
          duration: 500,
        })
      }
    }
  }, [
    metro?.cameraResetCount,
    metro?.fleetTrains,
    metro?.followTrainId,
    metro?.ride,
    metro?.selectedTrainId,
    mode,
    ready,
    sidebarCollapsed,
  ])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || mode !== 'metro' || !metro) return
    const journeyId = metro.selectedJourney?.id ?? ''
    if (!journeyId) {
      lastFocusedMetroJourneyRef.current = ''
      return
    }
    if (lastFocusedMetroJourneyRef.current === journeyId) return
    lastFocusedMetroJourneyRef.current = journeyId
    const stationsById = new Map(metro.stations.map((item) => [item.id, item]))
    const bounds = getMetroJourneyBounds(metro.selectedJourney, stationsById, metro.shapes)
    if (!bounds) return
    map.fitBounds(bounds, {
      padding: mapPadding(map, sidebarCollapsed),
      maxZoom: 14.2,
      duration: 750,
    })
  }, [metro?.selectedJourney, metro?.shapes, metro?.stations, mode, ready, sidebarCollapsed])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || mode !== 'metro' || !metro) return
    if (!metro.selectedStationId) {
      lastFocusedMetroStationRef.current = ''
      return
    }
    if (lastFocusedMetroStationRef.current === metro.selectedStationId) return
    const station = metro.stations.find((item) => item.id === metro.selectedStationId)
    if (!station) return
    lastFocusedMetroStationRef.current = metro.selectedStationId
    map.flyTo({
      center: [station.lon, station.lat],
      zoom: Math.max(map.getZoom(), 14.2),
      padding: mapPadding(map, sidebarCollapsed),
      duration: 700,
    })
  }, [metro?.selectedStationId, metro?.stations, mode, ready, sidebarCollapsed])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || mode !== 'metro' || !metro) return
    if (!metro.selectedLineId) {
      lastFocusedMetroLineRef.current = ''
      return
    }
    if (metro.selectedStationId || lastFocusedMetroLineRef.current === metro.selectedLineId) return
    lastFocusedMetroLineRef.current = metro.selectedLineId
    const bounds = getMetroLinesBounds(metro.lines, metro.shapes, metro.selectedLineId)
    if (!bounds) return
    map.fitBounds(bounds, {
      padding: mapPadding(map, sidebarCollapsed),
      maxZoom: 13.5,
      duration: 750,
    })
  }, [
    metro?.lines,
    metro?.selectedLineId,
    metro?.selectedStationId,
    metro?.shapes,
    mode,
    ready,
    sidebarCollapsed,
  ])

  useEffect(() => {
    if (!ready || !mapRef.current) return
    const source = mapRef.current.getSource('stops') as GeoJSONSource | undefined
    source?.setData(
      mode === 'bmtc'
        ? pointCollection(stops, (stop) => ({
            stopId: stop.id,
            stopName: stop.name,
            routeCount: stop.routes.length,
          }))
        : empty,
    )
  }, [mode, ready, stops])

  useEffect(() => {
    if (!ready) return
    const previous = motionRef.current
    const next = new Map<string, VehicleMotion>()
    for (const vehicle of vehicles) {
      const prior = previous.get(vehicle.id)
      const sample = {
        lat: vehicle.lat,
        lon: vehicle.lon,
        bearing: vehicle.bearing,
        speed: vehicle.speed,
        timestamp: vehicle.timestamp,
      }
      if (prior && vehicle.timestamp > prior.timestamp) {
        const seconds = vehicle.timestamp - prior.timestamp
        const distance = distanceMeters(prior, sample)
        const measuredSpeed = distance / seconds
        if (seconds >= 0.8 && seconds <= 240 && measuredSpeed <= 38) {
          sample.speed ??= measuredSpeed
          sample.bearing ??= bearingBetween(prior, sample)
        }
      }
      sample.bearing ??= prior?.bearing
      next.set(vehicle.id, sample)
    }
    motionRef.current = next
    const trackedId = ride?.vehicleId ?? followVehicleId
    const trackedVehicle = vehicles.find((vehicle) => vehicle.id === trackedId)
    if (trackedId && trackedVehicle)
      lastTrackedVehicleRef.current = { id: trackedId, vehicle: trackedVehicle }
    if (trackedId && !next.has(trackedId)) {
      const lastKnown = previous.get(trackedId)
      if (lastKnown && Date.now() / 1000 - lastKnown.timestamp <= 240)
        next.set(trackedId, lastKnown)
    }
  }, [followVehicleId, ready, ride?.vehicleId, vehicles])

  useEffect(() => {
    if (!ready) return
    if (mode !== 'bmtc') {
      const source = mapRef.current?.getSource('vehicles') as GeoJSONSource | undefined
      source?.setData(empty)
      syncVehiclesRef.current = null
      return
    }
    const update = () => {
      if (document.visibilityState !== 'visible') return
      const now =
        mapTimestampRef.current === null || mapTimestampRef.current === undefined
          ? Date.now() / 1000
          : mapTimestampRef.current / 1000
      const moving = vehiclesRef.current.map((vehicle) => {
        const motion = motionRef.current.get(vehicle.id)
        if (
          !motion ||
          motion.speed === undefined ||
          motion.speed < 0.5 ||
          motion.bearing === undefined
        )
          return vehicle
        const seconds = Math.min(18, Math.max(0, now - motion.timestamp))
        const point = advancePosition(
          motion.lat,
          motion.lon,
          motion.bearing,
          motion.speed * seconds,
        )
        return { ...vehicle, ...point }
      })
      const trackedId = trackedVehicleIdRef.current
      const lastTracked = lastTrackedVehicleRef.current
      const lastMotion = trackedId ? motionRef.current.get(trackedId) : undefined
      if (
        trackedId &&
        lastTracked?.id === trackedId &&
        lastMotion &&
        !moving.some((vehicle) => vehicle.id === trackedId) &&
        now - lastMotion.timestamp <= 240
      ) {
        const seconds = Math.min(18, Math.max(0, now - lastMotion.timestamp))
        const point =
          lastMotion.speed !== undefined && lastMotion.bearing !== undefined && seconds > 0
            ? advancePosition(
                lastMotion.lat,
                lastMotion.lon,
                lastMotion.bearing,
                lastMotion.speed * seconds,
              )
            : { lat: lastMotion.lat, lon: lastMotion.lon }
        moving.push({ ...lastTracked.vehicle, ...point, bearing: lastMotion.bearing })
      }
      const source = mapRef.current?.getSource('vehicles') as GeoJSONSource | undefined
      source?.setData(
        pointCollection(moving, (vehicle) => ({
          vehicleId: vehicle.id,
          routeId: vehicle.routeId,
          tripId: vehicle.tripId,
          bearing: vehicle.bearing ?? motionRef.current.get(vehicle.id)?.bearing ?? 0,
          marker: vehicleMarker(vehicle, routesById.get(vehicle.routeId)),
        })),
      )
    }
    syncVehiclesRef.current = update
    update()
    const timer = window.setInterval(update, 750)
    document.addEventListener('visibilitychange', update)
    return () => {
      syncVehiclesRef.current = null
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [mode, ready, routesById])

  useEffect(() => {
    if (!ready) return
    syncVehiclesRef.current?.()
  }, [ready, vehicles])

  useEffect(() => {
    if (!ready || !mapRef.current) return
    const source = mapRef.current.getSource('active-route') as GeoJSONSource | undefined
    if (mode !== 'bmtc' || !line || line.length < 2) {
      source?.setData(empty)
      return
    }
    source?.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: line },
        },
      ],
    })
    if (rideRef.current) return
    const bounds = new maplibregl.LngLatBounds()
    for (const point of line) bounds.extend(point)
    mapRef.current.fitBounds(bounds, {
      padding: mapPadding(mapRef.current, sidebarCollapsed),
      maxZoom: 13.7,
      duration: 800,
    })
  }, [line, mode, ready, sidebarCollapsed])

  useEffect(() => {
    if (!ready || !mapRef.current || mode !== 'bmtc' || !focusedStop) return
    mapRef.current.flyTo({
      center: [focusedStop.lon, focusedStop.lat],
      zoom: 14.6,
      padding: mapPadding(mapRef.current, sidebarCollapsed),
      duration: 750,
    })
  }, [focusedStop, mode, ready, sidebarCollapsed])

  useEffect(() => {
    if (!ready || !mapRef.current || !locateRequest) return
    if (handledLocateRequest.current === locateRequest) return
    handledLocateRequest.current = locateRequest
    if (!navigator.geolocation) {
      onLocate(undefined, 'Location is not supported by this browser.')
      return
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const point: [number, number] = [coords.longitude, coords.latitude]
        const source = mapRef.current?.getSource('user-location') as GeoJSONSource | undefined
        source?.setData({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {},
              geometry: { type: 'Point', coordinates: point },
            },
          ],
        })
        mapRef.current?.flyTo({ center: point, zoom: 13.5, duration: 700 })
        onLocate({ lat: coords.latitude, lon: coords.longitude })
      },
      (error) => {
        const message =
          error.code === error.PERMISSION_DENIED
            ? 'Location permission was denied. Enable it in browser settings to see nearby stops.'
            : error.code === error.TIMEOUT
              ? 'Location request timed out. Please try again.'
              : 'Could not determine your location right now.'
        onLocate(undefined, message)
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    )
  }, [locateRequest, onLocate, ready])

  useEffect(() => {
    if (!ready || !location || !mapRef.current) return
    const source = mapRef.current.getSource('user-location') as GeoJSONSource | undefined
    source?.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {},
          geometry: { type: 'Point', coordinates: [location.lon, location.lat] },
        },
      ],
    })
  }, [location, ready])

  return (
    <div
      className={`map-canvas${isRiding ? ' is-riding' : ''}`}
      aria-label={
        mode === 'metro'
          ? 'Interactive map of Bengaluru Namma Metro lines and stations'
          : 'Interactive map of Bengaluru bus stops and live buses'
      }
    >
      <div className="map-host" ref={container} />
      {mode === 'bmtc' && !ride && stopClusterTooltip && (
        <div
          className={`stop-cluster-tooltip is-${stopClusterTooltip.placement}`}
          style={{ left: stopClusterTooltip.x, top: stopClusterTooltip.y }}
          role="tooltip"
        >
          <strong>
            {stopClusterTooltip.count.toLocaleString()}{' '}
            {stopClusterTooltip.count === 1 ? 'bus stop' : 'bus stops'}
          </strong>
          <span aria-hidden="true">·</span>
          <span>Click to zoom</span>
        </div>
      )}
      {mode === 'metro' && metroStationTooltip && (
        <div
          className="stop-cluster-tooltip is-top metro-station-tooltip"
          style={{ left: metroStationTooltip.x, top: metroStationTooltip.y }}
          role="tooltip"
        >
          <strong>{metroStationTooltip.name}</strong>
          {metroStationTooltip.isInterchange && <span className="metro-tooltip-badge">⇄</span>}
          {metroStationTooltip.lines && <span>{metroStationTooltip.lines}</span>}
        </div>
      )}
      {mapInitError && (
        <div className="ride-model-status" role="status">
          Interactive WebGL map is unavailable in this browser. Route and station tracking remain
          available in the panel.
        </div>
      )}
      {isRiding && rideLayerState === 'loading' && (
        <div className="ride-model-status" role="status">
          {mode === 'metro' ? 'Loading 3D Metro…' : 'Loading 3D bus…'}
        </div>
      )}
      {isRiding && rideLayerState === 'error' && (
        <div className="ride-model-status" role="status">
          {mode === 'metro'
            ? 'The 3D Metro view is unavailable. The 2D route map remains active.'
            : 'The bus model could not load. The route map remains available.'}
        </div>
      )}
      <div className="map-control-rail" role="toolbar" aria-label="Map controls">
        <div className="map-control-group">
          <Button
            variant="outline"
            size="icon"
            className="map-control-button"
            onClick={onRequestLocate}
            aria-label="Show my location on the map"
            title="My location"
          >
            <LocateFixed />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="map-control-button"
            onClick={() => mapRef.current?.easeTo({ bearing: 0, duration: 250 })}
            aria-label="Reset map orientation to north"
            title="Face north"
          >
            <Compass />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="map-control-button"
            onClick={() => {
              const map = mapRef.current
              if (!map) return
              if (mode === 'metro' && metro) {
                const metroBounds = getMetroLinesBounds(metro.lines, metro.shapes)
                if (metroBounds) {
                  map.fitBounds(metroBounds, {
                    padding: mapPadding(map, sidebarCollapsed),
                    maxZoom: 12.8,
                    duration: 450,
                  })
                  return
                }
                map.easeTo({ center: [77.5946, 12.9716], zoom: 11, bearing: 0, duration: 450 })
                return
              }
              const bounds = new maplibregl.LngLatBounds()
              for (const vehicle of vehicles) bounds.extend([vehicle.lon, vehicle.lat])
              if (vehicles.length) {
                map.fitBounds(bounds, {
                  padding: mapPadding(map, sidebarCollapsed),
                  maxZoom: 14,
                  duration: 450,
                })
              } else {
                map.easeTo({ center: [77.5946, 12.9716], zoom: 11, bearing: 0, duration: 450 })
              }
            }}
            aria-label={mode === 'metro' ? 'Show Metro network' : 'Show all buses'}
            title={mode === 'metro' ? 'Show Metro network' : 'Show all buses'}
          >
            <House />
          </Button>
        </div>
        <div className="map-control-group map-zoom-group">
          <Button
            variant="outline"
            size="icon"
            className="map-control-button"
            onClick={() =>
              mapRef.current?.easeTo({
                zoom: Math.min(18, (mapRef.current?.getZoom() ?? 11) + 1),
                duration: 220,
              })
            }
            aria-label="Zoom in"
            title="Zoom in"
          >
            <Plus />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="map-control-button"
            onClick={() =>
              mapRef.current?.easeTo({
                zoom: Math.max(9, (mapRef.current?.getZoom() ?? 11) - 1),
                duration: 220,
              })
            }
            aria-label="Zoom out"
            title="Zoom out"
          >
            <Minus />
          </Button>
        </div>
      </div>
    </div>
  )
}
