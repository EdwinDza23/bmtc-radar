import { useEffect, useMemo, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, Map as MapInstance } from 'maplibre-gl'
import type { FeatureCollection, Point } from 'geojson'
import type { Route, Stop, Vehicle } from './types'
import { computeRideCameraTarget, isWebGLAvailable, type RideCamera } from './core/tracking'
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
import type { MetroJourneyOption } from './features/metro/metro-routing'
import type { MetroLegTrackGeometry, MetroTrackingState } from './features/metro/metro-tracking'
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
  ride?: { camera: RideCamera }
  trackingSnapshot?: MetroTrackingState
  estimatorTracks?: MetroLegTrackGeometry[]
  getLiveTracking?: () =>
    | {
        state: MetroTrackingState
        cars: { lat: number; lon: number; bearing: number; lineId: string }[]
      }
    | undefined
  onRideWebGLUnavailable?: () => void
  onSelectLine: (lineId: string) => void
  onSelectStation: (stationId: string) => void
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
  onLocate: (position: { lat: number; lon: number } | undefined) => void
  onRequestLocate: () => void
  sidebarCollapsed: boolean
  mapTheme: 'light' | 'dark'
  followVehicleId?: string
  ride?: { vehicleId: string; camera: RideCamera }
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
  return { top: 76, bottom: 100, left: sidebarCollapsed ? 82 : 420, right: 70 }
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
    onRideWebGLUnavailable: metro?.onRideWebGLUnavailable,
  })
  const metroLiveRef = useRef(metro?.getLiveTracking)
  const metroRideRef = useRef(metro?.ride)
  const metroFollowRef = useRef(Boolean(metro?.followActive))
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
  const orbitOffset = useRef(0)
  const orbitZoomRef = useRef<number | undefined>(undefined)
  const orbitPitchRef = useRef<number | undefined>(undefined)
  const lastRideHeading = useRef(0)
  const cameraKey = useRef('')
  const cameraTransitionUntil = useRef(0)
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
  const routesById = useMemo(() => new Map(routes.map((route) => [route.id, route])), [routes])
  callbacks.current = { onStop, onVehicle }
  modeRef.current = mode
  metroCallbacksRef.current = {
    onSelectLine: metro?.onSelectLine,
    onSelectStation: metro?.onSelectStation,
    onRideWebGLUnavailable: metro?.onRideWebGLUnavailable,
  }
  metroLiveRef.current = metro?.getLiveTracking
  metroRideRef.current = metro?.ride
  metroFollowRef.current = Boolean(metro?.followActive)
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

    map.on('load', async () => {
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
        clusterMaxZoom: 12.2,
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
      let vehicleLayerId = 'vehicle-icons'
      try {
        const markerNames = ['bus-blue', 'bus-vajra', 'bus-purple', 'bus-ksrtc'] as const
        const markers = await Promise.all(
          markerNames.map(async (name) => [name, await loadVectorMarker(name)] as const),
        )
        if (mapRef.current !== map) return
        for (const [name, image] of markers) {
          if (!map.hasImage(name)) map.addImage(name, image, { pixelRatio: 2 })
        }
        map.addLayer({
          id: vehicleLayerId,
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
          },
        })
      } catch (error) {
        console.error('Bus vector markers could not be loaded:', error)
        vehicleLayerId = 'vehicle-fallback-dots'
        map.addLayer({
          id: vehicleLayerId,
          type: 'circle',
          source: 'vehicles',
          filter: ['!', ['has', 'point_count']],
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 5, 13, 7, 17, 9],
            'circle-color': '#1479c9',
            'circle-stroke-color': '#fffdf9',
            'circle-stroke-width': 2.5,
          },
        })
      }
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
      map.on('click', vehicleLayerId, (event) => {
        if (modeRef.current !== 'bmtc') return
        const vehicleId = String(event.features?.[0]?.properties?.vehicleId ?? '')
        if (vehicleId) callbacks.current.onVehicle(vehicleId)
      })
      for (const layer of [
        'stop-clusters',
        'stop-dots',
        'stop-labels',
        'vehicle-clusters',
        'vehicle-cluster-count',
        vehicleLayerId,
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
      wasRiding.current = true
    } else if (!isRiding && wasRiding.current) {
      wasRiding.current = false
      orbitZoomRef.current = undefined
      orbitPitchRef.current = undefined
      if (returnView.current) map.easeTo({ ...returnView.current, duration: 650 })
      returnView.current = undefined
    }
  }, [ready, isRiding])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || !isRiding || !map.isStyleLoaded()) return

    const nativeBuildings = (map.getStyle().layers ?? [])
      .map((layer) => {
        if (
          layer.type !== 'fill' ||
          !('source' in layer) ||
          typeof layer.source !== 'string' ||
          !('source-layer' in layer) ||
          layer['source-layer'] !== 'building'
        )
          return undefined
        return { id: layer.id, source: layer.source, sourceLayer: layer['source-layer'] }
      })
      .filter((layer): layer is { id: string; source: string; sourceLayer: string } =>
        Boolean(layer),
      )
    const hiddenBuildingLayers: string[] = []
    const buildingSource = nativeBuildings[0]
    if (
      buildingSource?.source &&
      buildingSource.sourceLayer &&
      !map.getLayer('bmtc-ride-buildings')
    ) {
      for (const layer of nativeBuildings) {
        map.setLayoutProperty(layer.id, 'visibility', 'none')
        hiddenBuildingLayers.push(layer.id)
      }
      const before = map.getStyle().layers?.find((layer) => layer.type === 'symbol')?.id
      map.addLayer(
        {
          id: 'bmtc-ride-buildings',
          type: 'fill-extrusion',
          source: buildingSource.source,
          'source-layer': buildingSource.sourceLayer,
          minzoom: 14,
          paint: {
            'fill-extrusion-color': mapTheme === 'dark' ? '#586b7d' : '#d9d2c4',
            'fill-extrusion-height': ['coalesce', ['get', 'render_height'], ['get', 'height'], 8],
            'fill-extrusion-base': [
              'coalesce',
              ['get', 'render_min_height'],
              ['get', 'min_height'],
              0,
            ],
            'fill-extrusion-opacity': 0.92,
            'fill-extrusion-vertical-gradient': true,
          },
        },
        before,
      )
    }

    return () => {
      if (mapRef.current === map) {
        if (map.getLayer('bmtc-ride-buildings')) map.removeLayer('bmtc-ride-buildings')
        for (const id of hiddenBuildingLayers) {
          if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible')
        }
      }
    }
  }, [isRiding, mapTheme, ready])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || mode !== 'bmtc' || !ride || !map.isStyleLoaded()) return
    let cancelled = false

    const markerLayer = map.getLayer('vehicle-icons')
      ? 'vehicle-icons'
      : map.getLayer('vehicle-fallback-dots')
        ? 'vehicle-fallback-dots'
        : undefined
    if (markerLayer) {
      map.setFilter(markerLayer, [
        'all',
        ['!', ['has', 'point_count']],
        ['!=', ['get', 'vehicleId'], ride.vehicleId],
      ])
    }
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
              if (!currentRide || currentRide.camera === 'front') return undefined
              const motion = motionRef.current.get(currentRide.vehicleId)
              if (!motion) return undefined
              const displaySeconds =
                mapTimestampRef.current === null || mapTimestampRef.current === undefined
                  ? Date.now() / 1000
                  : mapTimestampRef.current / 1000
              const elapsed = Math.max(0, Math.min(18, displaySeconds - motion.timestamp))
              const position =
                motion.speed !== undefined && motion.bearing !== undefined && elapsed > 0
                  ? advancePosition(motion.lat, motion.lon, motion.bearing, motion.speed * elapsed)
                  : { lat: motion.lat, lon: motion.lon }
              return { ...position, bearing: motion.bearing }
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
    const map = mapRef.current
    const metroJourneyId = metro?.selectedJourney?.id ?? ''
    if (
      !ready ||
      !map ||
      mode !== 'metro' ||
      !metro?.ride ||
      !metroJourneyId ||
      !map.isStyleLoaded()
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
              tracks: metro.estimatorTracks ?? [],
              linesById,
              isDark: mapTheme === 'dark',
              getRideState: () => {
                const currentCamera = metroRideRef.current?.camera
                const live = metroLiveRef.current?.()
                if (!currentCamera || !live) return undefined
                return {
                  camera: currentCamera,
                  cars: live.cars,
                  activeLineId: live.state.activeLineId,
                  activeLegIndex: live.state.activeLegIndex,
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
    metro?.lines,
    metro?.selectedJourney?.id,
    Boolean(metro?.ride),
    mode,
    ready,
  ])

  useEffect(() => {
    const map = mapRef.current
    const id = ride?.vehicleId ?? followVehicleId
    if (!ready || !map || mode !== 'bmtc' || !id) return

    const canvas = map.getCanvas()
    const onPointerDown = (event: PointerEvent) => {
      activePointers.current.add(event.pointerId)
      pointerDown.current = true
    }
    const onPointerUp = (event: PointerEvent) => {
      activePointers.current.delete(event.pointerId)
      pointerDown.current = activePointers.current.size > 0
      if (pointerDown.current) return
      if (rideRef.current?.camera === 'orbit') {
        orbitOffset.current = shortestAngle(
          map.getBearing() - lastRideHeading.current - performance.now() * 0.003,
        )
      }
    }
    canvas.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)

    let frame = 0
    let lastCameraUpdate = 0
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick)
      if (document.visibilityState !== 'visible' || pointerDown.current) return
      if (now - lastCameraUpdate < 30) return
      const motion = motionRef.current.get(id)
      if (!motion) return
      const displaySeconds =
        mapTimestampRef.current === null || mapTimestampRef.current === undefined
          ? Date.now() / 1000
          : mapTimestampRef.current / 1000
      const elapsed = Math.max(0, Math.min(18, displaySeconds - motion.timestamp))
      const point =
        motion.speed !== undefined && motion.bearing !== undefined && elapsed > 0
          ? advancePosition(motion.lat, motion.lon, motion.bearing, motion.speed * elapsed)
          : { lat: motion.lat, lon: motion.lon }
      const riding = rideRef.current?.vehicleId === id
      const camera = riding ? rideRef.current?.camera : undefined
      const ahead = camera === 'front' ? 150 : camera === 'chase' ? 52 : 0
      const center =
        ahead && motion.bearing !== undefined
          ? advancePosition(point.lat, point.lon, motion.bearing, ahead)
          : point
      const baseBearing = motion.bearing ?? map.getBearing()
      lastRideHeading.current = baseBearing
      const bearing =
        camera === 'orbit'
          ? shortestAngle(baseBearing + orbitOffset.current + now * 0.003)
          : camera
            ? baseBearing
            : 0
      const target = {
        center: [center.lon, center.lat] as [number, number],
        zoom: camera ? (camera === 'front' ? 17 : 16.6) : 15.4,
        bearing,
        pitch: camera ? (camera === 'front' ? 73 : camera === 'chase' ? 65 : 61) : 0,
      }
      const nextCameraKey = `${id}:${camera ?? 'follow'}`
      if (cameraKey.current !== nextCameraKey) {
        cameraKey.current = nextCameraKey
        cameraTransitionUntil.current = now + 620
        map.easeTo({ ...target, duration: 620 })
        lastCameraUpdate = now
        return
      }
      if (now < cameraTransitionUntil.current) return
      const current = map.getCenter()
      const distance = distanceMeters(
        { lat: current.lat, lon: current.lng },
        { lat: center.lat, lon: center.lon },
      )
      const bearingDelta = Math.abs(shortestAngle(target.bearing - map.getBearing()))
      if (
        distance < 1.2 &&
        bearingDelta < 0.25 &&
        Math.abs(target.pitch - map.getPitch()) < 0.2 &&
        Math.abs(target.zoom - map.getZoom()) < 0.02
      )
        return
      lastCameraUpdate = now
      map.jumpTo(target)
    }
    frame = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(frame)
      canvas.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      activePointers.current.clear()
      pointerDown.current = false
    }
  }, [followVehicleId, mode, ready, ride?.camera, ride?.vehicleId])

  useEffect(() => {
    const map = mapRef.current
    const metroJourneyId = metro?.selectedJourney?.id ?? ''
    const metroActive = Boolean(metro?.followActive || metro?.ride)
    if (!ready || !map || mode !== 'metro' || !metroActive || !metroJourneyId) {
      if (map && mode === 'metro') {
        const trainSource = map.getSource('metro-train-marker') as GeoJSONSource | undefined
        trainSource?.setData(empty)
      }
      return
    }

    const linesById = new Map((metro?.lines ?? []).map((item) => [item.id, item]))
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    const canvas = map.getCanvas()
    let followPausedByPan = false

    const onPointerDown = (event: PointerEvent) => {
      activePointers.current.add(event.pointerId)
      pointerDown.current = true
      if (!metroRideRef.current) followPausedByPan = true
    }
    const onPointerUp = (event: PointerEvent) => {
      activePointers.current.delete(event.pointerId)
      pointerDown.current = activePointers.current.size > 0
      if (pointerDown.current) return
      if (metroRideRef.current?.camera === 'orbit') {
        const spin = reducedMotion ? 0 : performance.now() * 0.003
        orbitOffset.current = shortestAngle(map.getBearing() - lastRideHeading.current - spin)
        orbitZoomRef.current = map.getZoom()
        orbitPitchRef.current = map.getPitch()
      }
    }
    const onWheel = () => {
      if (metroRideRef.current?.camera === 'orbit') {
        orbitZoomRef.current = map.getZoom()
        orbitPitchRef.current = map.getPitch()
      }
    }
    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('wheel', onWheel, { passive: true })
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)

    let frame = 0
    let lastUpdate = 0
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick)
      if (document.visibilityState !== 'visible') return
      const minInterval = reducedMotion ? 120 : 30
      if (now - lastUpdate < minInterval) return
      const live = metroLiveRef.current?.()
      if (!live) return

      const trainSource = map.getSource('metro-train-marker') as GeoJSONSource | undefined
      trainSource?.setData(
        buildMetroTrainGeoJson(live.state, linesById, Boolean(metroRideRef.current)),
      )

      if (pointerDown.current) {
        lastUpdate = now
        return
      }
      if (!metroRideRef.current && followPausedByPan) {
        lastUpdate = now
        return
      }
      if (live.state.trackingSource === 'UNAVAILABLE' || !live.state.position) {
        lastUpdate = now
        return
      }

      const camera = metroRideRef.current?.camera
      const pos = live.state.position
      lastRideHeading.current = pos.bearing ?? map.getBearing()
      const spin = camera === 'orbit' && !reducedMotion ? now * 0.003 : 0
      const target = computeRideCameraTarget({
        point: pos,
        camera,
        currentBearing: map.getBearing(),
        orbitOffset: orbitOffset.current,
        orbitSpinDegrees: spin,
        orbitZoom: orbitZoomRef.current,
        orbitPitch: orbitPitchRef.current,
        aheadFrontMeters: 130,
        aheadChaseMeters: 54,
      })

      const nextCameraKey = `metro:${metroJourneyId}:${camera ?? 'follow'}`
      if (cameraKey.current !== nextCameraKey) {
        cameraKey.current = nextCameraKey
        const transitionMs = reducedMotion ? 0 : 580
        cameraTransitionUntil.current = now + transitionMs
        if (transitionMs === 0) map.jumpTo(target)
        else map.easeTo({ ...target, duration: transitionMs })
        lastUpdate = now
        return
      }
      if (now < cameraTransitionUntil.current) {
        lastUpdate = now
        return
      }

      const current = map.getCenter()
      const distance = distanceMeters(
        { lat: current.lat, lon: current.lng },
        { lat: target.center[1], lon: target.center[0] },
      )
      const bearingDelta = Math.abs(shortestAngle(target.bearing - map.getBearing()))
      if (
        distance < 1.0 &&
        bearingDelta < 0.25 &&
        Math.abs(target.pitch - map.getPitch()) < 0.2 &&
        Math.abs(target.zoom - map.getZoom()) < 0.02
      ) {
        lastUpdate = now
        return
      }
      lastUpdate = now
      map.jumpTo(target)
    }

    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('wheel', onWheel)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      activePointers.current.clear()
      pointerDown.current = false
    }
  }, [
    metro?.followActive,
    metro?.lines,
    metro?.ride?.camera,
    metro?.selectedJourney?.id,
    mode,
    ready,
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
    const linesById = new Map(metro.lines.map((item) => [item.id, item]))
    updateMetroLayerData(map, {
      train: buildMetroTrainGeoJson(
        metro.followActive || metro.ride ? metro.trackingSnapshot : undefined,
        linesById,
        Boolean(metro.ride),
      ),
    })
  }, [metro?.followActive, metro?.lines, metro?.ride, metro?.trackingSnapshot, mode, ready])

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
      onLocate(undefined)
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
      () => onLocate(undefined),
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
