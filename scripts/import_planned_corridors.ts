/**
 * Builds public/data/metro/planned-network.json: the facts in planned_corridors.json plus the
 * alignment and station positions OpenStreetMap maps for them (ODbL). A corridor OpenStreetMap does
 * not map stays without geometry; nothing is drawn from guesswork.
 *
 * npm run data:import:planned [saved-overpass-response.json]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { geoDistanceMeters } from '../src/core/tracking.ts'
import type { MetroNetworkSnapshot } from '../src/features/metro/metro.types.ts'

type Point = { lat: number; lon: number }
type Corridor = {
  id: string
  osmWays?: string
  startsAtStation?: string
  stations: { osm: number; name: string }[]
}
type OsmElement = {
  type: 'node' | 'way'
  id: number
  lat?: number
  lon?: number
  tags?: Record<string, string>
  geometry?: Point[]
}

/** Mapped pieces of one line end a few metres apart where tracks or levels change. */
const MAX_JOIN_METERS = 60
/** Operational stations within a walk of a future one are named as its connection. */
const NEARBY_METERS = 500
const SIMPLIFY_METERS = 4

const dataDir = new URL('../public/data/metro/', import.meta.url)
const config = JSON.parse(
  readFileSync(new URL('planned_corridors.json', import.meta.url), 'utf8'),
) as { lastVerifiedAt: string; lines: Corridor[]; segments: Corridor[] }
const network = JSON.parse(
  readFileSync(new URL('network.json', dataDir), 'utf8'),
) as MetroNetworkSnapshot

async function loadOsm(): Promise<OsmElement[]> {
  const saved = process.argv[2]
  if (saved) return (JSON.parse(readFileSync(saved, 'utf8')) as { elements: OsmElement[] }).elements
  const corridors = [...config.lines, ...config.segments]
  const nodeIds = corridors.flatMap((c) => c.stations.map((s) => s.osm))
  const names = corridors.flatMap((c) => c.osmWays ?? []).join('|')
  const response = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: { 'User-Agent': 'metro-map-import/1.0' },
    body: new URLSearchParams({
      data: `[out:json][timeout:120];way["railway"]["name"~${JSON.stringify(names)}](12.6,77.2,13.45,78.0);out tags geom;node(id:${nodeIds.join()});out;`,
    }),
  })
  if (!response.ok) throw new Error(`OpenStreetMap request failed (${response.status})`)
  return ((await response.json()) as { elements: OsmElement[] }).elements
}

/** Shortest way along the mapped track between two points, so sidings and depots drop out. */
function tracePath(ways: Point[][], from: Point, to: Point): Point[] {
  const points = ways.flat()
  const links: [to: number, meters: number][][] = points.map(() => [])
  const link = (a: number, b: number) => {
    const meters = geoDistanceMeters(points[a]!, points[b]!)
    links[a]!.push([b, meters])
    links[b]!.push([a, meters])
  }
  let base = 0
  for (const way of ways) {
    for (let i = 1; i < way.length; i++) link(base + i - 1, base + i)
    for (const end of [base, base + way.length - 1]) {
      points.forEach((point, i) => {
        const isOtherWay = i < base || i >= base + way.length
        if (isOtherWay && geoDistanceMeters(points[end]!, point) <= MAX_JOIN_METERS) link(end, i)
      })
    }
    base += way.length
  }

  const nearest = (target: Point) =>
    points.reduce(
      (best, point, i) =>
        geoDistanceMeters(point, target) < geoDistanceMeters(points[best]!, target) ? i : best,
      0,
    )
  const start = nearest(from)
  const goal = nearest(to)
  const cost = points.map(() => Infinity)
  const previous = points.map(() => -1)
  const open = new Set([start])
  cost[start] = 0
  while (open.size) {
    const at = [...open].reduce((a, b) => (cost[b]! < cost[a]! ? b : a))
    if (at === goal) break
    open.delete(at)
    for (const [next, meters] of links[at]!) {
      if (cost[at]! + meters >= cost[next]!) continue
      cost[next] = cost[at]! + meters
      previous[next] = at
      open.add(next)
    }
  }
  if (cost[goal] === Infinity) throw new Error('The mapped track is not connected')
  const path: Point[] = []
  for (let at = goal; at >= 0; at = previous[at]!) path.unshift(points[at]!)
  return path
}

function metersToSegment(point: Point, a: Point, b: Point): number {
  const scale = Math.cos((a.lat * Math.PI) / 180)
  const [dx, dy] = [(b.lon - a.lon) * scale, b.lat - a.lat]
  const [px, py] = [(point.lon - a.lon) * scale, point.lat - a.lat]
  const lengthSq = dx * dx + dy * dy
  const t = lengthSq ? Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSq)) : 0
  return Math.hypot(px - dx * t, py - dy * t) * 111_320
}

/** Douglas–Peucker: drops points that move the line by less than SIMPLIFY_METERS. */
function simplify(path: Point[]): Point[] {
  if (path.length < 3) return path
  const [a, b] = [path[0]!, path.at(-1)!]
  let worst = 0
  let split = 0
  for (let i = 1; i < path.length - 1; i++) {
    const meters = metersToSegment(path[i]!, a, b)
    if (meters > worst) [worst, split] = [meters, i]
  }
  if (worst <= SIMPLIFY_METERS) return [a, b]
  return [...simplify(path.slice(0, split + 1)).slice(0, -1), ...simplify(path.slice(split))]
}

const elements = await loadOsm()
const nodes = new Map(elements.filter((e) => e.type === 'node').map((e) => [e.id, e]))
const round = (value: number) => Math.round(value * 1e5) / 1e5

function build({ osmWays, startsAtStation, stations, ...facts }: Corridor) {
  const placed = stations.map(({ osm, name }) => {
    const node = nodes.get(osm)
    if (node?.lat === undefined || node.lon === undefined) {
      throw new Error(`${facts.id}: station ${name} (${osm}) is missing from OpenStreetMap`)
    }
    const at = { lat: round(node.lat), lon: round(node.lon) }
    const nearby = network.stations
      .map((s) => ({ stationId: s.id, meters: Math.round(geoDistanceMeters(s, at) / 10) * 10 }))
      .filter((s) => s.meters <= NEARBY_METERS)
      .sort((a, b) => a.meters - b.meters)[0]
    return { id: `${facts.id}:${osm}`, name, ...at, ...(nearby ? { nearby } : {}) }
  })
  if (!osmWays) return { ...facts, coordinates: null, stations: placed }

  const wanted = new RegExp(osmWays)
  const ways = elements.flatMap((e) =>
    e.type === 'way' && e.geometry && wanted.test(e.tags?.name ?? '') ? [e.geometry] : [],
  )
  const from = network.stations.find((s) => s.id === startsAtStation) ?? placed[0]!
  const path = simplify(tracePath(ways, from, placed.at(-1)!))
  const km = path.slice(1).reduce((sum, p, i) => sum + geoDistanceMeters(path[i]!, p), 0) / 1000
  const offTrack = placed.map((s) =>
    Math.min(...path.slice(1).map((p, i) => metersToSegment(s, path[i]!, p))),
  )
  console.log(
    `${facts.id}: ${placed.length} stations, ${path.length} points, ${km.toFixed(1)} km mapped,`,
    `stations at most ${Math.round(Math.max(...offTrack))} m from the track`,
  )
  return {
    ...facts,
    coordinates: [path.map((p) => [round(p.lon), round(p.lat)])],
    stations: placed,
  }
}

const notOperational = { isVisible: true, isJourneyEnabled: false }
const snapshot = {
  schema: 1,
  source: 'Published project reports; alignment © OpenStreetMap contributors (ODbL)',
  sourceUrl: 'https://www.openstreetmap.org/copyright',
  lastVerifiedAt: config.lastVerifiedAt,
  lines: config.lines.map((line) => ({ ...build(line), ...notOperational })),
  segments: config.segments.map((segment) => ({ ...build(segment), ...notOperational })),
}
const json = JSON.stringify(snapshot)
writeFileSync(new URL('planned-network.json', dataDir), `${json}\n`)
console.log(`planned-network.json: ${Math.round(json.length / 1024)} KB`)
