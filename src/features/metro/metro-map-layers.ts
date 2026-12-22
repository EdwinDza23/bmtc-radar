import type { Feature, FeatureCollection, LineString, Point } from 'geojson'
import { decodePolyline } from '../../core/polyline.ts'
import {
  getLineRenderStyle,
  isLineVisible,
  isStationJourneyEnabled,
  matchesMetroNetworkFilter,
} from './metro-network.ts'
import type {
  MetroLine,
  MetroLineSegment,
  MetroNetworkFilterCategory,
  MetroShapesMap,
  MetroStation,
} from './metro.types.ts'

export const METRO_SOURCE_IDS = ['metro-lines', 'metro-selected-line', 'metro-stations'] as const

export const METRO_LAYER_IDS = [
  'metro-lines-casing',
  'metro-lines-proposed',
  'metro-lines-approved-planned',
  'metro-lines-under-construction',
  'metro-lines-suspended',
  'metro-lines-operational',
  'metro-selected-line-casing',
  'metro-selected-line-core',
  'metro-station-selected-ring',
  'metro-station-interchange-halo',
  'metro-stations-circles',
  'metro-station-interchange-labels',
  'metro-station-labels',
] as const

export const METRO_INTERACTIVE_STATION_LAYERS = [
  'metro-stations-circles',
  'metro-station-interchange-halo',
  'metro-station-interchange-labels',
  'metro-station-labels',
] as const

export const METRO_INTERACTIVE_LINE_LAYERS = [
  'metro-lines-operational',
  'metro-lines-under-construction',
  'metro-lines-approved-planned',
  'metro-lines-proposed',
  'metro-lines-suspended',
  'metro-selected-line-core',
] as const

export type MetroMapHost = {
  getSource: (id: string) => unknown | undefined
  addSource: (id: string, source: { type: 'geojson'; data: FeatureCollection }) => void
  removeSource: (id: string) => void
  getLayer: (id: string) => unknown | undefined
  addLayer: (layer: never, beforeId?: string) => void
  removeLayer: (id: string) => void
  setPaintProperty?: (
    layerId: string,
    name: 'line-color' | 'circle-color' | 'circle-stroke-color' | 'text-color' | 'text-halo-color',
    value: string,
  ) => void
}

const EMPTY_COLLECTION: FeatureCollection = { type: 'FeatureCollection', features: [] }

function getLineCoordinatePaths(line: MetroLine, shapes: MetroShapesMap): [number, number][][] {
  const primaryShapeId = line.directions[0]?.shapeId ?? line.shapeIds[0]
  if (primaryShapeId && shapes[primaryShapeId]) {
    const decoded = decodePolyline(shapes[primaryShapeId]!)
    if (decoded.length >= 2) return [decoded]
  }
  if (Array.isArray(line.coordinates)) {
    return line.coordinates.filter((path) => Array.isArray(path) && path.length >= 2)
  }
  return []
}

export function buildMetroLinesGeoJson(
  lines: readonly MetroLine[],
  shapes: MetroShapesMap,
  activeFilters: readonly MetroNetworkFilterCategory[],
  selectedLineId = '',
): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = []

  for (const line of lines) {
    if (!isLineVisible(line)) continue

    if (matchesMetroNetworkFilter(line.status, activeFilters)) {
      const renderStyle = getLineRenderStyle(line.status)
      if (renderStyle !== 'hidden') {
        const paths = getLineCoordinatePaths(line, shapes)
        for (let idx = 0; idx < paths.length; idx++) {
          features.push({
            type: 'Feature',
            id: `${line.id}-${idx}`,
            geometry: { type: 'LineString', coordinates: paths[idx]! },
            properties: {
              lineId: line.id,
              name: line.name,
              shortName: line.shortName,
              color: line.color,
              status: line.status,
              renderStyle,
              isSelected: line.id === selectedLineId,
              dimmed: Boolean(selectedLineId && line.id !== selectedLineId),
              isJourneyEnabled: line.isJourneyEnabled,
            },
          })
        }
      }
    }

    for (const seg of line.plannedSegments ?? []) {
      if (!seg.isVisible || !matchesMetroNetworkFilter(seg.status, activeFilters)) continue
      const segStyle = getLineRenderStyle(seg.status)
      if (segStyle === 'hidden' || !Array.isArray(seg.coordinates)) continue
      for (let idx = 0; idx < seg.coordinates.length; idx++) {
        const path = seg.coordinates[idx]
        if (!path || path.length < 2) continue
        features.push({
          type: 'Feature',
          id: `${seg.id}-${idx}`,
          geometry: { type: 'LineString', coordinates: path },
          properties: {
            lineId: line.id,
            segmentId: seg.id,
            name: seg.name,
            shortName: line.shortName,
            color: line.color,
            status: seg.status,
            renderStyle: segStyle,
            isSelected: line.id === selectedLineId,
            dimmed: Boolean(selectedLineId && line.id !== selectedLineId),
            isJourneyEnabled: false,
          },
        })
      }
    }
  }

  return { type: 'FeatureCollection', features }
}

export function buildMetroSelectedLineGeoJson(
  lines: readonly MetroLine[],
  shapes: MetroShapesMap,
  selectedLineId: string,
): FeatureCollection<LineString> {
  if (!selectedLineId) return { type: 'FeatureCollection', features: [] }
  const line = lines.find((candidate) => candidate.id === selectedLineId)
  if (!line || !isLineVisible(line)) return { type: 'FeatureCollection', features: [] }

  const paths = getLineCoordinatePaths(line, shapes)
  return {
    type: 'FeatureCollection',
    features: paths.map((coords, idx) => ({
      type: 'Feature',
      id: `selected-${line.id}-${idx}`,
      geometry: { type: 'LineString', coordinates: coords },
      properties: {
        lineId: line.id,
        color: line.color,
        renderStyle: getLineRenderStyle(line.status),
      },
    })),
  }
}

export function buildMetroStationsGeoJson(
  stations: readonly MetroStation[],
  linesById: Map<string, MetroLine>,
  activeFilters: readonly MetroNetworkFilterCategory[],
  selectedStationId = '',
  selectedLineId = '',
  segments?: readonly MetroLineSegment[],
): FeatureCollection<Point> {
  const features: Feature<Point>[] = []

  for (const station of stations) {
    if (!station.isVisible) continue
    const matchesFilter = station.lineIds.some((lineId) => {
      const line = linesById.get(lineId)
      return line && isLineVisible(line) && matchesMetroNetworkFilter(line.status, activeFilters)
    })
    if (!matchesFilter && station.id !== selectedStationId) continue

    const primaryLine =
      (selectedLineId && station.lineIds.includes(selectedLineId)
        ? linesById.get(selectedLineId)
        : undefined) ?? station.lineIds.map((id) => linesById.get(id)).find(Boolean)
    const lineShortNames = station.lineIds
      .map((id) => linesById.get(id)?.shortName ?? id)
      .join(' · ')
    const journeyEnabled = isStationJourneyEnabled(station, linesById, segments)

    features.push({
      type: 'Feature',
      id: station.id,
      geometry: { type: 'Point', coordinates: [station.lon, station.lat] },
      properties: {
        stationId: station.id,
        name: station.name,
        labelText: station.isInterchange ? `${station.name} ⇄` : station.name,
        isInterchange: station.isInterchange,
        isSelected: station.id === selectedStationId,
        isOnSelectedLine: Boolean(selectedLineId && station.lineIds.includes(selectedLineId)),
        isJourneyEnabled: journeyEnabled,
        status: station.status,
        primaryColor: primaryLine?.color ?? '#168567',
        lineShortNames,
      },
    })
  }

  return { type: 'FeatureCollection', features }
}

export function getMetroLinesBounds(
  lines: readonly MetroLine[],
  shapes: MetroShapesMap,
  targetLineId?: string,
): [number, number, number, number] | null {
  const subset = targetLineId ? lines.filter((line) => line.id === targetLineId) : lines
  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity
  let found = false

  for (const line of subset) {
    if (!isLineVisible(line)) continue
    for (const path of getLineCoordinatePaths(line, shapes)) {
      for (const [lon, lat] of path) {
        found = true
        if (lon < minLon) minLon = lon
        if (lat < minLat) minLat = lat
        if (lon > maxLon) maxLon = lon
        if (lat > maxLat) maxLat = lat
      }
    }
  }

  return found ? [minLon, minLat, maxLon, maxLat] : null
}

export function ensureMetroLayers(map: MetroMapHost, isDark: boolean): void {
  for (const sourceId of METRO_SOURCE_IDS) {
    if (!map.getSource(sourceId)) {
      map.addSource(sourceId, { type: 'geojson', data: EMPTY_COLLECTION })
    }
  }

  const casingColor = isDark ? '#0e1714' : '#fffdf9'
  const stationFill = isDark ? '#101d18' : '#ffffff'
  const labelColor = isDark ? '#e6f3ec' : '#1b3027'
  const labelHalo = isDark ? '#0e1714' : '#fffdf9'
  const selectedRingColor = isDark ? '#7ce2bc' : '#104938'

  const layerDefs: Record<string, unknown>[] = [
    {
      id: 'metro-lines-casing',
      type: 'line',
      source: 'metro-lines',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': casingColor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5.5, 14, 8, 17, 10],
        'line-opacity': ['case', ['get', 'dimmed'], 0.35, 0.85],
      },
    },
    {
      id: 'metro-lines-proposed',
      type: 'line',
      source: 'metro-lines',
      filter: ['==', ['get', 'renderStyle'], 'proposed'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.2, 14, 3.2, 17, 4.2],
        'line-dasharray': [0.5, 2.2],
        'line-opacity': ['case', ['get', 'dimmed'], 0.25, 0.68],
      },
    },
    {
      id: 'metro-lines-approved-planned',
      type: 'line',
      source: 'metro-lines',
      filter: ['==', ['get', 'renderStyle'], 'approved_planned'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.6, 14, 3.8, 17, 4.8],
        'line-dasharray': [1.8, 2.6],
        'line-opacity': ['case', ['get', 'dimmed'], 0.28, 0.72],
      },
    },
    {
      id: 'metro-lines-under-construction',
      type: 'line',
      source: 'metro-lines',
      filter: ['==', ['get', 'renderStyle'], 'under_construction'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.2, 14, 4.6, 17, 6],
        'line-dasharray': [3.2, 2.2],
        'line-opacity': ['case', ['get', 'dimmed'], 0.35, 0.9],
      },
    },
    {
      id: 'metro-lines-suspended',
      type: 'line',
      source: 'metro-lines',
      filter: ['==', ['get', 'renderStyle'], 'suspended'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.2, 14, 4.6, 17, 6],
        'line-dasharray': [2, 1.4],
        'line-opacity': ['case', ['get', 'dimmed'], 0.35, 0.85],
      },
    },
    {
      id: 'metro-lines-operational',
      type: 'line',
      source: 'metro-lines',
      filter: ['==', ['get', 'renderStyle'], 'operational'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.4, 14, 5, 17, 6.5],
        'line-opacity': ['case', ['get', 'dimmed'], 0.32, 0.96],
      },
    },
    {
      id: 'metro-selected-line-casing',
      type: 'line',
      source: 'metro-selected-line',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': selectedRingColor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 8.5, 14, 11.5, 17, 14],
        'line-opacity': 0.9,
      },
    },
    {
      id: 'metro-selected-line-core',
      type: 'line',
      source: 'metro-selected-line',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4.5, 14, 6.5, 17, 8],
        'line-opacity': 1,
      },
    },
    {
      id: 'metro-station-selected-ring',
      type: 'circle',
      source: 'metro-stations',
      filter: ['==', ['get', 'isSelected'], true],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 10, 14, 13, 17, 16],
        'circle-color': 'rgba(22, 133, 103, 0.16)',
        'circle-stroke-color': selectedRingColor,
        'circle-stroke-width': 2.5,
      },
    },
    {
      id: 'metro-station-interchange-halo',
      type: 'circle',
      source: 'metro-stations',
      filter: ['==', ['get', 'isInterchange'], true],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 6.5, 14, 8.5, 17, 11],
        'circle-color': stationFill,
        'circle-stroke-color': labelColor,
        'circle-stroke-width': 2,
      },
    },
    {
      id: 'metro-stations-circles',
      type: 'circle',
      source: 'metro-stations',
      paint: {
        'circle-radius': [
          'case',
          ['get', 'isInterchange'],
          ['interpolate', ['linear'], ['zoom'], 10, 4, 14, 5.5, 17, 7],
          ['interpolate', ['linear'], ['zoom'], 10, 2.8, 13, 4.2, 17, 6],
        ],
        'circle-color': stationFill,
        'circle-stroke-color': ['get', 'primaryColor'],
        'circle-stroke-width': ['case', ['get', 'isInterchange'], 2.4, 2],
        'circle-opacity': ['case', ['get', 'isJourneyEnabled'], 1, 0.78],
      },
    },
    {
      id: 'metro-station-interchange-labels',
      type: 'symbol',
      source: 'metro-stations',
      minzoom: 10.2,
      filter: ['==', ['get', 'isInterchange'], true],
      layout: {
        'text-field': ['get', 'labelText'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 10.2, 10.5, 14, 12.5],
        'text-offset': [0, 1.35],
        'text-anchor': 'top',
        'text-allow-overlap': false,
        'text-max-width': 12,
      },
      paint: {
        'text-color': labelColor,
        'text-halo-color': labelHalo,
        'text-halo-width': 1.8,
      },
    },
    {
      id: 'metro-station-labels',
      type: 'symbol',
      source: 'metro-stations',
      minzoom: 12.2,
      filter: ['!=', ['get', 'isInterchange'], true],
      layout: {
        'text-field': ['get', 'name'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 12.2, 9.5, 15.5, 11.5],
        'text-offset': [0, 1.1],
        'text-anchor': 'top',
        'text-optional': true,
        'text-allow-overlap': false,
        'text-max-width': 10,
      },
      paint: {
        'text-color': labelColor,
        'text-halo-color': labelHalo,
        'text-halo-width': 1.5,
      },
    },
  ]

  for (const layer of layerDefs) {
    const id = String(layer.id)
    if (!map.getLayer(id)) {
      map.addLayer(layer as never)
    }
  }

  if (map.setPaintProperty) {
    map.setPaintProperty('metro-lines-casing', 'line-color', casingColor)
    map.setPaintProperty('metro-selected-line-casing', 'line-color', selectedRingColor)
    map.setPaintProperty('metro-station-selected-ring', 'circle-stroke-color', selectedRingColor)
    map.setPaintProperty('metro-station-interchange-halo', 'circle-color', stationFill)
    map.setPaintProperty('metro-station-interchange-halo', 'circle-stroke-color', labelColor)
    map.setPaintProperty('metro-stations-circles', 'circle-color', stationFill)
    map.setPaintProperty('metro-station-interchange-labels', 'text-color', labelColor)
    map.setPaintProperty('metro-station-interchange-labels', 'text-halo-color', labelHalo)
    map.setPaintProperty('metro-station-labels', 'text-color', labelColor)
    map.setPaintProperty('metro-station-labels', 'text-halo-color', labelHalo)
  }
}

export function updateMetroLayerData(
  map: MetroMapHost,
  payload: {
    lines: FeatureCollection<LineString>
    selectedLine: FeatureCollection<LineString>
    stations: FeatureCollection<Point>
  },
): void {
  const setGeoJson = (sourceId: string, data: FeatureCollection) => {
    const source = map.getSource(sourceId) as
      { setData?: (d: FeatureCollection) => void } | undefined
    if (source && typeof source.setData === 'function') {
      source.setData(data)
    }
  }
  setGeoJson('metro-lines', payload.lines)
  setGeoJson('metro-selected-line', payload.selectedLine)
  setGeoJson('metro-stations', payload.stations)
}

export function removeMetroLayersAndSources(map: MetroMapHost): void {
  for (let idx = METRO_LAYER_IDS.length - 1; idx >= 0; idx--) {
    const id = METRO_LAYER_IDS[idx]!
    if (map.getLayer(id)) {
      map.removeLayer(id)
    }
  }
  for (const sourceId of METRO_SOURCE_IDS) {
    if (map.getSource(sourceId)) {
      map.removeSource(sourceId)
    }
  }
}
