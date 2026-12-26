import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import './maplibre.css'
import './gl'
import * as maplibregl from 'maplibre-gl'
import type {
  GeoJSONSource,
  Map as MapInstance,
  MapSourceDataEvent,
  StyleSpecification,
  SymbolLayerSpecification,
} from 'maplibre-gl'
import type { FeatureCollection, Point } from 'geojson'
import type { Route, Stop, Vehicle } from './types'
import {
  applyRideZoom,
  carryRideCameraPose,
  clampRideZoomOffset,
  rideSceneLiftMeters,
  computeRideCameraTarget,
  dampScalar,
  geoDistanceMeters,
  isWebGLAvailable,
  shortestAngleDelta,
  rideWheelZoomDelta,
  RIDE_TUNNEL_VIEW_DEPTH_METERS,
  smoothRideCameraPose,
  type RideCamera,
  type RideCameraTarget,
  type RideLightingMode,
  type RideTunnelTail,
  type WindowSide,
} from './core/tracking'
import type { TransportMode } from './core/transport-mode'
import { decodePolyline } from './core/polyline'
import {
  CITY_ATTRIBUTION,
  SATELLITE_ATTRIBUTION,
  SATELLITE_MAX_ZOOM,
  SATELLITE_TILES,
} from './core/satellite-imagery'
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
  buildMetroFutureStationsGeoJson,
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
import { createBusMotionEngine, type BusPose } from './features/bmtc/bus-motion'
import { createBusRoads } from './features/bmtc/bus-roads'
import type { BusRoad } from './features/bmtc/bus-road-scene'
import { sharedCityStreets } from './features/city/city-streets'
import { followLiveBuses, nearestBuses } from './features/bmtc/nearby-buses'
import type { LiveBus } from './features/bmtc/bus-fleet3d'
import { fetchVehicles } from './realtime'
import { spreadFirstDraws } from './map-first-draws'
import { yieldToMain } from './core/main-thread'
import { serviceTypeFor, vehicleMarker } from './vehicleMarkers'
import { Button } from './components/ui/button'
import { Compass, House, LocateFixed, Minus, Plus, RotateCcw } from 'lucide-react'

const ChristmasSnowOverlay = lazy(() => import('./features/christmas/christmas-snow-overlay'))

export { decodePolyline }

export type MapBounds = { south: number; north: number; west: number; east: number }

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
  getLiveTracking?: (nowMs?: number) =>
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
  /** Buses on this route stand out and are never folded into a cluster. */
  highlightRouteId?: string
  focusedStop?: Stop
  onStop: (stopId: string) => void
  onVehicle: (vehicleId: string) => void
  onBoundsChange?: (bounds: MapBounds) => void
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
  /** Where the followed or ridden bus is drawn and the trip it is on, twice a second. */
  onBusTelemetry?: (vehicleId: string, pose: BusPose, patternId?: string) => void
  /** Exact position of every bus stop, for the 3D street. */
  busStops?: ReadonlyMap<string, Stop>
  christmasMode?: boolean
}

const BMTC_LAYER_IDS = [
  'route-casing',
  'route-line',
  'stop-dots',
  'stop-labels',
  'vehicle-clusters',
  'vehicle-icons',
  'vehicle-fallback-dots',
  'route-vehicle-halo',
  'route-vehicle-icons',
] as const

const METRO_2D_RIDE_HIDE_LAYERS = [
  'metro-lines-casing',
  'metro-lines-proposed',
  'metro-lines-planned',
  'metro-lines-approved',
  'metro-lines-under-construction',
  'metro-lines-suspended',
  'metro-lines-operational',
  'metro-selected-line-casing',
  'metro-selected-line-core',
  'metro-selected-line-future',
  'metro-journey-casing',
  'metro-journey-line',
  'metro-future-stations-circles',
  'metro-future-station-labels',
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

/** CARTO's style with the app's own sources and layers on top; bus icons follow once drawn. */
/**
 * CARTO's style with the app's own sources and layers on top. Adding them to the finished map one at
 * a time makes MapLibre serialize the whole style for each. Bus icons follow once they are drawn.
 */
function withAppLayers(style: StyleSpecification, isDark: boolean): StyleSpecification {
  return {
    ...style,
    sources: {
      ...style.sources,
      stops: { type: 'geojson', data: empty },
      vehicles: {
        type: 'geojson',
        data: empty,
        cluster: true,
        clusterRadius: 44,
        clusterMaxZoom: 12,
      },
      'route-vehicles': { type: 'geojson', data: empty },
      'active-route': { type: 'geojson', data: empty },
      'user-location': { type: 'geojson', data: empty },
    },
    layers: [
      // Country and ocean names and the like, which only show further out than the map goes
      ...style.layers.filter((layer) => (layer.maxzoom ?? Infinity) > MIN_ZOOM),
      {
        id: 'route-casing',
        type: 'line',
        source: 'active-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#0e1714' : '#fffdf9',
          'line-width': 9,
          'line-opacity': 0.9,
        },
      },
      {
        id: 'route-line',
        type: 'line',
        source: 'active-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#28c495' : '#168567',
          'line-width': 5,
          'line-opacity': 0.94,
        },
      },
      // Stops are background detail: they appear only once streets are readable.
      {
        id: 'stop-dots',
        type: 'circle',
        source: 'stops',
        minzoom: 13.5,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 13.5, 2.5, 17, 6],
          'circle-color': isDark ? '#13241e' : '#fffdf9',
          'circle-stroke-color': isDark ? '#4fc49c' : '#558d77',
          'circle-stroke-width': 1.4,
        },
      },
      {
        id: 'stop-labels',
        type: 'symbol',
        source: 'stops',
        minzoom: 14.2,
        maxzoom: 19,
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
      },
      {
        id: 'vehicle-clusters',
        type: 'symbol',
        source: 'vehicles',
        filter: ['has', 'point_count'],
        layout: {
          'icon-image': BUS_CLUSTER_BADGE_ID,
          'icon-text-fit': 'both',
          'icon-allow-overlap': true,
          'text-field': ['get', 'point_count_abbreviated'],
          'text-size': ['step', ['get', 'point_count'], 12, 25, 13, 75, 15],
          'text-allow-overlap': true,
          'symbol-sort-key': ['get', 'point_count'],
        },
        paint: { 'text-color': '#ffffff' },
      },
      {
        id: 'route-vehicle-halo',
        type: 'circle',
        source: 'route-vehicles',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 12, 15, 20, 18, 27],
          'circle-color': isDark ? '#28c495' : '#168567',
          'circle-opacity': 0.24,
          'circle-stroke-color': isDark ? '#28c495' : '#168567',
          'circle-stroke-width': 2,
        },
      },
      {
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
      },
      {
        id: 'user-dot',
        type: 'circle',
        source: 'user-location',
        paint: {
          'circle-radius': 5,
          'circle-color': '#2e79d4',
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
        },
      },
    ],
  }
}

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

/** The driver's cab, just ahead of the nose of the leading car. */
const METRO_CAB_FORWARD_METERS = 11.2

/** Front and window views ride in a real car; every other view frames the middle of the train. */
function metroCameraCar<T>(camera: RideCamera | undefined, cars: readonly T[]): T | undefined {
  if (camera === 'front') return cars[0]
  return camera === 'window' ? cars[2] : undefined
}

function distanceMeters(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const dLat = radians(b.lat - a.lat)
  const dLon = radians(b.lon - a.lon)
  const q =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q))
}

type BusLook = Omit<LiveBus, 'lat' | 'lon' | 'bearing' | 'speedMps'>

/** Where the 3D rides draw these live buses now: in the kerb lane of the road they are on. */
function placeBuses(
  buses: readonly BusLook[],
  motion: ReturnType<typeof createBusMotionEngine>,
  nowMs: number,
): LiveBus[] {
  return buses.flatMap((bus) => {
    const at = motion.poseAt(bus.id, nowMs)
    return at ? [{ ...bus, ...sharedCityStreets().inLane(bus.id, at, nowMs) }] : []
  })
}

function shortestAngle(degrees: number) {
  return (((degrees % 360) + 540) % 360) - 180
}

/** Just before the stop layers appear, so their data is there in time. */
const STOPS_LOAD_ZOOM = 12.5
/** Buses are grouped below this zoom, so every bus must be in the data there. */
const UNCLUSTERED_ZOOM = 13
/** The whole of Bengaluru; the map cannot be zoomed out further. */
const MIN_ZOOM = 9
/** From here on a bus visibly leaves the road when it cuts a corner. */
const BUS_ROADS_ZOOM = 13.5

/**
 * The closer the view, the more pixels a bus covers per second. Every update sends all buses in view
 * to the map's worker, so far out, where they need seconds to cross a pixel, it can wait longer.
 */
function busMarkerIntervalMs(zoom: number) {
  if (zoom >= 16) return 40
  if (zoom >= 14.5) return 80
  if (zoom >= UNCLUSTERED_ZOOM) return 200
  return zoom >= 12 ? 1000 : 4000
}

const BUS_CLUSTER_BADGE_ID = 'bus-cluster-badge'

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

function createBusClusterBadge(isDark: boolean): {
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
  // Drawn once and read straight back: on a GPU canvas that read stalls the page for 0.3 s
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Could not render bus cluster badge')

  context.scale(pixelRatio, pixelRatio)

  // Solid pill (43x22) centered vertically at y=14
  const pillColor = isDark ? '#1e8a68' : '#168567'
  context.save()
  context.shadowColor = isDark ? 'rgba(0, 0, 0, 0.52)' : 'rgba(17, 46, 35, 0.3)'
  context.shadowBlur = 2.6
  context.shadowOffsetY = 1.1
  roundedRectPath(context, 2.5, 3, 43, 22, 11)
  context.fillStyle = pillColor
  context.fill()
  context.restore()

  roundedRectPath(context, 2.5, 3, 43, 22, 11)
  context.lineWidth = 1.6
  context.strokeStyle = isDark ? '#0e1714' : '#fffdf9'
  context.stroke()

  // Front of a bus: mirrors, body, windscreen, headlights and wheels
  context.fillStyle = '#ffffff'
  context.fillRect(8.4, 11.2, 1.4, 3.4)
  context.fillRect(21.2, 11.2, 1.4, 3.4)
  context.fillRect(11.4, 18.6, 2.2, 2)
  context.fillRect(17.4, 18.6, 2.2, 2)
  roundedRectPath(context, 10.5, 7.6, 10, 11.6, 2)
  context.fill()
  context.fillStyle = pillColor
  roundedRectPath(context, 12, 9.8, 7, 4.4, 0.7)
  context.fill()
  context.beginPath()
  context.arc(12.9, 16.6, 0.85, 0, Math.PI * 2)
  context.arc(18.1, 16.6, 0.85, 0, Math.PI * 2)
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

/** While one route is highlighted, every other bus steps back but stays on the map. */
function fadeOtherBuses(map: MapInstance, faded: boolean) {
  const opacity = faded ? 0.3 : 1
  for (const id of ['vehicle-clusters', 'vehicle-icons']) {
    if (!map.getLayer(id)) continue
    map.setPaintProperty(id, 'icon-opacity', opacity)
    map.setPaintProperty(id, 'text-opacity', opacity)
  }
  if (map.getLayer('vehicle-fallback-dots')) {
    map.setPaintProperty('vehicle-fallback-dots', 'circle-opacity', opacity)
    map.setPaintProperty('vehicle-fallback-dots', 'circle-stroke-opacity', opacity)
  }
}

async function loadVectorMarker(name: string): Promise<ImageData> {
  const image = new Image()
  image.src = `/markers/${name}.svg`
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const context = canvas.getContext('2d', { willReadFrequently: true })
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
  highlightRouteId = '',
  focusedStop,
  onStop,
  onVehicle,
  onBoundsChange,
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
  onBusTelemetry,
  busStops,
  christmasMode = false,
}: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapInstance | null>(null)
  const viewRef = useRef<
    { center: [number, number]; zoom: number; bearing: number; pitch: number } | undefined
  >(undefined)
  const callbacks = useRef({ onStop, onVehicle, onBusTelemetry, onBoundsChange })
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
  const highlightedShownRef = useRef(false)
  const trackedVehicleIdRef = useRef(ride?.vehicleId ?? followVehicleId)
  const highlightRouteRef = useRef(highlightRouteId)
  const lastTrackedVehicleRef = useRef<{ id: string; vehicle: Vehicle } | undefined>(undefined)
  const rideRef = useRef(ride)
  const mapTimestampRef = useRef(mapTimestamp)
  const christmasModeRef = useRef(Boolean(christmasMode))
  const wasRiding = useRef(false)
  const returnView = useRef<
    | {
        center: [number, number]
        zoom: number
        bearing: number
        pitch: number
        padding: maplibregl.PaddingOptions
      }
    | undefined
  >(undefined)
  const pointerDown = useRef(false)
  const activePointers = useRef(new Map<number, { x: number; y: number }>())
  const orbitOffset = useRef(0)
  const orbitPitchRef = useRef<number | undefined>(undefined)
  const orbitSpinRef = useRef(0)
  const orbitInteractionUntilRef = useRef(0)
  const lookYawRef = useRef(0)
  const lookPitchRef = useRef(0)
  const cameraKey = useRef('')
  const transitionBlendRef = useRef(1)
  const smoothedCameraRef = useRef<RideCameraTarget | undefined>(undefined)
  /** Zoom levels the viewer added to the ride or follow camera, and how much of it is shown yet. */
  const zoomOffsetRef = useRef({ wanted: 0, shown: 0 })
  const zoomBaseRef = useRef<
    { target: RideCameraTarget; camera?: RideCamera; tunnelTail?: RideTunnelTail } | undefined
  >(undefined)
  const liveBusPoseRef = useRef<(BusPose & { id: string }) | undefined>(undefined)
  const busStopsRef = useRef(busStops)
  busStopsRef.current = busStops
  const metroSceneLiftRef = useRef(0)
  const metroLiveFrameRef =
    useRef<ReturnType<NonNullable<NonNullable<typeof metro>['getLiveTracking']>>>(undefined)
  const lastFovRef = useRef(36.87)
  const handledLocateRequest = useRef(0)
  const isRiding = Boolean(ride || (mode === 'metro' && metro?.ride))
  const [ready, setReady] = useState(false)
  const [mapInitError, setMapInitError] = useState(false)
  const [rideLayerState, setRideLayerState] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle',
  )
  const [busClusterTooltip, setBusClusterTooltip] = useState<{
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
  const hoveredBusClusterId = useRef<number | null>(null)
  const loadedMapRef = useRef<MapInstance | null>(null)
  const lastFocusedMetroLineRef = useRef('')
  const lastFocusedMetroStationRef = useRef('')
  const lastFocusedMetroJourneyRef = useRef('')
  const lastFocusedMetroTrainRef = useRef('')
  const lastHandledCameraResetRef = useRef(0)
  const routesById = useMemo(() => new Map(routes.map((route) => [route.id, route])), [routes])
  const busRoads = useMemo(() => createBusRoads(routes), [routes])
  const busRoadsRef = useRef(busRoads)
  const describeBusRef = useRef<(vehicle: Vehicle) => BusLook>((vehicle) => ({ id: vehicle.id }))
  busRoadsRef.current = busRoads
  const [busMotion] = useState(() =>
    createBusMotionEngine({
      roadOf: (...bus) => busRoadsRef.current.roadOf(...bus),
      budgetMs: 4,
    }),
  )

  /** Zooms the ride or follow camera; false when the map is not following anything right now. */
  const zoomTrackedView = (delta: number) => {
    const base = zoomBaseRef.current
    if (!base) return false
    zoomOffsetRef.current.wanted = clampRideZoomOffset(
      zoomOffsetRef.current.wanted + delta,
      base.target,
      base.camera,
      base.tunnelTail,
    )
    return true
  }
  const zoomMap = (delta: number) => {
    if (zoomTrackedView(delta)) return
    const map = mapRef.current
    map?.easeTo({
      zoom: Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), map.getZoom() + delta)),
      duration: 220,
    })
  }
  const resetRideView = () => {
    lookYawRef.current = 0
    lookPitchRef.current = 0
    orbitOffset.current = 0
    orbitPitchRef.current = undefined
    orbitInteractionUntilRef.current = 0
    zoomOffsetRef.current.wanted = 0
  }
  const describeBus = (vehicle: Vehicle): BusLook => {
    const route = routesById.get(vehicle.routeId)
    const trip = busRoadsRef.current.tripOf(vehicle)
    return {
      id: vehicle.id,
      service: serviceTypeFor(vehicle, route),
      routeNumber: route?.number,
      destination:
        typeof trip === 'object' ? trip.pattern.headsign : route?.name.split('⇔').at(-1)?.trim(),
    }
  }
  // A ride started from a shared link can begin before the bus routes are loaded
  describeBusRef.current = describeBus
  callbacks.current = { onStop, onVehicle, onBusTelemetry, onBoundsChange }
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
  highlightRouteRef.current = highlightRouteId
  mapTimestampRef.current = mapTimestamp
  christmasModeRef.current = Boolean(christmasMode)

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
        minZoom: MIN_ZOOM,
        maxZoom: 18,
        attributionControl: false,
        cooperativeGestures: false,
        // CARTO's published styles are known to be valid; checking them delays the first map frame
        validateStyle: false,
        transformStyle: (_, style) => withAppLayers(style, mapTheme === 'dark'),
      })
    } catch (error) {
      console.warn('Map WebGL initialization failed:', error)
      setMapInitError(true)
      return
    }
    spreadFirstDraws(map)
    mapRef.current = map
    const attributionControl = new maplibregl.AttributionControl({ compact: true })
    const origUpdateCompact = attributionControl._updateCompact
    attributionControl._updateCompact = () => {
      const hadCompact = attributionControl._container.classList.contains('maplibregl-compact')
      origUpdateCompact()
      if (!hadCompact && attributionControl._container.classList.contains('maplibregl-compact')) {
        attributionControl._container.classList.remove('maplibregl-compact-show')
        attributionControl._container.removeAttribute('open')
      }
    }
    map.addControl(attributionControl, 'bottom-right')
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
      const busBadge = createBusClusterBadge(isDark)
      if (!map.hasImage(BUS_CLUSTER_BADGE_ID)) {
        map.addImage(BUS_CLUSTER_BADGE_ID, busBadge.image, busBadge.metadata)
      }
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

      bindVehicleLayerEvents('route-vehicle-halo')

      const markerNames = ['bus-blue', 'bus-vajra', 'bus-purple', 'bus-ksrtc'] as const
      void Promise.all(
        markerNames.map(async (name) => [name, await loadVectorMarker(name)] as const),
      )
        .then((markers) => {
          // Not isStyleLoaded(): it is false while tiles load, which would leave the buses out for good.
          if (mapRef.current !== map) return
          for (const [name, image] of markers) {
            if (!map.hasImage(name)) map.addImage(name, image, { pixelRatio: 2 })
          }
          if (!map.getLayer('vehicle-icons')) {
            const visibility = modeRef.current === 'bmtc' ? 'visible' : 'none'
            // Every live bus is always drawn; only its number gives way when space runs out.
            const layout: SymbolLayerSpecification['layout'] = {
              'icon-image': ['get', 'marker'],
              'icon-rotate': ['get', 'bearing'],
              'icon-rotation-alignment': 'map',
              'icon-allow-overlap': true,
              'text-field': ['step', ['zoom'], '', 13, ['get', 'routeNumber']],
              'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10.5, 16, 13],
              'text-rotation-alignment': 'viewport',
              'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
              'text-radial-offset': 1.5,
              'text-optional': true,
              visibility,
            }
            const paint: SymbolLayerSpecification['paint'] = {
              'text-color': isDark ? '#ffffff' : '#0d3b2c',
              'text-halo-color': isDark ? '#0e1714' : '#fffdf9',
              'text-halo-width': 2,
            }
            map.addLayer(
              {
                id: 'vehicle-icons',
                type: 'symbol',
                source: 'vehicles',
                filter: ['!', ['has', 'point_count']],
                layout: {
                  ...layout,
                  'icon-size': [
                    'interpolate',
                    ['linear'],
                    ['zoom'],
                    9,
                    0.4,
                    12,
                    0.5,
                    15,
                    0.62,
                    18,
                    0.75,
                  ],
                },
                paint,
              },
              'route-vehicle-halo',
            )
            map.addLayer({
              id: 'route-vehicle-icons',
              type: 'symbol',
              source: 'route-vehicles',
              layout: {
                ...layout,
                'icon-size': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  9,
                  0.5,
                  12,
                  0.6,
                  15,
                  0.75,
                  18,
                  0.9,
                ],
              },
              paint,
            })
            bindVehicleLayerEvents('vehicle-icons')
            fadeOtherBuses(map, Boolean(highlightRouteRef.current) && !rideRef.current)
          }
        })
        .catch((error) => {
          console.error('Bus vector markers could not be loaded:', error)
          if (mapRef.current !== map) return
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
            fadeOtherBuses(map, Boolean(highlightRouteRef.current) && !rideRef.current)
          }
        })
      const clearBusClusterTooltip = () => {
        if (hoveredBusClusterId.current === null) return
        hoveredBusClusterId.current = null
        setBusClusterTooltip(null)
      }
      map.on('mousemove', 'vehicle-clusters', (event) => {
        if (modeRef.current !== 'bmtc') {
          clearBusClusterTooltip()
          return
        }
        const feature = event.features?.[0]
        if (!feature) {
          clearBusClusterTooltip()
          return
        }
        const clusterId = Number(feature.properties?.cluster_id)
        const count = Number(feature.properties?.point_count ?? 0)
        if (!count || hoveredBusClusterId.current === clusterId) return
        hoveredBusClusterId.current = clusterId
        const coordinates = (feature.geometry as Point).coordinates as [number, number]
        const projected = map.project(coordinates)
        const canvasWidth = map.getCanvas().clientWidth
        const x = Math.max(98, Math.min(canvasWidth - 98, projected.x))
        const placement = projected.y < 72 ? 'bottom' : 'top'
        setBusClusterTooltip({ x, y: projected.y, count, placement })
      })
      map.on('mouseleave', 'vehicle-clusters', clearBusClusterTooltip)
      map.on('movestart', () => {
        clearBusClusterTooltip()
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
        clearBusClusterTooltip()
        const source = map.getSource('vehicles') as GeoJSONSource
        const clusterId = Number(feature.properties?.cluster_id)
        void source.getClusterExpansionZoom(clusterId).then((zoom) => {
          const coordinates = (feature.geometry as Point).coordinates as [number, number]
          map.easeTo({ center: coordinates, zoom })
        })
      }
      map.on('click', 'vehicle-clusters', expandVehicleCluster)
      for (const layer of ['stop-dots', 'vehicle-clusters']) {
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
      hoveredBusClusterId.current = null
      setBusClusterTooltip(null)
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
        padding: map.getPadding(),
      }
      // The sidebar is hidden during a ride, so the vehicle belongs in the middle of the screen
      map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 })
      orbitPitchRef.current = undefined
      orbitSpinRef.current = 0
      lookYawRef.current = 0
      lookPitchRef.current = 0
      smoothedCameraRef.current = undefined
      cameraKey.current = ''
      // Zoomed-in lenses raise the zoom level without moving the camera any closer
      map.setMaxZoom(24)
      map.setMaxPitch(88)
      map.setCenterClampedToGround(false)
      wasRiding.current = true
    } else if (!isRiding && wasRiding.current) {
      wasRiding.current = false
      orbitPitchRef.current = undefined
      orbitInteractionUntilRef.current = 0
      zoomOffsetRef.current = { wanted: 0, shown: 0 }
      lookYawRef.current = 0
      lookPitchRef.current = 0
      smoothedCameraRef.current = undefined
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

    const nativeBuildings = (map.getStyle().layers ?? []).flatMap((layer) =>
      layer.type === 'fill' &&
      (layer['source-layer'] === 'building' || layer['source-layer'] === 'buildings')
        ? [layer.id]
        : [],
    )
    const before = map.getStyle().layers?.find((layer) => layer.type === 'symbol')?.id

    // At opacity 0 the map keeps loading the building tiles that the 3D scenes are built from
    const hiddenBuildings =
      activeRideCamera === 'map'
        ? []
        : nativeBuildings.map((id) => ({ id, opacity: map.getPaintProperty(id, 'fill-opacity') }))
    for (const { id } of hiddenBuildings) map.setPaintProperty(id, 'fill-opacity', 0)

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

    const show3DCity = activeRideCamera !== 'map'
    if (show3DCity && !map.getSource('ride-city-credit')) {
      // Draws nothing: the map only credits sources that a layer uses
      map.addSource('ride-city-credit', {
        type: 'geojson',
        data: empty,
        attribution: CITY_ATTRIBUTION,
      })
      map.addLayer({ id: 'ride-city-credit', type: 'fill', source: 'ride-city-credit' })
    }
    const showImagery = SATELLITE_TILES && show3DCity
    if (showImagery && !map.getSource('ride-imagery')) {
      map.addSource('ride-imagery', {
        type: 'raster',
        tiles: [SATELLITE_TILES!],
        tileSize: 256,
        maxzoom: SATELLITE_MAX_ZOOM,
        attribution: SATELLITE_ATTRIBUTION,
      })
      const layers = map.getStyle().layers
      const lastDrawn = layers.findLastIndex((l) => 'source-layer' in l && l.type !== 'symbol')
      const above = layers[lastDrawn + 1]?.id
      map.addLayer(
        {
          id: 'ride-imagery',
          type: 'raster',
          source: 'ride-imagery',
          paint: { 'raster-fade-duration': 0 },
        },
        above,
      )
      map.moveLayer('ride-atmosphere-veil', above)
    }
    // Once the photo is there, the street map under it and the road names are not worth drawing.
    // Its water stays: a source without a visible layer stops loading, and the city needs the
    // map's buildings and streets where it has none of its own.
    const covered = showImagery
      ? map
          .getStyle()
          .layers.filter((l) => 'source-layer' in l && !/^(place_|watername_|water$)/.test(l.id))
          .map(({ id }) => ({ id, visibility: map.getLayoutProperty(id, 'visibility') }))
      : []
    const hideCovered = (event: MapSourceDataEvent) => {
      if (event.sourceId !== 'ride-imagery' || event.tile?.state !== 'loaded') return
      map.off('sourcedata', hideCovered)
      for (const { id } of covered) map.setLayoutProperty(id, 'visibility', 'none')
    }
    if (showImagery) map.on('sourcedata', hideCovered)

    return () => {
      if (mapRef.current === map) {
        try {
          map.setSky(undefined as never)
        } catch {
          // Ignore if style already disposed
        }
        map.off('sourcedata', hideCovered)
        for (const { id, visibility } of covered) {
          if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visibility)
        }
        for (const id of ['ride-imagery', 'ride-city-credit']) {
          if (map.getLayer(id)) map.removeLayer(id)
          if (map.getSource(id)) map.removeSource(id)
        }
        if (map.getLayer('ride-atmosphere-veil')) map.removeLayer('ride-atmosphere-veil')
        for (const { id, opacity } of hiddenBuildings) {
          if (!map.getLayer(id)) continue
          try {
            map.setPaintProperty(id, 'fill-opacity', opacity as never)
          } catch {
            // Ignore if style disposed
          }
        }
      }
    }
  }, [activeRideCamera === 'map', isRiding, mapTheme, mode, ready])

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

    if (map.getLayer('ride-atmosphere-veil')) {
      const veilColor =
        activeRideLighting === 'night'
          ? '#07111e'
          : activeRideLighting === 'sunset'
            ? '#3d1f18'
            : '#eef4fa'
      const veilOpacity =
        activeRideLighting === 'night' ? 0.05 : activeRideLighting === 'sunset' ? 0.06 : 0
      map.setPaintProperty('ride-atmosphere-veil', 'background-color', veilColor)
      map.setPaintProperty('ride-atmosphere-veil', 'background-opacity', veilOpacity)
    }

    if (map.getLayer('ride-imagery')) {
      // The photo was taken near midday: dim it for the evening and at night
      const [brightness, saturation] = { day: [1, 0], sunset: [0.8, -0.1], night: [0.27, -0.45] }[
        activeRideLighting
      ] as [number, number]
      map.setPaintProperty('ride-imagery', 'raster-brightness-max', brightness)
      map.setPaintProperty('ride-imagery', 'raster-saturation', saturation)
    }

    // Synchronize basemap surface, parks, water, and roads with Day/Sunset/Night during a 3D ride
    const styleLayers = map.getStyle()?.layers ?? []
    const savedPaint: {
      id: string
      prop: 'background-color' | 'fill-color' | 'line-color'
      value: unknown
    }[] = []
    if (activeRideCamera !== 'map') {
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
                // Earth and asphalt under the realistic city, where there is no satellite photo
                bg: '#b3ab9a',
                park: '#8d9f74',
                residential: '#ada593',
                water: '#7f9aa3',
                minorRoad: '#9b9890',
                majorRoad: '#8d8b86',
                roadCase: '#7d786e',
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
        } else if (
          id === 'rail' ||
          id === 'rail_dash' ||
          id === 'tunnel_rail' ||
          id === 'tunnel_rail_dash'
        ) {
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
      // The 3D street shows stops, the route and nearby buses itself
      for (const id of BMTC_LAYER_IDS) {
        if (map.getLayer(id))
          map.setLayoutProperty(id, 'visibility', hideClutter ? 'none' : 'visible')
      }
      fadeOtherBuses(map, Boolean(highlightRouteId) && !isRiding)
    } else if (mode === 'metro') {
      for (const id of METRO_2D_RIDE_HIDE_LAYERS) {
        if (map.getLayer(id))
          map.setLayoutProperty(id, 'visibility', hideClutter ? 'none' : 'visible')
      }
    }
  }, [activeRideCamera, highlightRouteId, isRiding, mode, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || loadedMapRef.current !== map) return
    if (!isRiding) return
    // The ride camera is placed every frame, which cancels the map's own gestures halfway; the
    // tracking effect handles drag, wheel, pinch and keys itself.
    const gestures = [
      map.scrollZoom,
      map.touchZoomRotate,
      map.touchPitch,
      map.doubleClickZoom,
      map.dragRotate,
      map.boxZoom,
      map.keyboard,
      ...(activeRideCamera === 'map' ? [] : [map.dragPan]),
    ]
    for (const gesture of gestures) gesture.disable()
    return () => {
      if (mapRef.current !== map) return
      for (const gesture of gestures) gesture.enable()
    }
  }, [activeRideCamera, isRiding, ready])

  useEffect(() => {
    if (!isRiding) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === '+' || event.key === '=') zoomTrackedView(0.35)
      else if (event.key === '-' || event.key === '_') zoomTrackedView(-0.35)
      else if (event.key === '0' || event.key.toLowerCase() === 'r') resetRideView()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isRiding])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || mode !== 'bmtc' || !ride) return
    let cancelled = false
    let road: (BusRoad & { id: string }) | undefined
    let nearby: BusLook[] = []
    let lastNearbyMs = -Infinity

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
            createRideBusLayer(
              () => {
                const currentRide = rideRef.current
                const pose = liveBusPoseRef.current
                const tracked = lastTrackedVehicleRef.current
                if (!currentRide || !pose || pose.id !== currentRide.vehicleId) return undefined
                const trip = tracked && busRoadsRef.current.tripOf(tracked.vehicle)
                if (typeof trip === 'object' && road?.id !== trip.pattern.shapeId) {
                  road = {
                    id: trip.pattern.shapeId,
                    path: trip.path,
                    stops: trip.pattern.stopIds.flatMap((id) => busStopsRef.current?.get(id) ?? []),
                  }
                }
                const now = performance.now()
                if (now - lastNearbyMs > 1_000) {
                  lastNearbyMs = now
                  nearby = nearestBuses(vehiclesRef.current, busMotion, pose, {
                    radius: 450,
                    most: 10,
                    nowMs: now,
                    except: pose.id,
                  }).map(describeBusRef.current)
                }
                return {
                  ...sharedCityStreets().inLane(pose.id, pose, now),
                  ...(tracked && describeBusRef.current(tracked.vehicle)),
                  camera: currentRide.camera,
                  lighting: currentRide.lighting,
                  christmasMode: christmasModeRef.current,
                  road: road ?? (trip === 'loading' ? 'loading' : undefined),
                  others: placeBuses(nearby, busMotion, now),
                  recorded: typeof mapTimestampRef.current === 'number',
                }
              },
              () => !cancelled && setRideLayerState('error'),
              SATELLITE_TILES,
            ),
          )
          setRideLayerState((state) => (state === 'error' ? state : 'ready'))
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
        setRideLayerState('idle')
      }
    }
  }, [busMotion, mapTheme, mode, ready, ride?.vehicleId, routesById])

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
    const activeTracks = isFleetRide ? (metro?.networkTracks ?? []) : (metro?.estimatorTracks ?? [])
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

    const liveBuses = followLiveBuses({
      load: fetchVehicles,
      roads: () => busRoadsRef.current,
    })
    let nearbyBuses: BusLook[] = []
    let lastNearbyMs = -Infinity
    const busesAround = (place?: { lat: number; lon: number }): LiveBus[] => {
      const now = performance.now()
      if (place && now - lastNearbyMs > 1_000) {
        lastNearbyMs = now
        liveBuses.lookAround(place, now)
        nearbyBuses = nearestBuses(liveBuses.vehicles(), liveBuses.motion, place, {
          radius: 450,
          most: 8,
          nowMs: now,
        }).map(describeBusRef.current)
      }
      liveBuses.motion.settle(now)
      return placeBuses(nearbyBuses, liveBuses.motion, now)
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
              imagery: SATELLITE_TILES,
              getRideState: () => {
                const currentRide = metroRideRef.current
                if (!currentRide) return undefined

                if (metroFleetRideRef.current) {
                  const sampled = metroSampledTrainsRef.current
                  const visibleSampled = sampled.filter((t) =>
                    trackLinesPresent.has(t.record.lineId),
                  )
                  const activeList = visibleSampled.length > 0 ? visibleSampled : sampled
                  if (activeList.length === 0) return undefined

                  const selectedId = metroSelectedTrainRef.current || metroFollowTrainRef.current
                  const selected =
                    activeList.find((t) => t.record.id === selectedId) ?? activeList[0]!
                  const nextName = selected.record.nextStationId
                    ? stationsById.get(selected.record.nextStationId)?.name
                    : undefined
                  const destLabel = selected.record.headsign || nextName || 'NAMMA METRO'

                  return {
                    camera: currentRide.camera,
                    cars: selected.cars,
                    activeLineId: selected.record.lineId,
                    activeLegIndex: 0,
                    lighting: currentRide.lighting,
                    destinationLabel: destLabel,
                    focusOrigin: { lat: selected.lat, lon: selected.lon },
                    christmasMode: christmasModeRef.current,
                    sceneLiftMeters: metroSceneLiftRef.current,
                    buses: busesAround(selected),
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

                // Draw the exact pose the camera was aimed at this frame.
                const live = metroLiveFrameRef.current ?? metroLiveRef.current?.()
                if (!live) return undefined
                const activeLeg = selectedJourney?.legs[live.state.activeLegIndex]
                const legDestName = activeLeg
                  ? stationsById.get(activeLeg.alightStationId)?.name
                  : undefined
                const leadCar = live.cars[0]
                const extraFleetTrains = metroSampledTrainsRef.current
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
                  christmasMode: christmasModeRef.current,
                  sceneLiftMeters: metroSceneLiftRef.current,
                  buses: busesAround(leadCar),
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
      liveBuses.stop()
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
    const hasJourneyTracking = Boolean(
      (metro?.followActive || (metro?.ride && !metro?.fleetRideActive)) && metroJourneyId,
    )
    const hasFleetTracking = Boolean(
      metro?.followTrainId || (metro?.ride && metro?.fleetRideActive),
    )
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
      activePointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
      pointerDown.current = true
      if (!currentRideCam()) followPausedByPanRef.current = true
    }

    const onPointerMove = (event: PointerEvent) => {
      const previous = activePointers.current.get(event.pointerId)
      if (!previous) return
      const moved = { x: event.clientX, y: event.clientY }
      activePointers.current.set(event.pointerId, moved)
      const cam = currentRideCam()
      if (!cam) return
      if (cam === 'orbit') orbitInteractionUntilRef.current = performance.now() + 1400
      if (activePointers.current.size > 1) {
        const other = [...activePointers.current].find(([id]) => id !== event.pointerId)![1]
        const before = Math.hypot(previous.x - other.x, previous.y - other.y)
        const after = Math.hypot(moved.x - other.x, moved.y - other.y)
        if (before > 12 && after > 12) zoomTrackedView(Math.log2(after / before))
        return
      }
      if (cam === 'map') return
      const dx = moved.x - previous.x
      const dy = moved.y - previous.y
      if (cam === 'orbit') {
        const maxPitch = modeRef.current === 'metro' ? 74 : 80
        orbitOffset.current = shortestAngle(orbitOffset.current + dx * 0.35)
        orbitPitchRef.current = Math.max(
          24,
          Math.min(maxPitch, (orbitPitchRef.current ?? 62) - dy * 0.25),
        )
        return
      }
      lookYawRef.current = Math.max(-55, Math.min(55, lookYawRef.current + dx * 0.2))
      lookPitchRef.current = Math.max(-18, Math.min(20, lookPitchRef.current - dy * 0.14))
    }

    const onPointerUp = (event: PointerEvent) => {
      activePointers.current.delete(event.pointerId)
      pointerDown.current = activePointers.current.size > 0
    }

    const onWheel = (event: WheelEvent) => {
      // While the camera follows a vehicle, the map's own wheel zoom would fight it every frame
      if (!zoomTrackedView(rideWheelZoomDelta(event))) return
      event.preventDefault()
      event.stopPropagation()
    }

    const onContextMenu = (event: MouseEvent) => {
      if (currentRideCam()) event.preventDefault()
    }

    const onDblClick = () => {
      resetRideView()
      followPausedByPanRef.current = false
    }

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    canvas.addEventListener('dblclick', onDblClick)
    canvas.addEventListener('contextmenu', onContextMenu)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)

    let frame = 0
    let prevNow = performance.now()
    let lastBusTelemetryMs = 0
    let zoomedCamera: RideCamera | undefined
    let busTravelMeters = 0
    let lastTelemetryMs = 0
    let lastMilestoneKey = ''
    let lastFleetTelemetryMs = 0
    let lastFleetMilestoneKey = ''
    let carriedPose: { key: string; lat: number; lon: number; elevation: number } | undefined
    // Date.now() is whole milliseconds; frame timestamps keep train motion even at 60 fps.
    let wallClockOffsetMs = Date.now() - performance.now()

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick)
      const dtSec = Math.min(0.05, Math.max(0.001, (now - prevNow) / 1000))
      prevNow = now
      if (document.visibilityState !== 'visible') return
      zoomBaseRef.current = undefined

      let point: { lat: number; lon: number; bearing?: number } | undefined
      let camera: RideCamera | undefined
      let windowSide: WindowSide = 'right'
      let baseElev = 0
      let trackPitchRad = 0
      let tunnelTail: RideTunnelTail | undefined
      let cabForward = 8.4
      let windowLateral = 1.66
      let travelDistance = 0
      let isMoving = false
      let nextKey = ''

      if (mode === 'metro') {
        const clockOffsetMs = Date.now() - performance.now()
        if (Math.abs(clockOffsetMs - wallClockOffsetMs) > 50) wallClockOffsetMs = clockOffsetMs
        const wallNowMs = now + wallClockOffsetMs
        const sampledFleet = metroFleetMotionRef.current
          ? metroFleetMotionRef.current.sampleAt(wallNowMs, dtSec)
          : []
        metroSampledTrainsRef.current = sampledFleet

        const isJourneyMode =
          (metroFollowRef.current ||
            (Boolean(metroRideRef.current) && !metroFleetRideRef.current)) &&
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
          const live = metroLiveRef.current?.(wallNowMs)
          metroLiveFrameRef.current = live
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
          const anchorCar = metroCameraCar(camera, live.cars)
          point = anchorCar ?? live.state.position
          const activeLegTrack = journeyTracks[live.state.activeLegIndex]
          const legElevSample = activeLegTrack?.elevationSampler?.sampleAt(
            live.state.activeLegDistanceMeters,
          )
          baseElev =
            anchorCar?.zMeters ??
            (legElevSample
              ? legElevSample.metroZ + 0.18
              : activeLegTrack?.grade === 'elevated'
                ? 10.18
                : 0.36)
          trackPitchRad = anchorCar?.pitchRad ?? legElevSample?.pitchRad ?? 0
          const tailCar = live.cars.at(-1)
          if (tailCar?.zMeters !== undefined) {
            tunnelTail = {
              lat: tailCar.lat,
              lon: tailCar.lon,
              bearing: tailCar.bearing,
              elevationMeters: tailCar.zMeters,
              pitchRad: tailCar.pitchRad ?? 0,
            }
          }
          cabForward = METRO_CAB_FORWARD_METERS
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
          const anchor = metroCameraCar(camera, targetTrain.cars) ?? targetTrain
          point = { lat: anchor.lat, lon: anchor.lon, bearing: anchor.bearing }
          const lineTrack = networkTracks.find((t) => t.lineId === targetTrain.record.lineId)
          const fleetElevSample = lineTrack
            ? sampleTrackElevationAtGeo(
                lineTrack.coords,
                lineTrack.cumDistMeters,
                lineTrack.elevationSampler,
                anchor.lon,
                anchor.lat,
              )
            : undefined
          baseElev = fleetElevSample
            ? fleetElevSample.metroZ + 0.18
            : lineTrack?.grade === 'elevated'
              ? 10.18
              : 0.36
          if (fleetElevSample && lineTrack) {
            // Use the projected centerline distance (not directional track distMeters,
            // which is reversed on RETURN trains) so elevation ramp pitch sign is exact.
            const trackBearing = sampleTrackPolyline(
              lineTrack.coords,
              lineTrack.cumDistMeters,
              fleetElevSample.distMeters,
            ).bearing
            const sameDir = Math.abs(shortestAngleDelta(anchor.bearing - trackBearing)) <= 90
            trackPitchRad = sameDir ? fleetElevSample.pitchRad : -fleetElevSample.pitchRad
            const tailCar = targetTrain.cars.at(-1)
            const tailElev =
              tailCar &&
              sampleTrackElevationAtGeo(
                lineTrack.coords,
                lineTrack.cumDistMeters,
                lineTrack.elevationSampler,
                tailCar.lon,
                tailCar.lat,
              )
            if (tailCar && tailElev) {
              tunnelTail = {
                lat: tailCar.lat,
                lon: tailCar.lon,
                bearing: tailCar.bearing,
                elevationMeters: tailElev.metroZ + 0.18,
                pitchRad: sameDir ? tailElev.pitchRad : -tailElev.pitchRad,
              }
            }
          }
          cabForward = METRO_CAB_FORWARD_METERS
          travelDistance = targetTrain.distMeters ?? 0
          isMoving = targetTrain.record.status === 'IN_PROGRESS'
          nextKey = `metro-fleet:${targetTrain.record.id}:${camera ?? 'follow'}`
        } else {
          // Idle 2D exploration: fleet trains glide smoothly without overriding user camera.
          return
        }
      } else if (bmtcId) {
        const pose = busMotion.poseAt(bmtcId, now)
        if (!pose) return
        liveBusPoseRef.current = { id: bmtcId, ...pose }
        if (now - lastBusTelemetryMs >= 500) {
          lastBusTelemetryMs = now
          const tracked = lastTrackedVehicleRef.current
          const trip =
            tracked?.id === bmtcId ? busRoadsRef.current.tripOf(tracked.vehicle) : undefined
          callbacks.current.onBusTelemetry?.(
            bmtcId,
            pose,
            typeof trip === 'object' ? trip.pattern.id : undefined,
          )
        }
        camera = rideRef.current?.vehicleId === bmtcId ? rideRef.current.camera : undefined
        point = camera && camera !== 'map' ? sharedCityStreets().inLane(bmtcId, pose, now) : pose
        windowSide = rideRef.current?.windowSide ?? 'right'
        cabForward = 6.0
        windowLateral = 1.4
        isMoving = pose.speedMps > 0.5
        busTravelMeters += pose.speedMps * dtSec
        travelDistance = busTravelMeters
        nextKey = `bmtc:${bmtcId}:${camera ?? 'follow'}`
      }

      if (!point) return

      if (
        camera !== 'chase' ||
        !tunnelTail ||
        tunnelTail.elevationMeters > RIDE_TUNNEL_VIEW_DEPTH_METERS
      ) {
        tunnelTail = undefined
      } else {
        nextKey += ':tunnel'
      }

      // The vehicle, its wheels, traffic and snow move even while the camera itself stands still
      if (camera) map.triggerRepaint()

      // A drag moves the map itself here; the camera picks its vehicle up again afterwards
      if (
        (!camera && followPausedByPanRef.current) ||
        (camera === 'map' && activePointers.current.size === 1)
      ) {
        cameraKey.current = ''
        smoothedCameraRef.current = undefined
        carriedPose = undefined
        return
      }

      if (camera !== zoomedCamera) {
        zoomedCamera = camera
        zoomOffsetRef.current.wanted = 0
      }
      if (camera === 'orbit' && !reducedMotion && now >= orbitInteractionUntilRef.current) {
        orbitSpinRef.current = (orbitSpinRef.current + dtSec * 10) % 360
      }

      if (cameraKey.current !== nextKey) {
        cameraKey.current = nextKey
        lookYawRef.current = 0
        lookPitchRef.current = 0
        transitionBlendRef.current = 0
        if (!smoothedCameraRef.current) {
          // The map's view already contains the zoom shown so far
          zoomOffsetRef.current.shown = 0
          const c = map.getCenter()
          smoothedCameraRef.current = {
            center: [c.lng, c.lat],
            zoom: map.getZoom(),
            bearing: map.getBearing(),
            pitch: map.getPitch(),
            fov: lastFovRef.current,
            elevation: baseElev,
          }
        } else if (
          camera &&
          distanceMeters(point, {
            lat: smoothedCameraRef.current.center[1],
            lon: smoothedCameraRef.current.center[0],
          }) > 500
        ) {
          // Switching to a distant train: cut instead of flying across the city.
          smoothedCameraRef.current = undefined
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
        orbitPitch: orbitPitchRef.current,
        lookYaw: lookYawRef.current,
        lookPitch: lookPitchRef.current,
        windowSide,
        baseElevationMeters: baseElev,
        pitchRad: trackPitchRad,
        consistMidOffsetMeters: 0,
        cabForwardMeters: cabForward,
        windowCoachOffsetMeters: 0,
        windowLateralMeters: windowLateral,
        viewportWidth: map.getCanvas().clientWidth || 1280,
        viewportHeight: map.getCanvas().clientHeight || 800,
        travelDistanceMeters: travelDistance,
        isMoving,
        reducedMotion,
        tunnelTail,
      })

      let prevCam = smoothedCameraRef.current ?? target
      const pose = { key: nextKey, lat: point.lat, lon: point.lon, elevation: baseElev }
      if (carriedPose?.key === nextKey) prevCam = carryRideCameraPose(prevCam, carriedPose, pose)
      carriedPose = pose
      const smoothedCam = smoothRideCameraPose(prevCam, target, dtSec, {
        transitionProgress: transitionBlendRef.current,
        reducedMotion,
      })
      smoothedCameraRef.current = smoothedCam

      // The viewer's zoom eases on its own, so it feels the same in every view
      zoomBaseRef.current = { target, camera, tunnelTail }
      const zoomOffset = zoomOffsetRef.current
      zoomOffset.shown = reducedMotion
        ? zoomOffset.wanted
        : dampScalar(zoomOffset.shown, zoomOffset.wanted, 11, dtSec)
      const nextCam = applyRideZoom(smoothedCam, {
        zoomOffset: zoomOffset.shown,
        camera,
        tunnelTail,
      })

      if (Math.abs(nextCam.fov - lastFovRef.current) > 0.005) {
        map.setVerticalFieldOfView(nextCam.fov)
        lastFovRef.current = nextCam.fov
      }

      const sceneLift =
        mode === 'metro' && camera
          ? rideSceneLiftMeters(nextCam, map.getCanvas().clientHeight || 800)
          : 0
      const elevation = nextCam.elevation + sceneLift
      const curCenter = map.getCenter()
      const poseChanged =
        Math.abs(metroSceneLiftRef.current - sceneLift) > 1e-4 ||
        Math.abs(curCenter.lng - nextCam.center[0]) > 1e-9 ||
        Math.abs(curCenter.lat - nextCam.center[1]) > 1e-9 ||
        Math.abs(map.getZoom() - nextCam.zoom) > 0.0004 ||
        Math.abs(shortestAngle(map.getBearing() - nextCam.bearing)) > 0.015 ||
        Math.abs(map.getPitch() - nextCam.pitch) > 0.015 ||
        Math.abs(map.getCenterElevation() - elevation) > 0.01

      if (poseChanged) {
        metroSceneLiftRef.current = sceneLift
        map.jumpTo({
          center: nextCam.center,
          zoom: nextCam.zoom,
          bearing: nextCam.bearing,
          pitch: nextCam.pitch,
          elevation,
        })
      }
    }

    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('dblclick', onDblClick)
      canvas.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      activePointers.current.clear()
      pointerDown.current = false
      zoomBaseRef.current = undefined
      metroLiveFrameRef.current = undefined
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
      hoveredBusClusterId.current = null
      setBusClusterTooltip(null)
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
      selectedLine: buildMetroSelectedLineGeoJson(
        metro.lines,
        metro.shapes,
        metro.selectedLineId,
        metro.activeFilters,
      ),
      futureStations: buildMetroFutureStationsGeoJson(
        metro.lines,
        metro.activeFilters,
        metro.selectedLineId,
        Boolean(metro.selectedJourney),
      ),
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
    const bounds = getMetroLinesBounds(
      metro.lines,
      metro.shapes,
      metro.selectedLineId,
      metro.activeFilters,
    )
    if (!bounds) return
    map.fitBounds(bounds, {
      padding: mapPadding(map, sidebarCollapsed),
      maxZoom: 13.5,
      duration: 750,
    })
  }, [
    metro?.activeFilters,
    metro?.lines,
    metro?.selectedLineId,
    metro?.selectedStationId,
    metro?.shapes,
    mode,
    ready,
    sidebarCollapsed,
  ])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map) return
    const source = map.getSource('stops') as GeoJSONSource | undefined
    if (mode !== 'bmtc') {
      source?.setData(empty)
      return
    }
    // No stop is drawn on the city view, so thousands of them are only sent once someone zooms in
    const showStops = () => {
      if (map.getZoom() < STOPS_LOAD_ZOOM) return
      map.off('zoom', showStops)
      source?.setData(
        pointCollection(stops, (stop) => ({
          stopId: stop.id,
          stopName: stop.name,
          routeCount: stop.routes.length,
        })),
      )
    }
    map.on('zoom', showStops)
    showStops()
    return () => {
      map.off('zoom', showStops)
    }
  }, [mode, ready, stops])

  useEffect(() => {
    if (!ready) return
    // History playback hands over a position a second, already blended between GPS reports
    busMotion.update(
      vehicles,
      performance.now(),
      mapTimestampRef.current === null || mapTimestampRef.current === undefined ? undefined : 1.25,
    )
    const trackedId = ride?.vehicleId ?? followVehicleId
    const trackedVehicle = vehicles.find((vehicle) => vehicle.id === trackedId)
    if (trackedId && trackedVehicle)
      lastTrackedVehicleRef.current = { id: trackedId, vehicle: trackedVehicle }
  }, [followVehicleId, ready, ride?.vehicleId, vehicles])

  useEffect(() => {
    if (!ready) return
    if (mode !== 'bmtc') {
      for (const id of ['vehicles', 'route-vehicles']) {
        const source = mapRef.current?.getSource(id) as GeoJSONSource | undefined
        source?.setData(empty)
      }
      syncVehiclesRef.current = null
      return
    }
    /** A bus where it is drawn now; `vehicle` is its last report, unchanged between ticks. */
    type DrawnBus = { id: string; lat: number; lon: number; bearing?: number; vehicle: Vehicle }
    const vehicleProperties = ({ bearing, vehicle }: DrawnBus) => {
      const route = routesById.get(vehicle.routeId)
      return {
        vehicleId: vehicle.id,
        routeNumber: route?.number ?? '',
        bearing: bearing ?? 0,
        marker: vehicleMarker(vehicle, route),
      }
    }
    const update = () => {
      const map = mapRef.current
      if (!map || document.visibilityState !== 'visible') return
      // Flat markers are hidden in the 3D views, and off-screen ones need no work up close
      if (rideRef.current && rideRef.current.camera !== 'map') return
      const now = performance.now()
      const trackedId = trackedVehicleIdRef.current
      const lastTracked = lastTrackedVehicleRef.current
      const shown = vehiclesRef.current
      const all =
        trackedId &&
        lastTracked?.id === trackedId &&
        !shown.some((vehicle) => vehicle.id === trackedId)
          ? [...shown, lastTracked.vehicle]
          : shown
      const view = map.getZoom() >= UNCLUSTERED_ZOOM ? map.getBounds() : undefined
      const marginLat = view ? (view.getNorth() - view.getSouth()) * 0.2 : 0
      const marginLon = view ? (view.getEast() - view.getWest()) * 0.2 : 0
      const moving: DrawnBus[] = []
      for (const vehicle of all) {
        const pose = busMotion.poseAt(vehicle.id, now)
        const { lat, lon, bearing } = pose ?? vehicle
        if (
          view &&
          (lat < view.getSouth() - marginLat ||
            lat > view.getNorth() + marginLat ||
            lon < view.getWest() - marginLon ||
            lon > view.getEast() + marginLon)
        )
          continue
        moving.push({ id: vehicle.id, lat, lon, bearing, vehicle })
      }
      const setBuses = (sourceId: string, buses: DrawnBus[]) => {
        const source = mapRef.current?.getSource(sourceId) as GeoJSONSource | undefined
        source?.setData(pointCollection(buses, vehicleProperties))
      }
      const isHighlighted = ({ vehicle }: DrawnBus) =>
        vehicle.id === trackedId || vehicle.routeId === highlightRouteRef.current
      const highlighted = moving.filter(isHighlighted)
      if (highlighted.length || highlightedShownRef.current) setBuses('route-vehicles', highlighted)
      highlightedShownRef.current = highlighted.length > 0
      setBuses(
        'vehicles',
        moving.filter((bus) => !isHighlighted(bus)),
      )
    }
    let queued = false
    let stopped = false
    /** Several effects ask for this at once when the map gets ready; sending every bus is not cheap. */
    const queueUpdate = () => {
      if (queued) return
      queued = true
      void yieldToMain().then(() => {
        queued = false
        if (!stopped) update()
      })
    }
    syncVehiclesRef.current = queueUpdate
    queueUpdate()
    let frame = 0
    let lastUpdate = performance.now()
    let wasClose = false
    const animate = (now: number) => {
      frame = requestAnimationFrame(animate)
      busMotion.settle(now)
      const zoom = mapRef.current?.getZoom() ?? 0
      const isClose = zoom >= UNCLUSTERED_ZOOM
      if (isClose === wasClose && now - lastUpdate < busMarkerIntervalMs(zoom)) return
      wasClose = isClose
      lastUpdate = now
      update()
    }
    frame = requestAnimationFrame(animate)
    document.addEventListener('visibilitychange', update)
    return () => {
      stopped = true
      syncVehiclesRef.current = null
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', update)
    }
  }, [busMotion, mode, ready, routesById])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || mode !== 'bmtc') return
    const requestRoads = () => {
      const routeIds = new Set<string>()
      const wanted: string[] = []
      const view = map.getZoom() >= BUS_ROADS_ZOOM ? map.getBounds() : undefined
      const trackedId = trackedVehicleIdRef.current
      for (const vehicle of vehiclesRef.current) {
        if (vehicle.id !== trackedId && !view?.contains([vehicle.lon, vehicle.lat])) continue
        routeIds.add(vehicle.routeId)
        if (vehicle.id === trackedId) wanted.unshift(vehicle.id)
        else wanted.push(vehicle.id)
      }
      busRoads.request(routeIds, () => busMotion.replan(performance.now(), wanted))
    }
    requestRoads()
    map.on('moveend', requestRoads)
    return () => {
      map.off('moveend', requestRoads)
    }
  }, [busMotion, busRoads, followVehicleId, mode, ready, ride?.vehicleId, vehicles.length > 0])

  useEffect(() => {
    if (!ready) return
    syncVehiclesRef.current?.()
  }, [highlightRouteId, ready, vehicles])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map) return
    let frame = 0
    const emitBounds = () => {
      frame = 0
      const bounds = map.getBounds()
      callbacks.current.onBoundsChange?.({
        south: bounds.getSouth(),
        north: bounds.getNorth(),
        west: bounds.getWest(),
        east: bounds.getEast(),
      })
    }
    const scheduleEmit = () => {
      if (!frame) frame = requestAnimationFrame(emitBounds)
    }
    emitBounds()
    map.on('move', scheduleEmit)
    map.on('moveend', emitBounds)
    map.on('resize', scheduleEmit)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      map.off('move', scheduleEmit)
      map.off('moveend', emitBounds)
      map.off('resize', scheduleEmit)
    }
  }, [ready])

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
          : 'Interactive map of live buses in Bengaluru'
      }
    >
      <div className="map-host" ref={container} />
      {christmasMode && !(isRiding && activeRideCamera !== 'map' && rideLayerState === 'ready') && (
        <Suspense fallback={null}>
          <ChristmasSnowOverlay active mapTheme={mapTheme} />
        </Suspense>
      )}
      {mode === 'bmtc' && !ride && busClusterTooltip && (
        <div
          className={`stop-cluster-tooltip is-${busClusterTooltip.placement}`}
          style={{ left: busClusterTooltip.x, top: busClusterTooltip.y }}
          role="tooltip"
        >
          <strong>
            {busClusterTooltip.count.toLocaleString()}{' '}
            {busClusterTooltip.count === 1 ? 'live bus' : 'live buses'}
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
      {isRiding && !mapInitError && (
        <div className="ride-zoom-controls" role="group" aria-label="Ride zoom">
          <Button
            variant="ghost"
            size="icon"
            className="ride-top-btn"
            onClick={() => zoomTrackedView(0.6)}
            aria-label="Zoom ride view in"
            title="Zoom in (+)"
          >
            <Plus size={17} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="ride-top-btn"
            onClick={() => zoomTrackedView(-0.6)}
            aria-label="Zoom ride view out"
            title="Zoom out (−)"
          >
            <Minus size={17} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="ride-top-btn"
            onClick={resetRideView}
            aria-label="Reset ride view"
            title="Reset view (0)"
          >
            <RotateCcw size={16} />
          </Button>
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
                const metroBounds = getMetroLinesBounds(
                  metro.lines,
                  metro.shapes,
                  undefined,
                  metro.activeFilters,
                )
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
            onClick={() => zoomMap(1)}
            aria-label="Zoom in"
            title="Zoom in"
          >
            <Plus />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="map-control-button"
            onClick={() => zoomMap(-1)}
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

export default MapCanvas
