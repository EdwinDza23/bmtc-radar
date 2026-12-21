import { useEffect, useMemo, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, Map as MapInstance } from 'maplibre-gl'
import type { FeatureCollection, Point } from 'geojson'
import type { Route, Stop, Vehicle } from './types'
import { vehicleMarker } from './vehicleMarkers'
import { Button } from './components/ui/button'
import { Compass, House, LocateFixed, Minus, Plus } from 'lucide-react'

type Props = {
  routes: Route[]
  stops: Stop[]
  vehicles: Vehicle[]
  line?: [number, number][]
  focusedStop?: Stop
  onStop: (stopId: string) => void
  onVehicle: (vehicleId: string) => void
  locateRequest: number
  location?: { lat: number; lon: number }
  onLocate: (position: { lat: number; lon: number } | undefined) => void
  onRequestLocate: () => void
  sidebarCollapsed: boolean
  mapTheme: 'light' | 'dark'
}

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

function distanceMeters(a: VehicleMotion, b: VehicleMotion) {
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
  routes,
  stops,
  vehicles,
  line,
  focusedStop,
  onStop,
  onVehicle,
  locateRequest,
  location,
  onLocate,
  onRequestLocate,
  sidebarCollapsed,
  mapTheme,
}: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapInstance | null>(null)
  const viewRef = useRef<{ center: [number, number]; zoom: number; bearing: number } | undefined>(undefined)
  const callbacks = useRef({ onStop, onVehicle })
  const vehiclesRef = useRef(vehicles)
  const motionRef = useRef(new Map<string, VehicleMotion>())
  const handledLocateRequest = useRef(0)
  const [ready, setReady] = useState(false)
  const routesById = useMemo(() => new Map(routes.map((route) => [route.id, route])), [routes])
  callbacks.current = { onStop, onVehicle }
  vehiclesRef.current = vehicles

  useEffect(() => {
    if (!container.current) return
    setReady(false)
    const map = new maplibregl.Map({
      container: container.current,
      style:
        mapTheme === 'dark'
          ? 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
          : 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
      center: viewRef.current?.center ?? [77.5946, 12.9716],
      zoom: viewRef.current?.zoom ?? 11,
      bearing: viewRef.current?.bearing ?? 0,
      minZoom: 9,
      maxZoom: 18,
      attributionControl: false,
      cooperativeGestures: false,
    })
    mapRef.current = map
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left')
    map.scrollZoom.enable()
    map.touchZoomRotate.enable()
    map.doubleClickZoom.enable()
    map.on('moveend', () => {
      const center = map.getCenter()
      viewRef.current = { center: [center.lng, center.lat], zoom: map.getZoom(), bearing: map.getBearing() }
    })

    map.on('load', async () => {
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
          'line-color': '#fffdf9',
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
          'line-color': '#168567',
          'line-width': 5,
          'line-opacity': 0.94,
        },
      })
      map.addLayer({
        id: 'stop-clusters',
        type: 'circle',
        source: 'stops',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#e0eee7',
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2,
          'circle-radius': ['step', ['get', 'point_count'], 15, 10, 18, 30, 22],
        },
      })
      map.addLayer({
        id: 'stop-cluster-count',
        type: 'symbol',
        source: 'stops',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-size': 11,
        },
        paint: { 'text-color': '#174a3b' },
      })
      map.addLayer({
        id: 'stop-dots',
        type: 'circle',
        source: 'stops',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 2, 13, 4, 17, 6],
          'circle-color': '#fffdf9',
          'circle-stroke-color': '#558d77',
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
          'text-color': '#345447',
          'text-halo-color': '#fffdf9',
          'text-halo-width': 1.2,
        },
      })
      map.addLayer({
        id: 'vehicle-clusters',
        type: 'circle',
        source: 'vehicles',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#dcecf4',
          'circle-stroke-color': '#fffdf9',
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
        paint: { 'text-color': '#15506e' },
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

      map.on('click', 'stop-clusters', (event) => {
        const feature = event.features?.[0]
        if (!feature) return
        const source = map.getSource('stops') as GeoJSONSource
        const clusterId = Number(feature.properties?.cluster_id)
        void source.getClusterExpansionZoom(clusterId).then((zoom) => {
          const coordinates = (feature.geometry as Point).coordinates as [number, number]
          map.easeTo({ center: coordinates, zoom })
        })
      })
      map.on('click', 'stop-dots', (event) => {
        const stopId = String(event.features?.[0]?.properties?.stopId ?? '')
        if (stopId) callbacks.current.onStop(stopId)
      })
      const expandVehicleCluster = (event: maplibregl.MapLayerMouseEvent) => {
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
        map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'))
        map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''))
      }
      setReady(true)
    })
    map.on('error', (event) => {
      if (event.error) console.warn('Map layer issue:', event.error.message)
    })

    return () => {
      map.remove()
      mapRef.current = null
    }
  }, [mapTheme])

  useEffect(() => {
    if (!ready || !mapRef.current) return
    const source = mapRef.current.getSource('stops') as GeoJSONSource | undefined
    source?.setData(
      pointCollection(stops, (stop) => ({
        stopId: stop.id,
        stopName: stop.name,
        routeCount: stop.routes.length,
      })),
    )
  }, [ready, stops])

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
        if (seconds >= 3 && seconds <= 240 && measuredSpeed <= 38) {
          sample.speed ??= measuredSpeed
          sample.bearing ??= bearingBetween(prior, sample)
        }
      }
      sample.bearing ??= prior?.bearing
      next.set(vehicle.id, sample)
    }
    motionRef.current = next
  }, [ready, vehicles])

  useEffect(() => {
    if (!ready) return
    const update = () => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now() / 1000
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
    update()
    const timer = window.setInterval(update, 750)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [ready, routesById])

  useEffect(() => {
    if (!ready || !mapRef.current) return
    const source = mapRef.current.getSource('active-route') as GeoJSONSource | undefined
    if (!line || line.length < 2) {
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
    const bounds = new maplibregl.LngLatBounds()
    for (const point of line) bounds.extend(point)
    mapRef.current.fitBounds(bounds, {
      padding: mapPadding(mapRef.current, sidebarCollapsed),
      maxZoom: 13.7,
      duration: 800,
    })
  }, [line, ready, sidebarCollapsed])

  useEffect(() => {
    if (!ready || !mapRef.current || !focusedStop) return
    mapRef.current.flyTo({
      center: [focusedStop.lon, focusedStop.lat],
      zoom: 14.6,
      padding: mapPadding(mapRef.current, sidebarCollapsed),
      duration: 750,
    })
  }, [focusedStop, ready, sidebarCollapsed])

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
    <div className="map-canvas" aria-label="Interactive map of Bengaluru bus stops and live buses">
      <div className="map-host" ref={container} />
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
              const bounds = new maplibregl.LngLatBounds()
              for (const vehicle of vehicles) bounds.extend([vehicle.lon, vehicle.lat])
              if (vehicles.length) {
                map.fitBounds(bounds, { padding: mapPadding(map, sidebarCollapsed), maxZoom: 14, duration: 450 })
              } else {
                map.easeTo({ center: [77.5946, 12.9716], zoom: 11, bearing: 0, duration: 450 })
              }
            }}
            aria-label="Show all buses"
            title="Show all buses"
          >
            <House />
          </Button>
        </div>
        <div className="map-control-group map-zoom-group">
          <Button
            variant="outline"
            size="icon"
            className="map-control-button"
            onClick={() => mapRef.current?.easeTo({ zoom: Math.min(18, (mapRef.current?.getZoom() ?? 11) + 1), duration: 220 })}
            aria-label="Zoom in"
            title="Zoom in"
          >
            <Plus />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="map-control-button"
            onClick={() => mapRef.current?.easeTo({ zoom: Math.max(9, (mapRef.current?.getZoom() ?? 11) - 1), duration: 220 })}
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

export function decodePolyline(encoded: string): [number, number][] {
  const coordinates: [number, number][] = []
  let index = 0
  let latitude = 0
  let longitude = 0
  while (index < encoded.length) {
    const values: number[] = []
    for (let component = 0; component < 2; component++) {
      let result = 0
      let shift = 0
      let byte: number
      do {
        byte = encoded.charCodeAt(index++) - 63
        result |= (byte & 0x1f) << shift
        shift += 5
      } while (byte >= 0x20 && index < encoded.length)
      values.push(result & 1 ? ~(result >> 1) : result >> 1)
    }
    latitude += values[0]!
    longitude += values[1]!
    coordinates.push([longitude / 100_000, latitude / 100_000])
  }
  return coordinates
}
