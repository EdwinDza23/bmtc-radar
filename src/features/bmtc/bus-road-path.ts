/** Flat metres around central Bengaluru; the error across the city is under 0.3%. */
const REF_LAT = 12.9716
const REF_LON = 77.5946
const METERS_PER_DEG_LAT = 111_195
const METERS_PER_DEG_LON = METERS_PER_DEG_LAT * Math.cos((REF_LAT * Math.PI) / 180)
/** Roads bend at points; looking this far either way turns a bus through a corner, not at it. */
const HEADING_REACH_METERS = 7

/** Buses keep to the left lane, this far from the road's centreline. */
export const BUS_LANE_OFFSET_METERS = 5.1

export type MapPoint = { x: number; y: number }

export function toMapPoint(lat: number, lon: number): MapPoint {
  return { x: (lon - REF_LON) * METERS_PER_DEG_LON, y: (lat - REF_LAT) * METERS_PER_DEG_LAT }
}

export function toLatLon(x: number, y: number): { lat: number; lon: number } {
  return { lat: REF_LAT + y / METERS_PER_DEG_LAT, lon: REF_LON + x / METERS_PER_DEG_LON }
}

export function headingOf(dx: number, dy: number): number {
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360
}

export function headingDifference(a: number, b: number): number {
  return Math.abs(((((a - b) % 360) + 540) % 360) - 180)
}

/** Shapes turn corners in a single point; a bus needs a curve. */
const CORNER_METERS = 11
const CORNER_STEPS = 6

/** A road centreline measured in metres from its start. */
export type RoadPath = { xs: number[]; ys: number[]; along: number[]; length: number }

export type RoadPosition = { along: number; distance: number; heading: number }

export function buildRoadPath(line: readonly (readonly [lon: number, lat: number])[]): RoadPath {
  const points: MapPoint[] = []
  for (const [lon, lat] of line) {
    const point = toMapPoint(lat, lon)
    const last = points.at(-1)
    if (!last || Math.hypot(point.x - last.x, point.y - last.y) >= 0.05) points.push(point)
  }

  const path: RoadPath = { xs: [], ys: [], along: [], length: 0 }
  const push = (x: number, y: number) => {
    const last = path.xs.length - 1
    const step = last < 0 ? 0 : Math.hypot(x - path.xs[last]!, y - path.ys[last]!)
    if (last >= 0 && step < 0.05) return
    path.length += step
    path.xs.push(x)
    path.ys.push(y)
    path.along.push(path.length)
  }
  points.forEach((corner, i) => {
    const before = points[i - 1]
    const after = points[i + 1]
    if (!before || !after) return push(corner.x, corner.y)
    const inX = corner.x - before.x
    const inY = corner.y - before.y
    const outX = after.x - corner.x
    const outY = after.y - corner.y
    const inLength = Math.hypot(inX, inY)
    const outLength = Math.hypot(outX, outY)
    const turn = headingDifference(headingOf(inX, inY), headingOf(outX, outY))
    // Nearly straight needs no curve, and a U-turn has no corner to cut
    if (turn < 6 || turn > 150) return push(corner.x, corner.y)
    const reach = Math.min(CORNER_METERS, inLength / 2, outLength / 2)
    for (let step = 0; step <= CORNER_STEPS; step++) {
      const t = step / CORNER_STEPS
      const back = (reach * (1 - t) ** 2) / inLength
      const ahead = (reach * t ** 2) / outLength
      push(corner.x - inX * back + outX * ahead, corner.y - inY * back + outY * ahead)
    }
  })
  return path
}

function pointAlong(path: RoadPath, along: number): MapPoint {
  const { xs, ys } = path
  const at = Math.max(0, Math.min(path.length, along))
  let low = 0
  let high = xs.length - 2
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (path.along[middle]! <= at) low = middle
    else high = middle - 1
  }
  const span = path.along[low + 1]! - path.along[low]!
  const t = span > 0 ? (at - path.along[low]!) / span : 0
  return {
    x: xs[low]! + (xs[low + 1]! - xs[low]!) * t,
    y: ys[low]! + (ys[low + 1]! - ys[low]!) * t,
  }
}

export function sampleRoad(path: RoadPath, along: number): MapPoint & { heading: number } {
  const point = pointAlong(path, along)
  const back = pointAlong(path, along - HEADING_REACH_METERS)
  const ahead = pointAlong(path, along + HEADING_REACH_METERS)
  return { ...point, heading: headingOf(ahead.x - back.x, ahead.y - back.y) }
}

/**
 * Closest place on the road. A road can pass the same spot twice (loops, out and back), so a
 * heading, and a stretch the bus must be on, decide between places that are equally near.
 */
export function projectToRoad(
  path: RoadPath,
  point: MapPoint,
  options: { heading?: number; from?: number; to?: number } = {},
): RoadPosition | undefined {
  const { heading, from = -Infinity, to = Infinity } = options
  let best: RoadPosition | undefined
  let bestCost = Infinity
  for (let i = 0; i < path.xs.length - 1; i++) {
    const start = path.along[i]!
    const span = path.along[i + 1]! - start
    if (start + span < from || start > to) continue
    const dx = path.xs[i + 1]! - path.xs[i]!
    const dy = path.ys[i + 1]! - path.ys[i]!
    const free = ((point.x - path.xs[i]!) * dx + (point.y - path.ys[i]!) * dy) / (span * span)
    const t = Math.max(0, (from - start) / span, Math.min(1, (to - start) / span, free))
    const distance = Math.hypot(point.x - path.xs[i]! - dx * t, point.y - path.ys[i]! - dy * t)
    if (distance >= bestCost) continue
    const roadHeading = headingOf(dx, dy)
    const turn = heading === undefined ? 0 : headingDifference(roadHeading, heading)
    const cost = distance + turn * 0.4
    if (cost >= bestCost) continue
    bestCost = cost
    best = { along: start + span * t, distance, heading: roadHeading }
  }
  return best
}
