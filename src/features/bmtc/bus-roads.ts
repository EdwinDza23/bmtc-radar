import { decodePolyline } from '../../core/polyline.ts'
import type { Pattern, Route, Vehicle } from '../../types.ts'
import {
  buildRoadPath,
  headingDifference,
  projectToRoad,
  type MapPoint,
  type RoadPath,
} from './bus-road-path.ts'

const MAX_ROAD_DISTANCE_METERS = 70
const MAX_HEADING_DIFFERENCE = 100
const DECODED_LIMIT = 1_500
const RETRY_AFTER_MS = 30_000

let shapesRequest: Promise<Record<string, string>> | undefined

/** Road shapes of every route, downloaded once and shared by the map and the route panel. */
export function loadRouteShapes(): Promise<Record<string, string>> {
  shapesRequest ??= fetch('/data/shapes.json')
    .then((response) => {
      if (!response.ok) throw new Error(`Route shapes returned ${response.status}`)
      return response.json() as Promise<Record<string, string>>
    })
    .catch((error: unknown) => {
      shapesRequest = undefined
      throw error
    })
  return shapesRequest
}

export type BusRoads = {
  /** Downloads the roads of these routes; `onLoaded` runs once for each batch that arrives. */
  request: (routeIds: Iterable<string>, onLoaded: () => void) => void
  roadOf: (
    vehicle: Pick<Vehicle, 'id' | 'routeId'>,
    at: MapPoint,
    heading?: number,
  ) => RoadPath | undefined
  /** The road, stops and destination last found for a bus; 'loading' until its shapes arrived. */
  tripOf: (
    vehicle: Pick<Vehicle, 'id' | 'routeId'>,
  ) => { pattern: Pattern; path: RoadPath } | 'loading' | undefined
}

/** Finds the road a bus is driving on: the shape of its route that fits its position and heading. */
export function createBusRoads(routes: readonly Pick<Route, 'id' | 'patternBucket'>[]): BusRoads {
  const bucketByRoute = new Map(routes.map((route) => [route.id, route.patternBucket]))
  const requestedBuckets = new Set<number>()
  const settledBuckets = new Set<number>()
  const shapesByRoute = new Map<string, Pattern[]>()
  const decoded = new Map<string, RoadPath>()
  const lastShapeByBus = new Map<string, Pattern>()
  let shapes: Record<string, string> | undefined

  const pathFor = (shapeId: string): RoadPath | undefined => {
    let path = decoded.get(shapeId)
    if (!path) {
      const encoded = shapes?.[shapeId]
      if (!encoded) return undefined
      path = buildRoadPath(decodePolyline(encoded))
      if (decoded.size >= DECODED_LIMIT) decoded.delete(decoded.keys().next().value!)
      decoded.set(shapeId, path)
    }
    return path.xs.length > 1 ? path : undefined
  }

  const loadBucket = async (bucket: number) => {
    const response = await fetch(`/data/patterns/${String(bucket).padStart(2, '0')}.json`)
    if (!response.ok) throw new Error(`Route patterns returned ${response.status}`)
    for (const pattern of (await response.json()) as Pattern[]) {
      const known = shapesByRoute.get(pattern.routeId) ?? []
      if (pattern.shapeId && !known.some(({ shapeId }) => shapeId === pattern.shapeId))
        known.push(pattern)
      shapesByRoute.set(pattern.routeId, known)
    }
  }

  return {
    request(routeIds, onLoaded) {
      const buckets = new Set<number>()
      for (const routeId of routeIds) {
        const bucket = bucketByRoute.get(routeId)
        if (bucket !== undefined && !requestedBuckets.has(bucket)) buckets.add(bucket)
      }
      if (buckets.size === 0) return
      for (const bucket of buckets) requestedBuckets.add(bucket)
      void Promise.all([
        loadRouteShapes().then((loaded) => (shapes = loaded)),
        ...[...buckets].map(loadBucket),
      ])
        .finally(() => {
          for (const bucket of buckets) settledBuckets.add(bucket)
        })
        .then(onLoaded, (error: unknown) => {
          // Buses still glide in straight lines meanwhile
          setTimeout(() => {
            for (const bucket of buckets) requestedBuckets.delete(bucket)
          }, RETRY_AFTER_MS)
          console.warn('Bus roads could not be loaded:', error)
        })
    },
    roadOf(vehicle, at, heading) {
      if (!shapes) return undefined
      const lastShape = lastShapeByBus.get(vehicle.id)
      let best: { shape: Pattern; path: RoadPath } | undefined
      let bestCost = Infinity
      for (const shape of shapesByRoute.get(vehicle.routeId) ?? []) {
        const path = pathFor(shape.shapeId)
        const place = path && projectToRoad(path, at, { heading })
        if (!path || !place || place.distance > MAX_ROAD_DISTANCE_METERS) continue
        const turn = heading === undefined ? 0 : headingDifference(place.heading, heading)
        if (turn > MAX_HEADING_DIFFERENCE) continue
        // Staying on the same variant of the route avoids needless hops between near-equal shapes
        const cost = place.distance + turn * 0.4 - (shape === lastShape ? 20 : 0)
        if (cost >= bestCost) continue
        bestCost = cost
        best = { shape, path }
      }
      if (best) lastShapeByBus.set(vehicle.id, best.shape)
      return best?.path
    },
    tripOf(vehicle) {
      const shape = lastShapeByBus.get(vehicle.id)
      const path = shape && pathFor(shape.shapeId)
      if (path) return { pattern: shape, path }
      const bucket = bucketByRoute.get(vehicle.routeId)
      return bucket !== undefined && !settledBuckets.has(bucket) ? 'loading' : undefined
    },
  }
}
