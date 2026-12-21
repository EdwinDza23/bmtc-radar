export type Route = {
  id: string
  number: string
  name: string
  color: string
  patternCount: number
  patternBucket: number
}

export type Stop = {
  id: string
  name: string
  lat: number
  lon: number
  routes: string[]
}

export type Pattern = {
  id: string
  routeId: string
  direction: string
  headsign: string
  shapeId: string
  stopIds: string[]
}

export type Network = {
  schema: number
  builtAt: string
  source: string
  license: string
  routes: Route[]
  stops: Stop[]
  counts: { routes: number; stops: number; patterns: number; shapes: number }
}

export type Vehicle = {
  id: string
  routeId: string
  tripId: string
  lat: number
  lon: number
  bearing?: number
  speed?: number
  timestamp: number
}
