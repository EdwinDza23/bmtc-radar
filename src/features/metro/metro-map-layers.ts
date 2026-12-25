import type { Feature, FeatureCollection, LineString, Point } from 'geojson'
import { decodePolyline } from '../../core/polyline.ts'
import {
  buildLineDoubleTrackPair,
  cleanMetroGeoCenterline,
  METRO_TRACK_HALF_SPACING_METERS,
  offsetGeoPolyline,
} from './metro-track-geometry.ts'
import {
  DEFAULT_METRO_FILTERS,
  getLineRenderStyle,
  getLineStatusLabel,
  isLineVisible,
  isStationJourneyEnabled,
  matchesMetroNetworkFilter,
} from './metro-network.ts'
import type {
  MetroLine,
  MetroLineSegment,
  MetroNetworkFilterCategory,
  MetroPlannedSegment,
  MetroShapesMap,
  MetroStation,
} from './metro.types.ts'
import type { MetroLiveTrainRecord } from './metro-live.ts'
import type { MetroJourneyOption } from './metro-routing.ts'
import type { MetroTrackingState } from './metro-tracking.ts'

export const METRO_SOURCE_IDS = [
  'metro-lines',
  'metro-selected-line',
  'metro-journey-route',
  'metro-stations',
  'metro-future-stations',
  'metro-journey-stops',
  'metro-fleet-trains',
  'metro-train-marker',
] as const

export const METRO_LAYER_IDS = [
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
  'metro-station-interchange-halo',
  'metro-stations-circles',
  'metro-station-interchange-labels',
  'metro-station-labels',
  'metro-journey-stops-halo',
  'metro-journey-stops-circles',
  'metro-journey-stops-labels',
  'metro-fleet-selected-halo',
  'metro-fleet-trains-halo',
  'metro-fleet-trains-core',
  'metro-fleet-trains-arrow',
  'metro-fleet-trains-label',
  'metro-train-halo',
  'metro-train-core',
  'metro-train-label',
] as const

export const METRO_INTERACTIVE_TRAIN_LAYERS = [
  'metro-fleet-trains-halo',
  'metro-fleet-trains-core',
  'metro-fleet-trains-arrow',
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
  'metro-lines-approved',
  'metro-lines-planned',
  'metro-lines-proposed',
  'metro-lines-suspended',
  'metro-selected-line-core',
  'metro-selected-line-future',
  // A future station opens its corridor; it is not a station anyone can travel from
  'metro-future-stations-circles',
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

type DirectionalTrackPath = {
  coords: [number, number][]
  direction?: '0' | '1'
  trackRole?: 'go' | 'return'
  trackId: string
}

function getLineDirectionalTrackPaths(
  line: MetroLine,
  shapes: MetroShapesMap,
): DirectionalTrackPath[] {
  const pair = buildLineDoubleTrackPair(line, shapes, { filletCurves: true })
  if (pair) {
    return [
      {
        coords: pair.goTrack.coords,
        direction: '0',
        trackRole: 'go',
        trackId: pair.goTrack.id,
      },
      {
        coords: pair.returnTrack.coords,
        direction: '1',
        trackRole: 'return',
        trackId: pair.returnTrack.id,
      },
    ]
  }
  if (Array.isArray(line.coordinates)) {
    return line.coordinates
      .filter((path) => Array.isArray(path) && path.length >= 2)
      .map((path, idx) => ({
        coords: cleanMetroGeoCenterline(path, { filletCurves: false }),
        trackId: `${line.id}-${idx}`,
      }))
  }
  return []
}

function getLineCoordinatePaths(line: MetroLine, shapes: MetroShapesMap): [number, number][][] {
  return getLineDirectionalTrackPaths(line, shapes).map((p) => p.coords)
}

export function buildMetroLinesGeoJson(
  lines: readonly MetroLine[],
  shapes: MetroShapesMap,
  activeFilters: readonly MetroNetworkFilterCategory[],
  selectedLineId = '',
  hasSelectedJourney = false,
): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = []

  for (const line of lines) {
    if (!isLineVisible(line)) continue

    if (matchesMetroNetworkFilter(line.status, activeFilters)) {
      const renderStyle = getLineRenderStyle(line.status)
      if (renderStyle !== 'hidden') {
        const paths = getLineDirectionalTrackPaths(line, shapes)
        for (let idx = 0; idx < paths.length; idx++) {
          const track = paths[idx]!
          features.push({
            type: 'Feature',
            id: track.trackId,
            geometry: { type: 'LineString', coordinates: track.coords },
            properties: {
              lineId: line.id,
              trackId: track.trackId,
              ...(track.direction ? { direction: track.direction } : {}),
              ...(track.trackRole ? { trackRole: track.trackRole } : {}),
              name: line.name,
              shortName: line.shortName,
              color: line.color,
              status: line.status,
              renderStyle,
              isSelected: line.id === selectedLineId,
              dimmed: hasSelectedJourney || Boolean(selectedLineId && line.id !== selectedLineId),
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
            dimmed: hasSelectedJourney || Boolean(selectedLineId && line.id !== selectedLineId),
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
  activeFilters: readonly MetroNetworkFilterCategory[] = DEFAULT_METRO_FILTERS,
): FeatureCollection<LineString> {
  if (!selectedLineId) return { type: 'FeatureCollection', features: [] }
  const line = lines.find((candidate) => candidate.id === selectedLineId)
  if (!line || !isLineVisible(line)) return { type: 'FeatureCollection', features: [] }

  const paths = getLineDirectionalTrackPaths(line, shapes)
  const segments = getVisiblePlannedSegments(line, activeFilters)
  return {
    type: 'FeatureCollection',
    features: [
      ...paths.map((track) => ({ ...track, status: line.status })),
      ...segments.flatMap((segment) =>
        (segment.coordinates ?? []).map((coords, i) => ({
          coords,
          trackId: `${segment.id}-${i}`,
          status: segment.status,
          direction: undefined,
          trackRole: undefined,
        })),
      ),
    ].map((track) => ({
      type: 'Feature',
      id: `selected-${track.trackId}`,
      geometry: { type: 'LineString', coordinates: track.coords },
      properties: {
        lineId: line.id,
        trackId: track.trackId,
        ...(track.direction ? { direction: track.direction } : {}),
        ...(track.trackRole ? { trackRole: track.trackRole } : {}),
        color: line.color,
        renderStyle: getLineRenderStyle(track.status),
      },
    })),
  }
}

function getVisiblePlannedSegments(
  line: MetroLine,
  activeFilters: readonly MetroNetworkFilterCategory[],
): MetroPlannedSegment[] {
  return (line.plannedSegments ?? []).filter(
    (segment) => segment.isVisible && matchesMetroNetworkFilter(segment.status, activeFilters),
  )
}

/** Stations of lines that are not open: their own source, so they never act as real stations. */
export function buildMetroFutureStationsGeoJson(
  lines: readonly MetroLine[],
  activeFilters: readonly MetroNetworkFilterCategory[],
  selectedLineId = '',
  hasSelectedJourney = false,
): FeatureCollection<Point> {
  const features = lines.filter(isLineVisible).flatMap((line) => {
    const isSelected = line.id === selectedLineId
    const showLine = isSelected || matchesMetroNetworkFilter(line.status, activeFilters)
    const groups = [
      ...(showLine ? [{ status: line.status, stations: line.plannedStations ?? [] }] : []),
      ...getVisiblePlannedSegments(line, activeFilters),
    ]
    return groups.flatMap(({ status, stations }) =>
      stations.map(
        (station): Feature<Point> => ({
          type: 'Feature',
          id: station.id,
          geometry: { type: 'Point', coordinates: [station.lon, station.lat] },
          properties: {
            lineId: line.id,
            name: station.name,
            labelText: `${station.name}\n(${getLineStatusLabel(status).toLowerCase()})`,
            color: line.color,
            dimmed: hasSelectedJourney || (Boolean(selectedLineId) && !isSelected),
          },
        }),
      ),
    )
  })
  return { type: 'FeatureCollection', features }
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
  activeFilters: readonly MetroNetworkFilterCategory[] = DEFAULT_METRO_FILTERS,
): [number, number, number, number] | null {
  const subset = targetLineId ? lines.filter((line) => line.id === targetLineId) : lines
  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity
  let found = false

  for (const line of subset) {
    if (!isLineVisible(line)) continue
    const isShown = targetLineId || matchesMetroNetworkFilter(line.status, activeFilters)
    const paths = [
      ...(isShown ? getLineCoordinatePaths(line, shapes) : []),
      ...getVisiblePlannedSegments(line, activeFilters).flatMap((s) => s.coordinates ?? []),
    ]
    for (const path of paths) {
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

function nearestCoordIndex(coords: readonly [number, number][], target: [number, number]): number {
  let bestIdx = 0
  let bestDist = Infinity
  for (let i = 0; i < coords.length; i++) {
    const dx = coords[i]![0] - target[0]
    const dy = coords[i]![1] - target[1]
    const d = dx * dx + dy * dy
    if (d < bestDist) {
      bestDist = d
      bestIdx = i
    }
  }
  return bestIdx
}

function sliceLegCoordinates(
  legStationIds: readonly string[],
  shapeId: string,
  shapes: MetroShapesMap,
  stationsById: Map<string, MetroStation>,
  line?: MetroLine,
  direction?: string,
): [number, number][] {
  const board = stationsById.get(legStationIds[0] ?? '')
  const alight = stationsById.get(legStationIds.at(-1) ?? '')
  if (line && board && alight) {
    const pair = buildLineDoubleTrackPair(line, shapes, { filletCurves: true })
    if (pair) {
      const fullCenter = pair.centerlineCoords
      const startIdx = nearestCoordIndex(fullCenter, [board.lon, board.lat])
      const endIdx = nearestCoordIndex(fullCenter, [alight.lon, alight.lat])
      const lo = Math.min(startIdx, endIdx)
      const hi = Math.max(startIdx, endIdx)
      if (hi > lo) {
        if (pair.usesSharedCenterline) {
          if (startIdx <= endIdx) {
            return pair.goTrack.coords.slice(lo, hi + 1)
          }
          return [...pair.returnTrack.coords].reverse().slice(lo, hi + 1).reverse()
        }
        const target = direction === '1' ? pair.returnTrack.coords : pair.goTrack.coords
        const ds = nearestCoordIndex(target, [board.lon, board.lat])
        const de = nearestCoordIndex(target, [alight.lon, alight.lat])
        if (ds < de) return target.slice(ds, de + 1)
        if (ds > de) return target.slice(de, ds + 1).reverse()
      }
    }
  }
  const encoded = shapeId ? shapes[shapeId] : undefined
  if (encoded && board && alight) {
    const decoded = decodePolyline(encoded)
    if (decoded.length >= 2) {
      const startIdx = nearestCoordIndex(decoded, [board.lon, board.lat])
      const endIdx = nearestCoordIndex(decoded, [alight.lon, alight.lat])
      let sliced: [number, number][] = []
      if (startIdx < endIdx) {
        sliced = decoded.slice(startIdx, endIdx + 1)
      } else if (startIdx > endIdx) {
        sliced = decoded.slice(endIdx, startIdx + 1).reverse()
      }
      if (sliced.length >= 2) {
        const cleaned = cleanMetroGeoCenterline(sliced, { filletCurves: true })
        return offsetGeoPolyline(cleaned, -METRO_TRACK_HALF_SPACING_METERS)
      }
    }
  }
  return legStationIds
    .map((id) => stationsById.get(id))
    .filter((s): s is MetroStation => Boolean(s))
    .map((s) => [s.lon, s.lat] as [number, number])
}

export function buildMetroJourneyGeoJson(
  journey: MetroJourneyOption | undefined,
  linesById: Map<string, MetroLine>,
  stationsById: Map<string, MetroStation>,
  shapes: MetroShapesMap,
  tracking?: MetroTrackingState,
): {
  route: FeatureCollection<LineString>
  stops: FeatureCollection<Point>
} {
  if (!journey) {
    return {
      route: { type: 'FeatureCollection', features: [] },
      stops: { type: 'FeatureCollection', features: [] },
    }
  }

  const routeFeatures: Feature<LineString>[] = []
  for (let i = 0; i < journey.legs.length; i++) {
    const leg = journey.legs[i]!
    const line = linesById.get(leg.lineId)
    const coords = sliceLegCoordinates(
      leg.stationIds,
      leg.shapeId,
      shapes,
      stationsById,
      line,
      leg.direction,
    )
    if (coords.length < 2) continue
    routeFeatures.push({
      type: 'Feature',
      id: `journey-leg-${i}-${leg.lineId}`,
      geometry: { type: 'LineString', coordinates: coords },
      properties: {
        legIndex: i,
        lineId: leg.lineId,
        direction: leg.direction,
        trackRole: leg.direction === '1' ? 'return' : 'go',
        lineName: line?.name ?? leg.lineId,
        color: line?.color ?? '#168567',
      },
    })
  }

  const interchangeIds = new Set(journey.interchanges.map((ix) => ix.stationId))
  const completedIds = new Set(tracking?.completedStationIds ?? [])
  const stopFeatures: Feature<Point>[] = []
  for (let i = 0; i < journey.orderedStationIds.length; i++) {
    const sid = journey.orderedStationIds[i]!
    const station = stationsById.get(sid)
    if (!station) continue
    const isOrigin = sid === journey.originStationId
    const isDest = sid === journey.destinationStationId
    const isInterchange = interchangeIds.has(sid)
    const role = isOrigin
      ? 'origin'
      : isDest
        ? 'destination'
        : isInterchange
          ? 'interchange'
          : 'intermediate'
    const legForStation = journey.legs.find((l) => l.stationIds.includes(sid)) ?? journey.legs[0]
    const lineColor = (legForStation && linesById.get(legForStation.lineId)?.color) ?? '#168567'
    const labelText = isOrigin
      ? `Start · ${station.name}`
      : isDest
        ? `End · ${station.name}`
        : isInterchange
          ? `${station.name} ⇄`
          : station.name
    const progressState =
      tracking?.currentStationId === sid
        ? 'current'
        : tracking?.nextStationId === sid
          ? 'next'
          : completedIds.has(sid)
            ? 'completed'
            : 'upcoming'

    stopFeatures.push({
      type: 'Feature',
      id: `journey-stop-${sid}`,
      geometry: { type: 'Point', coordinates: [station.lon, station.lat] },
      properties: {
        stationId: sid,
        name: station.name,
        role,
        isMajor: role !== 'intermediate' || progressState === 'current' || progressState === 'next',
        progressState,
        color: lineColor,
        labelText,
      },
    })
  }

  return {
    route: { type: 'FeatureCollection', features: routeFeatures },
    stops: { type: 'FeatureCollection', features: stopFeatures },
  }
}

export function buildMetroFleetGeoJson(
  trains: readonly MetroLiveTrainRecord[],
  linesById: Map<string, MetroLine>,
  selectedTrainId = '',
  hideMarkers = false,
  stationsById?: Map<string, MetroStation>,
): FeatureCollection<Point> {
  if (hideMarkers || !trains.length) {
    return { type: 'FeatureCollection', features: [] }
  }

  return {
    type: 'FeatureCollection',
    features: trains.map((train) => {
      const line = linesById.get(train.lineId)
      const shortName = line?.shortName ?? 'M'
      const isSelected = Boolean(selectedTrainId && train.id === selectedTrainId)
      const nextStationName = train.nextStationId
        ? (stationsById?.get(train.nextStationId)?.name ?? train.nextStationId)
        : ''
      // Always enforce Scheduled / Estimated label for non-live simulated trains.
      const sourceLabel = train.isLiveSource ? 'Live' : 'Scheduled / Estimated'
      const label = isSelected
        ? train.isReversing
          ? `${shortName} ⇄ Turnaround${train.headsign ? ` → ${train.headsign}` : ''}`
          : `${shortName} → ${train.headsign || nextStationName || 'In service'}`
        : shortName

      return {
        type: 'Feature',
        id: `fleet-${train.id}`,
        geometry: {
          type: 'Point',
          coordinates: [train.lon, train.lat],
        },
        properties: {
          trainId: train.id,
          tripId: train.tripId,
          lineId: train.lineId,
          lineName: line?.name ?? train.lineId,
          shortName,
          color: line?.color ?? '#168567',
          textColor: line?.textColor ?? '#ffffff',
          direction: train.direction,
          trackRole: train.trackRole ?? (train.direction === '1' ? 'return' : 'go'),
          isReversing: Boolean(train.isReversing),
          reversalPhase: train.reversalPhase ?? '',
          reversalTerminalId: train.reversalTerminalId ?? '',
          cycleIndex: train.cycleIndex ?? 0,
          headsign: train.headsign,
          bearing: Number.isFinite(train.bearing) ? train.bearing : 0,
          speedKmh: train.speedKmh,
          status: train.status,
          nextStationId: train.nextStationId ?? '',
          nextStationName,
          progressPercentage: train.progressPercentage,
          isSelected,
          isLiveSource: false,
          quality: train.isLiveSource ? 'live' : 'estimated',
          sourceLabel,
          label,
        },
      }
    }),
  }
}

export function buildMetroTrainGeoJson(
  tracking: MetroTrackingState | undefined,
  linesById: Map<string, MetroLine>,
  hideMarker = false,
): FeatureCollection<Point> {
  if (hideMarker || !tracking || tracking.trackingSource === 'UNAVAILABLE' || !tracking.position) {
    return { type: 'FeatureCollection', features: [] }
  }
  const line = tracking.activeLineId ? linesById.get(tracking.activeLineId) : undefined
  const badge = line?.shortName ?? 'M'
  const label = tracking.isTransferring
    ? `${badge} · Transfer`
    : tracking.status === 'COMPLETED'
      ? `${badge} · Arrived`
      : tracking.estimatedSpeedKmh && tracking.estimatedSpeedKmh > 0
        ? `${badge} · ${Math.round(tracking.estimatedSpeedKmh)} km/h est.`
        : badge

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: 'metro-active-train',
        geometry: {
          type: 'Point',
          coordinates: [tracking.position.lon, tracking.position.lat],
        },
        properties: {
          journeyId: tracking.journeyId,
          lineId: tracking.activeLineId ?? '',
          color: line?.color ?? '#168567',
          textColor: line?.textColor ?? '#ffffff',
          shortName: badge,
          label,
          bearing: tracking.position.bearing ?? 0,
          status: tracking.status,
          trackingSource: tracking.trackingSource,
        },
      },
    ],
  }
}

export function getMetroJourneyBounds(
  journey: MetroJourneyOption | undefined,
  stationsById: Map<string, MetroStation>,
  shapes: MetroShapesMap,
): [number, number, number, number] | null {
  if (!journey) return null
  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity
  let found = false

  for (const leg of journey.legs) {
    const coords = sliceLegCoordinates(leg.stationIds, leg.shapeId, shapes, stationsById)
    for (const [lon, lat] of coords) {
      found = true
      if (lon < minLon) minLon = lon
      if (lat < minLat) minLat = lat
      if (lon > maxLon) maxLon = lon
      if (lat > maxLat) maxLat = lat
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
  const isInService = ['in', ['get', 'renderStyle'], ['literal', ['operational', 'suspended']]]
  // A solid outline would make a selected line that is not open look like a running one
  const selectedCasingColor = ['case', isInService, selectedRingColor, casingColor]

  const layerDefs: Record<string, unknown>[] = [
    {
      id: 'metro-lines-casing',
      type: 'line',
      source: 'metro-lines',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': casingColor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4.6, 14, 5.2, 16, 4.8, 18, 4.6, 20, 6.2],
        'line-opacity': ['case', ['get', 'dimmed'], 0.35, 0.88],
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
      id: 'metro-lines-planned',
      type: 'line',
      source: 'metro-lines',
      filter: ['==', ['get', 'renderStyle'], 'planned'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.6, 14, 3.8, 17, 4.8],
        'line-dasharray': [1.6, 2.4],
        'line-opacity': ['case', ['get', 'dimmed'], 0.28, 0.76],
      },
    },
    {
      id: 'metro-lines-approved',
      type: 'line',
      source: 'metro-lines',
      filter: ['==', ['get', 'renderStyle'], 'approved'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.9, 14, 4.2, 17, 5.4],
        'line-dasharray': [4.6, 1.8],
        'line-opacity': ['case', ['get', 'dimmed'], 0.32, 0.86],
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
        // Thin cleanly at high zoom so real-world 4.2m GO/RETURN parallel tracks remain visually distinct
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.8, 14, 3.0, 16, 2.5, 18, 2.6, 20, 4.0],
        'line-opacity': ['case', ['get', 'dimmed'], 0.32, 0.96],
      },
    },
    {
      id: 'metro-selected-line-casing',
      type: 'line',
      source: 'metro-selected-line',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': selectedCasingColor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 8.5, 14, 11.5, 17, 14],
        'line-opacity': 0.9,
      },
    },
    {
      id: 'metro-selected-line-core',
      type: 'line',
      source: 'metro-selected-line',
      filter: isInService,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4.5, 14, 6.5, 17, 8],
        'line-opacity': 1,
      },
    },
    {
      id: 'metro-selected-line-future',
      type: 'line',
      source: 'metro-selected-line',
      filter: ['!', isInService],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4.5, 14, 6.5, 17, 8],
        'line-dasharray': [2.2, 1.2],
      },
    },
    {
      id: 'metro-journey-casing',
      type: 'line',
      source: 'metro-journey-route',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': casingColor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 9.5, 14, 13, 17, 16],
        'line-opacity': 0.96,
      },
    },
    {
      id: 'metro-journey-line',
      type: 'line',
      source: 'metro-journey-route',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5.2, 14, 7.5, 17, 9.5],
        'line-opacity': 1,
      },
    },
    {
      // Small hollow markers, unlike the filled ones of stations in service
      id: 'metro-future-stations-circles',
      type: 'circle',
      source: 'metro-future-stations',
      minzoom: 9.5,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 2.2, 13, 3.8, 17, 5.4],
        'circle-color': stationFill,
        'circle-opacity': ['case', ['get', 'dimmed'], 0.3, 0.55],
        'circle-stroke-color': ['get', 'color'],
        'circle-stroke-width': 1.3,
        'circle-stroke-opacity': ['case', ['get', 'dimmed'], 0.35, 0.9],
      },
    },
    {
      id: 'metro-future-station-labels',
      type: 'symbol',
      source: 'metro-future-stations',
      minzoom: 11.8,
      layout: {
        'text-field': ['get', 'labelText'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 11.8, 9.5, 15.5, 11],
        'text-offset': [0, 1],
        'text-anchor': 'top',
        'text-optional': true,
        'text-max-width': 11,
      },
      paint: {
        'text-color': labelColor,
        'text-opacity': ['case', ['get', 'dimmed'], 0.4, 0.78],
        'text-halo-color': labelHalo,
        'text-halo-width': 1.4,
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
          'interpolate',
          ['linear'],
          ['zoom'],
          10,
          ['case', ['get', 'isInterchange'], 4.2, 3.2],
          13,
          ['case', ['get', 'isInterchange'], 5.8, 4.5],
          17,
          ['case', ['get', 'isInterchange'], 7.5, 6.2],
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
    {
      id: 'metro-journey-stops-halo',
      type: 'circle',
      source: 'metro-journey-stops',
      filter: ['==', ['get', 'isMajor'], true],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 8.5, 14, 11.5, 17, 14],
        'circle-color': [
          'match',
          ['get', 'role'],
          'origin',
          'rgba(22, 133, 103, 0.24)',
          'destination',
          'rgba(18, 88, 66, 0.26)',
          'rgba(245, 158, 11, 0.25)',
        ],
        'circle-stroke-color': [
          'match',
          ['get', 'role'],
          'origin',
          '#168567',
          'destination',
          '#0f4c3a',
          '#d97706',
        ],
        'circle-stroke-width': 2.2,
      },
    },
    {
      id: 'metro-journey-stops-circles',
      type: 'circle',
      source: 'metro-journey-stops',
      paint: {
        'circle-radius': [
          'interpolate',
          ['linear'],
          ['zoom'],
          10,
          ['case', ['get', 'isMajor'], 5.5, 3.2],
          14,
          ['case', ['get', 'isMajor'], 7.2, 4.8],
          17,
          ['case', ['get', 'isMajor'], 9, 6.2],
        ],
        'circle-color': [
          'match',
          ['get', 'role'],
          'origin',
          '#168567',
          'destination',
          '#0f4c3a',
          'interchange',
          '#f59e0b',
          stationFill,
        ],
        'circle-stroke-color': ['case', ['get', 'isMajor'], stationFill, ['get', 'color']],
        'circle-stroke-width': ['case', ['get', 'isMajor'], 2.4, 2],
      },
    },
    {
      id: 'metro-journey-stops-labels',
      type: 'symbol',
      source: 'metro-journey-stops',
      filter: ['==', ['get', 'isMajor'], true],
      layout: {
        'text-field': ['get', 'labelText'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 10, 11, 14, 13],
        'text-offset': [0, 1.45],
        'text-anchor': 'top',
        'text-allow-overlap': true,
        'text-max-width': 14,
      },
      paint: {
        'text-color': labelColor,
        'text-halo-color': labelHalo,
        'text-halo-width': 2,
      },
    },
    {
      id: 'metro-fleet-selected-halo',
      type: 'circle',
      source: 'metro-fleet-trains',
      filter: ['==', ['get', 'isSelected'], true],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 15, 14, 19, 17, 23],
        'circle-color': ['get', 'color'],
        'circle-opacity': 0.24,
        'circle-stroke-color': selectedRingColor,
        'circle-stroke-width': 2.6,
      },
    },
    {
      id: 'metro-fleet-trains-halo',
      type: 'circle',
      source: 'metro-fleet-trains',
      paint: {
        'circle-radius': [
          'interpolate',
          ['linear'],
          ['zoom'],
          10,
          ['case', ['get', 'isSelected'], 12, 9],
          14,
          ['case', ['get', 'isSelected'], 14.5, 11],
          17,
          ['case', ['get', 'isSelected'], 17, 13],
        ],
        'circle-color': ['get', 'color'],
        'circle-opacity': ['case', ['get', 'isSelected'], 0.28, 0.16],
      },
    },
    {
      id: 'metro-fleet-trains-core',
      type: 'circle',
      source: 'metro-fleet-trains',
      paint: {
        'circle-radius': [
          'interpolate',
          ['linear'],
          ['zoom'],
          10,
          ['case', ['get', 'isSelected'], 9, 6.8],
          14,
          ['case', ['get', 'isSelected'], 11, 8.5],
          17,
          ['case', ['get', 'isSelected'], 13, 10],
        ],
        'circle-color': ['get', 'color'],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': ['case', ['get', 'isSelected'], 2.5, 1.8],
      },
    },
    {
      id: 'metro-fleet-trains-arrow',
      type: 'symbol',
      source: 'metro-fleet-trains',
      layout: {
        'text-field': '▲',
        'text-size': [
          'interpolate',
          ['linear'],
          ['zoom'],
          10,
          ['case', ['get', 'isSelected'], 10, 7.5],
          14,
          ['case', ['get', 'isSelected'], 12, 9],
          17,
          ['case', ['get', 'isSelected'], 14, 10.5],
        ],
        'text-rotate': ['get', 'bearing'],
        'text-rotation-alignment': 'map',
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: {
        'text-color': '#ffffff',
      },
    },
    {
      id: 'metro-fleet-trains-label',
      type: 'symbol',
      source: 'metro-fleet-trains',
      filter: ['==', ['get', 'isSelected'], true],
      layout: {
        'text-field': ['get', 'label'],
        'text-size': 11,
        'text-offset': [0, -1.7],
        'text-anchor': 'bottom',
        'text-allow-overlap': true,
        'text-max-width': 14,
      },
      paint: {
        'text-color': labelColor,
        'text-halo-color': labelHalo,
        'text-halo-width': 2,
      },
    },
    {
      id: 'metro-train-halo',
      type: 'circle',
      source: 'metro-train-marker',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 12, 14, 16, 17, 19],
        'circle-color': ['get', 'color'],
        'circle-opacity': 0.24,
        'circle-stroke-color': ['get', 'color'],
        'circle-stroke-width': 2,
      },
    },
    {
      id: 'metro-train-core',
      type: 'circle',
      source: 'metro-train-marker',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 6.5, 14, 8.5, 17, 10.5],
        'circle-color': ['get', 'color'],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2.5,
      },
    },
    {
      id: 'metro-train-label',
      type: 'symbol',
      source: 'metro-train-marker',
      layout: {
        'text-field': ['get', 'label'],
        'text-size': 11,
        'text-offset': [0, -1.6],
        'text-anchor': 'bottom',
        'text-allow-overlap': true,
      },
      paint: {
        'text-color': labelColor,
        'text-halo-color': labelHalo,
        'text-halo-width': 2,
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
    map.setPaintProperty('metro-selected-line-casing', 'line-color', selectedCasingColor as never)
    map.setPaintProperty('metro-journey-casing', 'line-color', casingColor)
    map.setPaintProperty('metro-station-selected-ring', 'circle-stroke-color', selectedRingColor)
    map.setPaintProperty('metro-station-interchange-halo', 'circle-color', stationFill)
    map.setPaintProperty('metro-station-interchange-halo', 'circle-stroke-color', labelColor)
    map.setPaintProperty('metro-stations-circles', 'circle-color', stationFill)
    map.setPaintProperty('metro-future-stations-circles', 'circle-color', stationFill)
    map.setPaintProperty('metro-future-station-labels', 'text-color', labelColor)
    map.setPaintProperty('metro-future-station-labels', 'text-halo-color', labelHalo)
    map.setPaintProperty('metro-station-interchange-labels', 'text-color', labelColor)
    map.setPaintProperty('metro-station-interchange-labels', 'text-halo-color', labelHalo)
    map.setPaintProperty('metro-station-labels', 'text-color', labelColor)
    map.setPaintProperty('metro-station-labels', 'text-halo-color', labelHalo)
    map.setPaintProperty('metro-journey-stops-labels', 'text-color', labelColor)
    map.setPaintProperty('metro-journey-stops-labels', 'text-halo-color', labelHalo)
    if (map.getLayer('metro-fleet-selected-halo')) {
      map.setPaintProperty('metro-fleet-selected-halo', 'circle-stroke-color', selectedRingColor)
    }
    if (map.getLayer('metro-fleet-trains-label')) {
      map.setPaintProperty('metro-fleet-trains-label', 'text-color', labelColor)
      map.setPaintProperty('metro-fleet-trains-label', 'text-halo-color', labelHalo)
    }
    map.setPaintProperty('metro-train-label', 'text-color', labelColor)
    map.setPaintProperty('metro-train-label', 'text-halo-color', labelHalo)
  }
}

export function updateMetroLayerData(
  map: MetroMapHost,
  payload: {
    lines?: FeatureCollection<LineString>
    selectedLine?: FeatureCollection<LineString>
    stations?: FeatureCollection<Point>
    futureStations?: FeatureCollection<Point>
    journeyRoute?: FeatureCollection<LineString>
    journeyStops?: FeatureCollection<Point>
    fleetTrains?: FeatureCollection<Point>
    train?: FeatureCollection<Point>
  },
): void {
  const setGeoJson = (sourceId: string, data: FeatureCollection) => {
    const source = map.getSource(sourceId) as
      { setData?: (d: FeatureCollection) => void } | undefined
    if (source && typeof source.setData === 'function') {
      source.setData(data)
    }
  }
  if (payload.lines) setGeoJson('metro-lines', payload.lines)
  if (payload.selectedLine) setGeoJson('metro-selected-line', payload.selectedLine)
  if (payload.stations) setGeoJson('metro-stations', payload.stations)
  if (payload.futureStations) setGeoJson('metro-future-stations', payload.futureStations)
  if (payload.journeyRoute) setGeoJson('metro-journey-route', payload.journeyRoute)
  if (payload.journeyStops) setGeoJson('metro-journey-stops', payload.journeyStops)
  if (payload.fleetTrains) setGeoJson('metro-fleet-trains', payload.fleetTrains)
  if (payload.train) setGeoJson('metro-train-marker', payload.train)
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
