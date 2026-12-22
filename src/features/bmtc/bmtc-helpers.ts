import type { Pattern, Route, Stop, Vehicle } from '../../types.ts'

export type VehicleSnapshot = { timestamp: number; vehicles: Vehicle[] }
export type JourneyOption = { route: Route; pattern: Pattern; stopCount: number }

export function vehiclesAtTime(snapshots: VehicleSnapshot[], timestamp: number): Vehicle[] {
  let before: VehicleSnapshot | undefined
  let after: VehicleSnapshot | undefined
  for (const snapshot of snapshots) {
    if (snapshot.timestamp <= timestamp) before = snapshot
    if (snapshot.timestamp >= timestamp) {
      after = snapshot
      break
    }
  }
  if (!before) return []
  const nearestDelta = Math.min(
    Math.abs(timestamp - before.timestamp),
    after ? Math.abs(after.timestamp - timestamp) : Infinity,
  )
  if (nearestDelta > 90_000) return []
  if (!after || after.timestamp === before.timestamp) return before.vehicles

  const fraction = Math.max(
    0,
    Math.min(1, (timestamp - before.timestamp) / (after.timestamp - before.timestamp)),
  )
  const nextById = new Map(after.vehicles.map((vehicle) => [vehicle.id, vehicle]))
  return before.vehicles.map((vehicle) => {
    const next = nextById.get(vehicle.id)
    if (!next) return vehicle
    return {
      ...vehicle,
      lat: vehicle.lat + (next.lat - vehicle.lat) * fraction,
      lon: vehicle.lon + (next.lon - vehicle.lon) * fraction,
      bearing: vehicle.bearing ?? next.bearing,
      speed: vehicle.speed ?? next.speed,
      timestamp: timestamp / 1000,
    }
  })
}

export function distanceMeters(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const dLat = radians(bLat - aLat)
  const dLon = radians(bLon - aLon)
  const q =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(aLat)) * Math.cos(radians(bLat)) * Math.sin(dLon / 2) ** 2
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q))
}

export function routeDirection(pattern: Pattern, stops: Map<string, Stop>): string {
  const first = stops.get(pattern.stopIds[0] ?? '')?.name
  const last = stops.get(pattern.stopIds.at(-1) ?? '')?.name
  const destination = pattern.headsign || last || 'Route direction'
  return `${first ? `${first} → ` : ''}${destination}`
}

export function filterBmtcRoutes(routes: Route[], query: string, limit = 30): Route[] {
  const normalized = query.trim().toLocaleLowerCase()
  const candidates = normalized
    ? routes.filter(
        (route) =>
          route.number.toLocaleLowerCase().includes(normalized) ||
          route.name.toLocaleLowerCase().includes(normalized),
      )
    : routes.slice(0, 12)
  return candidates.slice(0, limit)
}

export function filterBmtcStops(stops: Stop[], query: string, limit = 30): Stop[] {
  const normalized = query.trim().toLocaleLowerCase()
  if (!normalized) return stops.slice(0, 12)
  return stops
    .filter(
      (stop) =>
        stop.name.toLocaleLowerCase().includes(normalized) ||
        stop.id.toLocaleLowerCase().includes(normalized),
    )
    .slice(0, limit)
}

export function matchDirectBmtcJourneys(
  patterns: Pattern[],
  commonRouteIds: Set<string>,
  originStopId: string,
  destinationStopId: string,
  routeMap: Map<string, Route>,
  limit = 12,
): JourneyOption[] {
  return patterns
    .filter((pattern) => commonRouteIds.has(pattern.routeId))
    .flatMap((pattern) => {
      const start = pattern.stopIds.indexOf(originStopId)
      const end = pattern.stopIds.indexOf(destinationStopId)
      const route = routeMap.get(pattern.routeId)
      return route && start >= 0 && end > start ? [{ route, pattern, stopCount: end - start }] : []
    })
    .sort((a, b) => a.stopCount - b.stopCount || a.route.number.localeCompare(b.route.number))
    .slice(0, limit)
}
