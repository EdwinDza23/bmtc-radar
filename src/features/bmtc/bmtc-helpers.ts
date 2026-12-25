import type { Pattern, Route, Stop, Vehicle } from '../../types.ts'

export type VehicleSnapshot = { timestamp: number; vehicles: Vehicle[] }
export type JourneyWalk = {
  boardStopId: string
  boardMeters: number
  alightStopId: string
  alightMeters: number
}
export type JourneyOption = {
  route: Route
  pattern: Pattern
  stopCount: number
  /** Set when the bus leaves from, or arrives at, a stop other than the ones chosen. */
  walk?: JourneyWalk
}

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

/** Letters and digits only, so "whitefield" finds "White field" and "k.r. market" finds "KR Market". */
function searchKey(text: string): string {
  return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** Names starting with the query come first; within each group the busiest stops lead. */
export function filterBmtcStops<T extends Stop>(stops: T[], query: string, limit = 30): T[] {
  const words = query.split(/\s+/).map(searchKey).filter(Boolean)
  const key = words.join('')
  const starting: T[] = []
  const containing: T[] = []
  for (const stop of stops) {
    const name = searchKey(stop.name)
    if (!name.includes(key) && !words.every((word) => name.includes(word))) continue
    ;(name.startsWith(key) ? starting : containing).push(stop)
  }
  const busiestFirst = (a: T, b: T) => b.routes.length - a.routes.length
  return [...starting.sort(busiestFirst), ...containing.sort(busiestFirst)].slice(
    0,
    key ? limit : 12,
  )
}

/** Furthest a bus stop may be from the next one with the same name and still be the same place. */
const SAME_PLACE_RADIUS_METERS = 600

/** The feed prefixes some records with "CS-" and suffixes bays with "- Platform 3". */
function placeDisplayName(name: string): string {
  return name
    .replace(/^CS\s*-\s*/i, '')
    .replace(/\s*-\s*Platform\s+.+$/i, '')
    .trim()
}

function stopPlaceName(stop: Stop): string {
  return searchKey(placeDisplayName(stop.name))
}

/** One bus stop as a passenger knows it: both sides of the road and every bay together. */
export type StopPlace = Stop & {
  members: Stop[]
  /** Nearest other stop, set only when another place has the same name. */
  near?: string
}

/** One place from the stops that belong to it, in feed order. */
export function makeStopPlace(members: Stop[], near?: string): StopPlace {
  const main = members.reduce((best, stop) =>
    stop.routes.length > best.routes.length ? stop : best,
  )
  // Bays that no bus uses would pull the marker away from where people board.
  const served = members.filter((stop) => stop.routes.length > 0)
  const located = served.length ? served : members
  const place: StopPlace = {
    id: main.id,
    name: placeDisplayName(main.name) || main.name,
    lat: located.reduce((sum, stop) => sum + stop.lat, 0) / located.length,
    lon: located.reduce((sum, stop) => sum + stop.lon, 0) / located.length,
    routes:
      members.length === 1 ? main.routes : [...new Set(members.flatMap((stop) => stop.routes))],
    members,
  }
  if (near) place.near = near
  return place
}

/**
 * GTFS lists one place as several stops: each side of the road, each bay, and station/platform
 * records that no route references. This joins them into a single place at their centre, while
 * unrelated stops that merely share a name stay apart.
 *
 * Too slow for page load: `scripts/pack_bmtc_network.ts` runs it once and the app reads the result.
 */
export function buildStopPlaces(stops: Stop[]): {
  places: StopPlace[]
  /** Every original stop id, mapped to the place it belongs to. */
  placeByStopId: Map<string, StopPlace>
} {
  const groupsByName = new Map<string, Stop[][]>()
  for (const stop of stops) {
    const name = stopPlaceName(stop)
    const groups = groupsByName.get(name) ?? []
    const isNear = (group: Stop[]) =>
      group.some(
        (member) =>
          distanceMeters(stop.lat, stop.lon, member.lat, member.lon) <= SAME_PLACE_RADIUS_METERS,
      )
    // A stop between two groups joins them into one.
    const joined = [...groups.filter(isNear).flat(), stop]
    groupsByName.set(name, [...groups.filter((group) => !isNear(group)), joined])
  }

  const places: StopPlace[] = []
  const placeByStopId = new Map<string, StopPlace>()
  const namesakes: StopPlace[] = []
  for (const groups of groupsByName.values()) {
    for (const members of groups) {
      const place = makeStopPlace(members)
      places.push(place)
      for (const stop of members) placeByStopId.set(stop.id, place)
      if (groups.length > 1) namesakes.push(place)
    }
  }

  for (const place of namesakes) {
    const name = searchKey(place.name)
    const lonScale = Math.cos((place.lat * Math.PI) / 180)
    let nearest = Infinity
    for (const other of places) {
      const distance = (other.lat - place.lat) ** 2 + ((other.lon - place.lon) * lonScale) ** 2
      if (distance >= nearest || searchKey(other.name) === name) continue
      nearest = distance
      place.near = other.name
    }
  }
  return { places, placeByStopId }
}

export function commonBmtcRouteIds(origins: Stop[], destinations: Stop[]): Set<string> {
  const destinationRoutes = new Set(destinations.flatMap((stop) => stop.routes))
  return new Set(
    origins.flatMap((stop) => stop.routes).filter((routeId) => destinationRoutes.has(routeId)),
  )
}

/** Fewest stops travelled from any origin to a later destination, or undefined if never reached. */
function shortestRide(
  stopIds: string[],
  originIds: ReadonlySet<string>,
  destinationIds: ReadonlySet<string>,
): number | undefined {
  let boardedAt = -1
  let shortest: number | undefined
  stopIds.forEach((stopId, index) => {
    if (originIds.has(stopId)) boardedAt = index
    else if (boardedAt >= 0 && destinationIds.has(stopId)) {
      shortest = Math.min(shortest ?? Infinity, index - boardedAt)
    }
  })
  return shortest
}

/** Larger than any real trip cost, so a trip on live buses always beats one without. */
const NO_LIVE_BUS_COST = 1_000_000

function liveCost(routeId: string, liveRouteIds: ReadonlySet<string>): number {
  return liveRouteIds.has(routeId) ? 0 : NO_LIVE_BUS_COST
}

/** Routes with a live bus come first, then the fewest stops. */
export function matchDirectBmtcJourneys(
  patterns: Pattern[],
  commonRouteIds: Set<string>,
  originStopIds: ReadonlySet<string>,
  destinationStopIds: ReadonlySet<string>,
  routeMap: Map<string, Route>,
  liveRouteIds: ReadonlySet<string> = new Set(),
  limit = 12,
): JourneyOption[] {
  return patterns
    .filter((pattern) => commonRouteIds.has(pattern.routeId))
    .flatMap((pattern) => {
      const route = routeMap.get(pattern.routeId)
      const stopCount = shortestRide(pattern.stopIds, originStopIds, destinationStopIds)
      return route && stopCount !== undefined ? [{ route, pattern, stopCount }] : []
    })
    .sort(
      (a, b) =>
        liveCost(a.route.id, liveRouteIds) - liveCost(b.route.id, liveRouteIds) ||
        a.stopCount - b.stopCount ||
        a.route.number.localeCompare(b.route.number),
    )
    .slice(0, limit)
}

/** Keeps one busy interchange from filling the whole result list. */
const MAX_TRIPS_PER_CHANGE_POINT = 2

export const NEARBY_WALK_METERS = 800
/** One extra stop on the bus is treated as costing about as much time as this much walking. */
const STOP_COST_METERS = 100

/** Straight-line walking distance to every stop within reach; the chosen place itself costs 0. */
export function walkableStops(place: Stop[], stops: Stop[]): Map<string, number> {
  const walks = new Map<string, number>()
  for (const candidate of stops) {
    const meters = Math.min(
      ...place.map((stop) => distanceMeters(stop.lat, stop.lon, candidate.lat, candidate.lon)),
    )
    if (meters <= NEARBY_WALK_METERS) walks.set(candidate.id, meters)
  }
  for (const stop of place) walks.set(stop.id, 0)
  return walks
}

/** Direct buses reachable by a short walk at either end, best option per route, live routes first. */
export function matchNearbyBmtcJourneys(
  patterns: Pattern[],
  originWalks: ReadonlyMap<string, number>,
  destinationWalks: ReadonlyMap<string, number>,
  directMeters: number,
  routeMap: Map<string, Route>,
  liveRouteIds: ReadonlySet<string> = new Set(),
  limit = 12,
): JourneyOption[] {
  const bestByRoute = new Map<string, { cost: number; option: JourneyOption }>()
  for (const pattern of patterns) {
    const route = routeMap.get(pattern.routeId)
    if (!route) continue
    let board: { index: number; meters: number } | undefined
    pattern.stopIds.forEach((stopId, index) => {
      const alightMeters = destinationWalks.get(stopId)
      if (board && alightMeters !== undefined) {
        const walked = board.meters + alightMeters
        const stopCount = index - board.index
        const cost = walked + stopCount * STOP_COST_METERS + liveCost(route.id, liveRouteIds)
        // A bus is no help when reaching it takes as much walking as the whole trip.
        if (walked < directMeters && cost < (bestByRoute.get(route.id)?.cost ?? Infinity)) {
          bestByRoute.set(route.id, {
            cost,
            option: {
              route,
              pattern,
              stopCount,
              walk: {
                boardStopId: pattern.stopIds[board.index]!,
                boardMeters: board.meters,
                alightStopId: stopId,
                alightMeters,
              },
            },
          })
        }
      }
      const boardMeters = originWalks.get(stopId)
      if (
        boardMeters !== undefined &&
        (!board || boardMeters <= board.meters + (index - board.index) * STOP_COST_METERS)
      ) {
        board = { index, meters: boardMeters }
      }
    })
  }
  return [...bestByRoute.values()]
    .sort((a, b) => a.cost - b.cost || a.option.route.number.localeCompare(b.option.route.number))
    .slice(0, limit)
    .map(({ option }) => option)
}

/**
 * Trips with one change of bus, as [first bus, second bus]. Trips where both buses are live come
 * first, then those with one, and the easiest first within each. The change happens at one place,
 * which may mean crossing the road or moving to another platform.
 */
export function matchOneChangeBmtcJourneys(
  patterns: Pattern[],
  originWalks: ReadonlyMap<string, number>,
  destinationWalks: ReadonlyMap<string, number>,
  directMeters: number,
  routeMap: Map<string, Route>,
  stopMap: Map<string, Stop>,
  liveRouteIds: ReadonlySet<string> = new Set(),
  limit = 6,
): [JourneyOption, JourneyOption][] {
  type Arrival = { cost: number; walked: number; stop: Stop; leg: JourneyOption }
  const placeNames = new Map<string, string>()
  const placeNameOf = (stop: Stop) => {
    let name = placeNames.get(stop.id)
    if (name === undefined) placeNames.set(stop.id, (name = stopPlaceName(stop)))
    return name
  }

  // First bus: the easiest way to reach every stop that a bus from the origin goes on to.
  const arrivals = new Map<string, Map<string, Arrival>>()
  for (const pattern of patterns) {
    const route = routeMap.get(pattern.routeId)
    if (!route) continue
    let board: { index: number; meters: number } | undefined
    pattern.stopIds.forEach((stopId, index) => {
      const boardMeters = originWalks.get(stopId)
      if (boardMeters !== undefined) {
        if (!board || boardMeters <= board.meters + (index - board.index) * STOP_COST_METERS) {
          board = { index, meters: boardMeters }
        }
        return
      }
      const stop = stopMap.get(stopId)
      if (!board || !stop) return
      const stopCount = index - board.index
      const cost = board.meters + stopCount * STOP_COST_METERS + liveCost(route.id, liveRouteIds)
      const placeName = placeNameOf(stop)
      let place = arrivals.get(placeName)
      if (!place) arrivals.set(placeName, (place = new Map()))
      if (cost >= (place.get(stopId)?.cost ?? Infinity)) return
      place.set(stopId, {
        cost,
        walked: board.meters,
        stop,
        leg: {
          route,
          pattern,
          stopCount,
          walk: {
            boardStopId: pattern.stopIds[board.index]!,
            boardMeters: board.meters,
            alightStopId: stopId,
            alightMeters: 0,
          },
        },
      })
    })
  }

  // Second bus: walk each pattern back from the destination to a stop the first bus reaches.
  const bestBySecondRoute = new Map<
    string,
    { cost: number; changeAt: string; legs: [JourneyOption, JourneyOption] }
  >()
  for (const pattern of patterns) {
    const route = routeMap.get(pattern.routeId)
    if (!route) continue
    let alight: { index: number; meters: number } | undefined
    for (let index = pattern.stopIds.length - 1; index >= 0; index--) {
      const stopId = pattern.stopIds[index]!
      const alightMeters = destinationWalks.get(stopId)
      if (alightMeters !== undefined) {
        if (!alight || alightMeters <= alight.meters + (alight.index - index) * STOP_COST_METERS) {
          alight = { index, meters: alightMeters }
        }
        continue
      }
      const stop = stopMap.get(stopId)
      if (!alight || !stop) continue
      const changeAt = placeNameOf(stop)
      const stopCount = alight.index - index
      for (const arrival of arrivals.get(changeAt)?.values() ?? []) {
        if (arrival.leg.route.id === route.id) continue
        const changeMeters =
          arrival.stop.id === stopId
            ? 0
            : distanceMeters(arrival.stop.lat, arrival.stop.lon, stop.lat, stop.lon)
        if (changeMeters > SAME_PLACE_RADIUS_METERS) continue
        if (arrival.walked + changeMeters + alight.meters >= directMeters) continue
        const cost =
          arrival.cost +
          changeMeters +
          stopCount * STOP_COST_METERS +
          alight.meters +
          liveCost(route.id, liveRouteIds)
        if (cost >= (bestBySecondRoute.get(route.id)?.cost ?? Infinity)) continue
        bestBySecondRoute.set(route.id, {
          cost,
          changeAt,
          legs: [
            arrival.leg,
            {
              route,
              pattern,
              stopCount,
              walk: {
                boardStopId: stopId,
                boardMeters: changeMeters,
                alightStopId: pattern.stopIds[alight.index]!,
                alightMeters: alight.meters,
              },
            },
          ],
        })
      }
    }
  }

  const tripsPerChange = new Map<string, number>()
  return [...bestBySecondRoute.values()]
    .sort((a, b) => a.cost - b.cost || a.legs[1].route.number.localeCompare(b.legs[1].route.number))
    .filter(({ changeAt }) => {
      const count = tripsPerChange.get(changeAt) ?? 0
      tripsPerChange.set(changeAt, count + 1)
      return count < MAX_TRIPS_PER_CHANGE_POINT
    })
    .slice(0, limit)
    .map(({ legs }) => legs)
}
