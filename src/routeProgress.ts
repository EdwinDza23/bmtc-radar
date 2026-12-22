import type { Pattern, Stop, Vehicle } from './types'

const EARTH_RADIUS = 6_371_000
const radians = (degrees: number) => (degrees * Math.PI) / 180
const wrap = (degrees: number) => ((degrees % 360) + 360) % 360

function headingDifference(a: number, b: number) {
  const delta = Math.abs(wrap(a) - wrap(b))
  return Math.min(delta, 360 - delta)
}

function pathMetrics(path: [number, number][]) {
  const latitude = path.reduce((sum, point) => sum + point[1], 0) / Math.max(1, path.length)
  const cosine = Math.cos(radians(latitude))
  const points = path.map(([lon, lat]) => ({
    x: EARTH_RADIUS * cosine * radians(lon),
    y: EARTH_RADIUS * radians(lat),
  }))
  const lengths = [0]
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1]!
    const current = points[index]!
    lengths.push(lengths[index - 1]! + Math.hypot(current.x - previous.x, current.y - previous.y))
  }
  return { latitude, cosine, points, lengths }
}

function project(path: [number, number][], point: Pick<Vehicle, 'lat' | 'lon'>) {
  if (path.length < 2) return undefined
  const metrics = pathMetrics(path)
  const x = EARTH_RADIUS * metrics.cosine * radians(point.lon)
  const y = EARTH_RADIUS * radians(point.lat)
  let bestDistance = Infinity
  let bestChainage = 0
  let bestHeading = 0
  let bestSegment = 0
  let bestFraction = 0

  for (let index = 0; index < metrics.points.length - 1; index++) {
    const start = metrics.points[index]!
    const end = metrics.points[index + 1]!
    const dx = end.x - start.x
    const dy = end.y - start.y
    const squaredLength = dx * dx + dy * dy
    const fraction = squaredLength
      ? Math.max(0, Math.min(1, ((x - start.x) * dx + (y - start.y) * dy) / squaredLength))
      : 0
    const distance = Math.hypot(x - start.x - fraction * dx, y - start.y - fraction * dy)
    if (distance < bestDistance) {
      bestDistance = distance
      bestChainage = metrics.lengths[index]! + fraction * Math.sqrt(squaredLength)
      bestHeading = wrap((Math.atan2(dx, dy) * 180) / Math.PI)
      bestSegment = index
      bestFraction = fraction
    }
  }

  return {
    distance: bestDistance,
    chainage: bestChainage,
    heading: bestHeading,
    segment: bestSegment,
    fraction: bestFraction,
    metrics,
  }
}

function patternPath(pattern: Pattern, stops: Map<string, Stop>) {
  return pattern.stopIds
    .map((stopId) => stops.get(stopId))
    .filter((stop): stop is Stop => Boolean(stop))
    .map((stop) => [stop.lon, stop.lat] as [number, number])
}

export function closestPattern(patterns: Pattern[], stops: Map<string, Stop>, vehicle: Vehicle) {
  let best: Pattern | undefined
  let bestScore = Infinity
  for (const pattern of patterns) {
    const path = patternPath(pattern, stops)
    const position = project(path, vehicle)
    if (!position) continue
    const headingCost =
      vehicle.bearing === undefined ? 0 : headingDifference(position.heading, vehicle.bearing) * 5
    const score = position.distance + headingCost
    if (score < bestScore) {
      best = pattern
      bestScore = score
    }
  }
  return best
}

export function nextStopAlongRoute(
  pattern: Pattern | undefined,
  route: [number, number][] | undefined,
  stops: Map<string, Stop>,
  vehicle: Vehicle | undefined,
) {
  if (!pattern || !vehicle) return undefined
  const path = route && route.length >= 2 ? route : patternPath(pattern, stops)
  const position = project(path, vehicle)
  if (!position || position.distance > 2_500) return undefined

  const stopPath = patternPath(pattern, stops)
  const stopProgress = project(stopPath, vehicle)
  if (!stopProgress) return undefined
  const firstCandidate = stopProgress.segment + (stopProgress.fraction > 0.97 ? 2 : 1)
  for (let index = firstCandidate; index < pattern.stopIds.length; index++) {
    const stop = stops.get(pattern.stopIds[index]!)
    if (!stop) continue
    const stopPosition = project(path, stop)
    if (!stopPosition || stopPosition.chainage <= position.chainage + 8) continue
    return { stop, distance: stopPosition.chainage - position.chainage }
  }
  return undefined
}
