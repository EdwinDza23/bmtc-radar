import type { Map as MapInstance, MapSourceDataEvent } from 'maplibre-gl'
import {
  CITY_TILE_UNITS,
  CITY_TILE_ZOOM,
  ROAD_BRIDGE,
  ROAD_CLASSES,
  ROAD_ONE_WAY,
  ROAD_SLIP,
  type CityTile,
  type TileFallback,
} from './city-tiles.ts'

type Feature = { geometry?: GeoJSON.Geometry | null; properties?: Record<string, unknown> | null }
type UnitPoint = [x: number, y: number]

const WORLD_UNITS = CITY_TILE_UNITS * 2 ** CITY_TILE_ZOOM
/** The base map groups the smallest streets together. */
const CLASS_NAMES: Record<string, (typeof ROAD_CLASSES)[number]> = {
  minor: 'residential',
  service: 'living_street',
  street: 'residential',
  minor_road: 'residential',
  medium_road: 'secondary',
  major_road: 'primary',
  highway: 'motorway',
}

/** Whole units from the world's corner, so that shared corners stay shared. */
function toUnits([lon, lat]: GeoJSON.Position): UnitPoint {
  const sin = Math.sin((lat! * Math.PI) / 180)
  return [
    Math.round((lon! / 360 + 0.5) * WORLD_UNITS),
    Math.round((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * WORLD_UNITS),
  ]
}

function numberOf(value: unknown): number | undefined {
  const number = typeof value === 'string' ? Number.parseFloat(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined
}

/**
 * City tiles made from the base map's own buildings and streets, for the outskirts that the city
 * data leaves out. Heights are the map's, which are rough, and there are no surveyed trees.
 */
export function tilesFromFeatures(
  buildings: readonly Feature[],
  roads: readonly Feature[],
): Map<string, CityTile> {
  type Drawing = {
    rings: { points: UnitPoint[]; height: number }[]
    roads: { points: UnitPoint[]; kind: number; flags: number }[]
  }
  const drawings = new Map<string, Drawing>()
  const drawingAt = ([x, y]: UnitPoint) => {
    const key = `${Math.floor(x / CITY_TILE_UNITS)}-${Math.floor(y / CITY_TILE_UNITS)}`
    let drawing = drawings.get(key)
    if (!drawing) drawings.set(key, (drawing = { rings: [], roads: [] }))
    return drawing
  }

  const seen = new Set<string>()
  for (const { geometry, properties } of buildings) {
    if (geometry?.type !== 'Polygon' && geometry?.type !== 'MultiPolygon') continue
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
    for (const [outline] of polygons) {
      if (!outline) continue
      const points = outline.slice(0, -1).map(toUnits)
      if (points.length < 3 || points.length > 255) continue
      let area = 0
      points.forEach(([x, y], i) => {
        const [nextX, nextY] = points[(i + 1) % points.length]!
        area += x * nextY - nextX * y
      })
      // Neighbouring map tiles repeat what crosses their edge; slivers are cut-off pieces
      if (Math.abs(area) < 12_000) continue
      if (area > 0) points.reverse()
      const middle = points
        .reduce(([a, b], [x, y]): UnitPoint => [a + x, b + y], [0, 0])
        .map((sum) => sum / points.length) as UnitPoint
      const key = `${Math.round(middle[0] / 60)},${Math.round(middle[1] / 60)}`
      if (seen.has(key)) continue
      seen.add(key)
      const mapped =
        numberOf(properties?.render_height) ??
        numberOf(properties?.height) ??
        (numberOf(properties?.building_levels) ?? 0) * 3.2
      // Most of the map's heights are a default; homes on the outskirts have one to three floors
      const varied = 3.4 + 3.2 * (Math.abs(Math.round(middle[0] * 7 + middle[1] * 13)) % 3)
      const height = mapped > 6 ? Math.min(127, mapped) : varied
      drawingAt(middle).rings.push({ points, height })
    }
  }

  const lines: { points: UnitPoint[]; kind: number; flags: number }[] = []
  const users = new Map<string, number>()
  for (const { geometry, properties } of roads) {
    if (geometry?.type !== 'LineString' && geometry?.type !== 'MultiLineString') continue
    const brunnel = properties?.brunnel
    if (brunnel === 'tunnel' || properties?.is_tunnel) continue
    const detail = String(properties?.kind_detail ?? properties?.class ?? properties?.kind ?? '')
    const name = detail.replace(/_link$/, '')
    const kind = ROAD_CLASSES.indexOf((CLASS_NAMES[name] ?? name) as (typeof ROAD_CLASSES)[number])
    if (kind < 0) continue
    const oneWay = properties?.oneway === 'yes' ? 1 : Number(properties?.oneway) || 0
    const flags =
      (oneWay ? ROAD_ONE_WAY : 0) |
      (brunnel === 'bridge' || properties?.is_bridge ? ROAD_BRIDGE : 0) |
      (properties?.ramp || properties?.is_link || name !== detail ? ROAD_SLIP : 0)
    const parts = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates
    for (const part of parts) {
      const points = part.map(toUnits)
      if (points.length < 2) continue
      if (oneWay < 0) points.reverse()
      const key = `${points[0]!},${points.at(-1)!},${points.length}`
      if (seen.has(key)) continue
      seen.add(key)
      lines.push({ points, kind, flags })
      for (const point of points) users.set(`${point}`, (users.get(`${point}`) ?? 0) + 1)
    }
  }
  for (const { points, kind, flags } of lines) {
    // Streets meet where they share a point
    let from = 0
    for (let i = 1; i < points.length; i++) {
      const isEnd = i === points.length - 1
      if (!isEnd && i - from < 250 && users.get(`${points[i]!}`)! < 2) continue
      const piece = points.slice(from, i + 1)
      from = i
      drawingAt(piece[piece.length >> 1]!).roads.push({ points: piece, kind, flags })
    }
  }

  const tiles = new Map<string, CityTile>()
  for (const [key, drawing] of drawings) {
    const [left, top] = key.split('-').map((n) => Number(n) * CITY_TILE_UNITS) as UnitPoint
    const local = (points: UnitPoint[]) =>
      points.flatMap(([x, y]) =>
        [x - left, y - top].map((n) => Math.max(-32768, Math.min(32767, n))),
      )
    const { rings } = drawing
    tiles.set(key, {
      vertices: Int16Array.from(rings.flatMap((ring) => local(ring.points))),
      trees: new Int16Array(),
      vertexCounts: Uint8Array.from(rings, (ring) => ring.points.length),
      heights: Uint8Array.from(rings, (ring) => Math.round(ring.height * 2)),
      kinds: new Uint8Array(rings.length),
      treeHeights: new Uint8Array(),
      roadPoints: Int16Array.from(drawing.roads.flatMap((road) => local(road.points))),
      roadPointCounts: Uint8Array.from(drawing.roads, (road) => road.points.length),
      roadClasses: Uint8Array.from(drawing.roads, (road) => road.kind),
      roadFlags: Uint8Array.from(drawing.roads, (road) => road.flags),
      roadWidths: new Uint8Array(drawing.roads.length),
    })
  }
  return tiles
}

/** Reads missing tiles from whatever the map has loaded; `dispose` stops listening to it. */
export function createMapFallback(map: MapInstance): { tile: TileFallback; dispose: () => void } {
  const layers = map.getStyle()?.layers ?? []
  const layer = (names: RegExp) =>
    layers.find((l) => 'source-layer' in l && names.test(l['source-layer'] ?? ''))
  const building = layer(/^buildings?$/)
  const road = layer(/^(transportation|roads)$/)
  const source = [building, road].flatMap((l) => (l && 'source' in l ? [l.source] : []))[0]
  let tiles = new Map<string, CityTile>()
  let stale = true
  let readAt = -Infinity
  const onData = (event: MapSourceDataEvent) => {
    if (event.sourceId === source && event.tile) stale = true
  }
  if (source) map.on('sourcedata', onData)

  const read = (from: typeof building): Feature[] => {
    const sourceLayer = from && 'source-layer' in from ? from['source-layer'] : undefined
    if (!sourceLayer) return []
    try {
      return map.querySourceFeatures(source as string, { sourceLayer }) as unknown as Feature[]
    } catch {
      return []
    }
  }
  return {
    tile(x, y) {
      const key = `${x}-${y}`
      const now = performance.now()
      if (!tiles.has(key) && source && stale && now - readAt > 1500) {
        readAt = now
        stale = false
        tiles = tilesFromFeatures(read(building), read(road))
      }
      return tiles.get(key)
    },
    dispose() {
      map.off('sourcedata', onData)
      tiles.clear()
    },
  }
}
