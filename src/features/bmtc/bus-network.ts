import type { Network, Route, Stop } from '../../types.ts'
import { forEachInSlices, yieldToMain } from '../../core/main-thread.ts'
import { buildStopPlaces, makeStopPlace, type StopPlace } from './bmtc-helpers.ts'

/** Everything the page needs to list routes and name live buses. */
export type BusRoutes = {
  builtAt: string
  routes: Route[]
  counts: Network['counts'] & { places: number }
}

/** Every stop, as GTFS lists it and joined into the places people know. */
export type BusStops = {
  stops: Stop[]
  stopMap: Map<string, Stop>
  places: StopPlace[]
  placeByStopId: Map<string, StopPlace>
}

type PackedRoute = [
  id: string,
  number: string,
  name: string,
  color: string,
  patternCount: number,
  patternBucket: number,
]
/** Route indexes are stored as steps from the one before: small numbers compress far better. */
type PackedStop = [id: string, name: string, lat: number, lon: number, routeSteps: number[]]
type PackedPlace = [memberIndexes: number[], near?: string]

export type PackedBusRoutes = Omit<BusRoutes, 'routes'> & { schema: number; routes: PackedRoute[] }
/** `builtAt` ties the route indexes to the routes file they were made from. */
export type PackedBusStops = {
  schema: number
  builtAt: string
  stops: PackedStop[]
  places: PackedPlace[]
}

export function packBusNetwork(network: Network): {
  routes: PackedBusRoutes
  stops: PackedBusStops
} {
  const routeIndexes = new Map(network.routes.map((route, index) => [route.id, index]))
  const stopIndexes = new Map(network.stops.map((stop, index) => [stop.id, index]))
  const { places } = buildStopPlaces(network.stops)
  const { schema, builtAt } = network
  return {
    routes: {
      schema,
      builtAt,
      counts: { ...network.counts, places: places.length },
      routes: network.routes.map((route) => [
        route.id,
        route.number,
        route.name,
        route.color,
        route.patternCount,
        route.patternBucket,
      ]),
    },
    stops: {
      schema,
      builtAt,
      stops: network.stops.map((stop) => {
        let previous = 0
        const steps = stop.routes.map((routeId) => {
          const index = routeIndexes.get(routeId)
          if (index === undefined) throw new Error(`Stop ${stop.id} lists unknown route ${routeId}`)
          const step = index - previous
          previous = index
          return step
        })
        return [stop.id, stop.name, stop.lat, stop.lon, steps]
      }),
      places: places.map((place) => {
        const members = place.members.map((stop) => stopIndexes.get(stop.id)!)
        return place.near ? [members, place.near] : [members]
      }),
    },
  }
}

export function unpackBusRoutes(packed: PackedBusRoutes): BusRoutes {
  return {
    builtAt: packed.builtAt,
    counts: packed.counts,
    routes: packed.routes.map(([id, number, name, color, patternCount, patternBucket]) => ({
      id,
      number,
      name,
      color,
      patternCount,
      patternBucket,
    })),
  }
}

export async function unpackBusStops(
  packed: PackedBusStops,
  { builtAt, routes }: BusRoutes,
): Promise<BusStops> {
  if (packed.builtAt !== builtAt) throw new Error('Bus stops and routes are from different imports')
  const stops: Stop[] = []
  const stopMap = new Map<string, Stop>()
  await forEachInSlices(packed.stops, ([id, name, lat, lon, steps]) => {
    let index = 0
    const stop = { id, name, lat, lon, routes: steps.map((step) => routes[(index += step)]!.id) }
    stops.push(stop)
    stopMap.set(id, stop)
  })
  const places: StopPlace[] = []
  const placeByStopId = new Map<string, StopPlace>()
  await forEachInSlices(packed.places, ([memberIndexes, near]) => {
    const place = makeStopPlace(
      memberIndexes.map((index) => stops[index]!),
      near,
    )
    places.push(place)
    for (const stop of place.members) placeByStopId.set(stop.id, place)
  })
  return { stops, stopMap, places, placeByStopId }
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`Network data returned ${response.status}`)
  return (await response.json()) as T
}

export async function loadBusRoutes(signal?: AbortSignal): Promise<BusRoutes> {
  return unpackBusRoutes(await fetchJson<PackedBusRoutes>('/data/bus/routes.json', signal))
}

export async function loadBusStops(routes: BusRoutes, signal?: AbortSignal): Promise<BusStops> {
  const packed = await fetchJson<PackedBusStops>('/data/bus/stops.json', signal)
  await yieldToMain()
  const stops = await unpackBusStops(packed, routes)
  signal?.throwIfAborted()
  return stops
}
