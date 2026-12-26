import {
  CITY_TILE_UNITS,
  CITY_TILE_ZOOM,
  ROAD_BRIDGE,
  ROAD_ONE_WAY,
  ROAD_SLIP,
  ROAD_TUNNEL,
  type CityTile,
} from './city-tiles.ts'

/** Metres on a flat map of the city: x east, y north, from a fixed spot in the centre. */
export type CityPoint = { x: number; y: number }

const UNITS_PER_WORLD = CITY_TILE_UNITS * 2 ** CITY_TILE_ZOOM
const EARTH_METERS = 40_075_016.686
const ANCHOR_LAT = 12.9716
const ANCHOR_LON = 77.5946

function toMercator(lat: number, lon: number): CityPoint {
  const sin = Math.sin((lat * Math.PI) / 180)
  return {
    x: lon / 360 + 0.5,
    y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI),
  }
}

const anchor = toMercator(ANCHOR_LAT, ANCHOR_LON)
/** The flat map's middle and scale in MapLibre's Mercator coordinates. */
export const CITY_ANCHOR = {
  ...anchor,
  metres: 1 / (EARTH_METERS * Math.cos((ANCHOR_LAT * Math.PI) / 180)),
}

export function toCityPoint(lat: number, lon: number): CityPoint {
  const { x, y } = toMercator(lat, lon)
  return {
    x: (x - CITY_ANCHOR.x) / CITY_ANCHOR.metres,
    y: (CITY_ANCHOR.y - y) / CITY_ANCHOR.metres,
  }
}

export function fromCityPoint(x: number, y: number): { lat: number; lon: number } {
  const mercatorY = CITY_ANCHOR.y - y * CITY_ANCHOR.metres
  return {
    lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * mercatorY))) * 180) / Math.PI,
    lon: (CITY_ANCHOR.x + x * CITY_ANCHOR.metres - 0.5) * 360,
  }
}

/** Carriageway widths by class where nobody mapped one; the tile script clears the same width. */
const TWO_WAY_WIDTH_M = [14, 13, 12, 10.5, 9, 7, 6, 4.5]
const ONE_WAY_WIDTH_M = [10.5, 10, 9.5, 8.5, 7.5, 5.5, 5, 4]
/** Free-flowing speeds in the city by class, m/s. */
const SPEEDS_MPS = [17, 14, 12, 11, 9.5, 7.5, 6, 4.5]
const GUTTER_M = 0.35
const MIN_LANE_M = 2.7
const CELL_M = 64

export type CityNode = CityPoint & {
  /** Roads that meet here; a loop is listed twice. */
  ends: { road: CityRoad; atStart: boolean }[]
}

export type CityRoad = {
  xs: number[]
  ys: number[]
  /** Metres from the start at each point. */
  along: number[]
  length: number
  /** Index into ROAD_CLASSES. */
  kind: number
  /** One-way roads run along their points. */
  oneWay: boolean
  slip: boolean
  bridge: boolean
  /** A flyover or tunnel: other roads cross it without meeting it. */
  apart: boolean
  width: number
  speed: number
  /**
   * Middles of the lanes of one direction, from the kerb inwards, in metres left of the centreline.
   */
  lanes: number[]
  laneWidth: number
  start: CityNode
  end: CityNode
}

/** A spot on a road, seen by somebody who drives along it. */
export type RoadMatch = {
  road: CityRoad
  forward: boolean
  /** Metres driven since entering the road. */
  along: number
  /** Metres left of the centreline. */
  left: number
}

export type RoadPose = CityPoint & {
  /** Direction of travel as a unit vector. */
  dx: number
  dy: number
}

function lanesFor(width: number, oneWay: boolean) {
  const usable = (oneWay ? width : width / 2) - GUTTER_M
  const count = Math.max(1, Math.floor(usable / MIN_LANE_M))
  const laneWidth = Math.min(3.6, usable / count)
  const lanes = Array.from(
    { length: count },
    (_, i) => width / 2 - GUTTER_M - laneWidth * (i + 0.5),
  )
  return { lanes, laneWidth }
}

/** Index of the stretch between two points that holds `at`. */
function stretchAt(along: readonly number[], at: number): number {
  let low = 0
  let high = along.length - 2
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (along[middle]! <= at) low = middle
    else high = middle - 1
  }
  return low
}

/** Where somebody is who has driven `along` metres into the road, `left` of its centreline. */
export function roadPose(road: CityRoad, forward: boolean, along: number, left = 0): RoadPose {
  const { xs, ys } = road
  const at = Math.max(0, Math.min(road.length, forward ? along : road.length - along))
  const i = stretchAt(road.along, at)
  const span = road.along[i + 1]! - road.along[i]!
  const t = (at - road.along[i]!) / span
  let dx = (xs[i + 1]! - xs[i]!) / span
  let dy = (ys[i + 1]! - ys[i]!) / span
  // Around a bend the direction changes over a few metres, not at a point
  const reach = Math.min(5, span / 2)
  const fromStart = at - road.along[i]!
  const beside = fromStart < reach ? i - 1 : span - fromStart < reach ? i + 1 : i
  const before = road.along[beside]
  const after = road.along[beside + 1]
  if (beside !== i && before !== undefined && after !== undefined) {
    const gap = beside < i ? fromStart : span - fromStart
    const share = 0.5 * (1 - gap / reach)
    dx += ((xs[beside + 1]! - xs[beside]!) / (after - before) - dx) * share
    dy += ((ys[beside + 1]! - ys[beside]!) / (after - before) - dy) * share
    const length = Math.hypot(dx, dy) || 1
    dx /= length
    dy /= length
  }
  if (!forward) {
    dx = -dx
    dy = -dy
  }
  return {
    x: xs[i]! + (xs[i + 1]! - xs[i]!) * t - dy * left,
    y: ys[i]! + (ys[i + 1]! - ys[i]!) * t + dx * left,
    dx,
    dy,
  }
}

function crossing(a: CityRoad, b: CityRoad): boolean {
  for (let i = 0; i + 1 < a.xs.length; i++) {
    const ax = a.xs[i]!
    const ay = a.ys[i]!
    const aw = a.xs[i + 1]! - ax
    const ah = a.ys[i + 1]! - ay
    for (let j = 0; j + 1 < b.xs.length; j++) {
      const bx = b.xs[j]! - ax
      const by = b.ys[j]! - ay
      const bw = b.xs[j + 1]! - b.xs[j]!
      const bh = b.ys[j + 1]! - b.ys[j]!
      const area = aw * bh - ah * bw
      if (Math.abs(area) < 1e-9) continue
      const t = (bx * bh - by * bw) / area
      const u = (bx * ah - by * aw) / area
      if (t > 0 && t < 1 && u > 0 && u < 1) return true
    }
  }
  return false
}

export type RoadNetwork = {
  /** Roads of the tiles added so far, by tile. */
  tiles: ReadonlyMap<string, readonly CityRoad[]>
  /** Changes whenever roads were added or removed. */
  version: () => number
  has: (tileX: number, tileY: number) => boolean
  add: (tileX: number, tileY: number, tile: CityTile) => void
  remove: (tileX: number, tileY: number) => void
  /** The road that somebody at this spot is most likely driving on. */
  match: (point: CityPoint, heading: { dx: number; dy: number }) => RoadMatch | undefined
}

/** From this class on, streets have no lane markings, footpaths, medians or street lights. */
export const FIRST_PLAIN_KIND = 5
const FACING_WITHIN_M = 24

/** The opposite carriageway right of this one-way road, and how far away its middle is. */
export function facingCarriageway(
  match: RoadNetwork['match'],
  road: CityRoad,
  at: CityPoint,
  { dx, dy }: { dx: number; dy: number },
): { road: CityRoad; away: number } | undefined {
  if (!road.oneWay || road.kind >= FIRST_PLAIN_KIND) return undefined
  for (const aside of [7, 15]) {
    const probe = { x: at.x + dy * aside, y: at.y - dx * aside }
    const found = match(probe, { dx: -dx, dy: -dy })
    if (!found?.road.oneWay || found.road === road) continue
    if (found.road.kind >= FIRST_PLAIN_KIND || found.road.apart !== road.apart) continue
    const other = roadPose(found.road, true, found.along)
    const away = aside - found.left
    if (other.dx * dx + other.dy * dy < -0.85 && away > 3 && away < FACING_WITHIN_M) {
      return { road: found.road, away }
    }
  }
  return undefined
}

/** The tile that a place lies in, as in `RoadNetwork.tiles`. */
export function tileKeyAt({ x, y }: CityPoint): string {
  const tiles = 2 ** CITY_TILE_ZOOM
  const column = Math.floor((CITY_ANCHOR.x + x * CITY_ANCHOR.metres) * tiles)
  const row = Math.floor((CITY_ANCHOR.y - y * CITY_ANCHOR.metres) * tiles)
  return `${column}-${row}`
}

export function createRoadNetwork(): RoadNetwork {
  const tiles = new Map<string, CityRoad[]>()
  const nodes = new Map<string, CityNode>()
  const cells = new Map<string, Set<CityRoad>>()
  let version = 0

  const cellsOf = (road: CityRoad): Set<string> => {
    const keys = new Set<string>()
    for (let i = 0; i + 1 < road.xs.length; i++) {
      const steps = Math.ceil((road.along[i + 1]! - road.along[i]!) / (CELL_M / 2))
      for (let step = 0; step <= steps; step++) {
        const t = step / steps
        const x = road.xs[i]! + (road.xs[i + 1]! - road.xs[i]!) * t
        const y = road.ys[i]! + (road.ys[i + 1]! - road.ys[i]!) * t
        keys.add(`${Math.floor(x / CELL_M)},${Math.floor(y / CELL_M)}`)
      }
    }
    return keys
  }

  const nodeAt = (key: string, x: number, y: number): CityNode => {
    let node = nodes.get(key)
    if (!node) nodes.set(key, (node = { x, y, ends: [] }))
    return node
  }

  /** Flyovers are mapped as bridges, but so is every culvert; only the former pass over a road. */
  const markApart = (roads: readonly CityRoad[]) => {
    const near = (road: CityRoad) => {
      const found = new Set<CityRoad>()
      for (const key of cellsOf(road)) for (const other of cells.get(key) ?? []) found.add(other)
      return found
    }
    const spread = (road: CityRoad) => {
      const queue = [road]
      while (queue.length) {
        const next = queue.pop()!
        if (next.apart) continue
        next.apart = true
        for (const node of [next.start, next.end]) {
          for (const end of node.ends) if (end.road.bridge && !end.road.apart) queue.push(end.road)
        }
      }
    }
    for (const road of roads) {
      const beside = road.bridge ? [...near(road)] : [...near(road)].filter((other) => other.bridge)
      for (const other of beside) {
        if (other === road) continue
        const bridge = road.bridge ? road : other
        if (!bridge.apart && crossing(road, other)) spread(bridge)
      }
    }
  }

  const match: RoadNetwork['match'] = ({ x, y }, { dx, dy }) => {
    const reach = 24
    const seen = new Set<CityRoad>()
    let best: RoadMatch | undefined
    let bestCost = reach
    for (let cx = Math.floor((x - reach) / CELL_M); cx <= (x + reach) / CELL_M; cx++) {
      for (let cy = Math.floor((y - reach) / CELL_M); cy <= (y + reach) / CELL_M; cy++) {
        for (const road of cells.get(`${cx},${cy}`) ?? []) {
          if (seen.has(road)) continue
          seen.add(road)
          for (let i = 0; i + 1 < road.xs.length; i++) {
            const span = road.along[i + 1]! - road.along[i]!
            const ux = (road.xs[i + 1]! - road.xs[i]!) / span
            const uy = (road.ys[i + 1]! - road.ys[i]!) / span
            const px = x - road.xs[i]!
            const py = y - road.ys[i]!
            const t = Math.max(0, Math.min(span, px * ux + py * uy))
            const distance = Math.hypot(px - ux * t, py - uy * t)
            if (distance >= bestCost) continue
            const cos = ux * dx + uy * dy
            const forward = road.oneWay || cos >= 0
            const angle = Math.acos(Math.max(-1, Math.min(1, forward ? cos : -cos)))
            // A bus is on a big road rather than the lane beside it, and never crosswise
            const cost = distance + 14 * angle + 0.5 * road.kind + (road.apart ? 1 : 0)
            if (cost >= bestCost) continue
            bestCost = cost
            const at = road.along[i]! + t
            const side = ux * py - uy * px
            best = {
              road,
              forward,
              along: forward ? at : road.length - at,
              left: forward ? side : -side,
            }
          }
        }
      }
    }
    return best
  }

  /** The usual widths would let some opposite carriageways overlap: leave a median between them. */
  const keepMedians = (roads: readonly CityRoad[]) => {
    for (const road of roads) {
      for (const share of [0.25, 0.5, 0.75]) {
        const at = roadPose(road, true, road.length * share)
        const facing = facingCarriageway(match, road, at, at)
        if (!facing) continue
        const most = Math.max(3.4, facing.away - 0.6)
        for (const side of [road, facing.road]) {
          if (side.width > most) Object.assign(side, { width: most, ...lanesFor(most, true) })
        }
      }
    }
  }

  return {
    tiles,
    version: () => version,
    has: (tileX, tileY) => tiles.has(`${tileX}-${tileY}`),
    add(tileX, tileY, tile) {
      const key = `${tileX}-${tileY}`
      if (tiles.has(key)) return
      const roads: CityRoad[] = []
      const left = tileX * CITY_TILE_UNITS
      const top = tileY * CITY_TILE_UNITS
      let first = 0
      for (let r = 0; r < tile.roadPointCounts.length; r++) {
        const count = tile.roadPointCounts[r]!
        const start = first
        first += count
        const flags = tile.roadFlags[r]!
        if (flags & ROAD_TUNNEL) continue
        const xs: number[] = []
        const ys: number[] = []
        const along: number[] = []
        for (let i = start; i < start + count; i++) {
          const x =
            ((left + tile.roadPoints[i * 2]!) / UNITS_PER_WORLD - CITY_ANCHOR.x) /
            CITY_ANCHOR.metres
          const y =
            (CITY_ANCHOR.y - (top + tile.roadPoints[i * 2 + 1]!) / UNITS_PER_WORLD) /
            CITY_ANCHOR.metres
          const step = xs.length ? Math.hypot(x - xs.at(-1)!, y - ys.at(-1)!) : 0
          if (xs.length && step < 0.01) continue
          xs.push(x)
          ys.push(y)
          along.push((along.at(-1) ?? 0) + step)
        }
        if (xs.length < 2) continue
        const keyAt = (i: number) =>
          `${left + tile.roadPoints[i * 2]!},${top + tile.roadPoints[i * 2 + 1]!}`
        const kind = tile.roadClasses[r]!
        const oneWay = (flags & ROAD_ONE_WAY) !== 0
        const usual = (oneWay ? ONE_WAY_WIDTH_M : TWO_WAY_WIDTH_M)[kind]!
        const mapped = tile.roadWidths[r]! / 4
        const width = mapped ? Math.max(3, Math.min(usual * 2, mapped)) : usual
        const road: CityRoad = {
          xs,
          ys,
          along,
          length: along.at(-1)!,
          kind,
          oneWay,
          slip: (flags & ROAD_SLIP) !== 0,
          bridge: (flags & ROAD_BRIDGE) !== 0,
          apart: false,
          width,
          speed: SPEEDS_MPS[kind]! * (flags & ROAD_SLIP ? 0.7 : 1),
          ...lanesFor(width, oneWay),
          start: nodeAt(keyAt(start), xs[0]!, ys[0]!),
          end: nodeAt(keyAt(start + count - 1), xs.at(-1)!, ys.at(-1)!),
        }
        road.start.ends.push({ road, atStart: true })
        road.end.ends.push({ road, atStart: false })
        for (const cell of cellsOf(road)) {
          const roadsHere = cells.get(cell)
          if (roadsHere) roadsHere.add(road)
          else cells.set(cell, new Set([road]))
        }
        roads.push(road)
      }
      tiles.set(key, roads)
      markApart(roads)
      keepMedians(roads)
      version++
    },
    remove(tileX, tileY) {
      const key = `${tileX}-${tileY}`
      const roads = tiles.get(key)
      if (!roads) return
      tiles.delete(key)
      for (const road of roads) {
        for (const node of [road.start, road.end]) {
          node.ends = node.ends.filter((end) => end.road !== road)
        }
        for (const cell of cellsOf(road)) {
          const here = cells.get(cell)
          here?.delete(road)
          if (here?.size === 0) cells.delete(cell)
        }
      }
      for (const [nodeKey, node] of nodes) if (node.ends.length === 0) nodes.delete(nodeKey)
      version++
    },
    match,
  }
}

export type RoadExit = { road: CityRoad; forward: boolean }

/** Roads that somebody who leaves `road` at its far end may take. */
export function exitsOf(road: CityRoad, forward: boolean): RoadExit[] {
  const node = forward ? road.end : road.start
  return node.ends.flatMap((end): RoadExit[] =>
    (end.road === road && end.atStart !== forward) || end.road.apart
      ? []
      : end.atStart
        ? [{ road: end.road, forward: true }]
        : end.road.oneWay
          ? []
          : [{ road: end.road, forward: false }],
  )
}

/** Where a road's own lanes stop short of a node, to leave room for the crossing roads. */
export function junctionClearance(road: CityRoad, atStart: boolean): number {
  const node = atStart ? road.start : road.end
  let room = 0
  let others = 0
  for (const end of node.ends) {
    if (end.road === road && end.atStart === atStart) continue
    others++
    if (!end.road.apart) room = Math.max(room, end.road.width / 2)
  }
  if (others === 0) return 0
  return Math.min(others === 1 ? 1.5 : room + 1.2, road.length * 0.45)
}
