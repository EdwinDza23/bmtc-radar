import { createRoadNetwork, fromCityPoint, toCityPoint, type RoadNetwork } from './city-roads.ts'
import { CITY_TILE_ZOOM, sharedCityTiles, type CityTileSource } from './city-tiles.ts'

/** Metres around the ride whose streets are kept ready, and beyond which they are dropped. */
const KEEP_WITHIN_M = 520
const DROP_BEYOND_M = 1100
const TILES_PER_WORLD = 2 ** CITY_TILE_ZOOM

export const BUS_WIDTH_M = 2.55
/** Where a bus drives left of the road's middle until its real road is known. */
const USUAL_LEFT_M = 2.6
/** A reported position further from its lane than this is on another road. */
const MOST_SHIFT_M = 15

type GeoPose = { lat: number; lon: number; bearing: number; speedMps?: number }

export type CityStreets = {
  tiles: CityTileSource
  network: RoadNetwork
  /** Loads the streets around a place and forgets the ones far behind. */
  keepAround: (place: { lat: number; lon: number }) => void
  /**
   * Moves a bus from its reported position, which runs along the middle of the road, into the left
   * lane of the real road there. Asked repeatedly for the same bus, it changes lanes smoothly.
   */
  inLane: <T extends GeoPose>(id: string, pose: T, nowMs: number) => T
}

function mercatorTile(lat: number, lon: number) {
  const sin = Math.sin((lat * Math.PI) / 180)
  return {
    x: (lon / 360 + 0.5) * TILES_PER_WORLD,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * TILES_PER_WORLD,
  }
}

export function createCityStreets(tiles: CityTileSource): CityStreets {
  const network = createRoadNetwork()
  const shifts = new Map<string, { shift: number; atMs: number }>()

  return {
    tiles,
    network,
    keepAround({ lat, lon }) {
      const at = mercatorTile(lat, lon)
      const tileMeters = (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / TILES_PER_WORLD
      const distanceTo = (x: number, y: number) =>
        Math.hypot(Math.max(x - at.x, 0, at.x - x - 1), Math.max(y - at.y, 0, at.y - y - 1)) *
        tileMeters
      const reach = KEEP_WITHIN_M / tileMeters
      const wanted: { x: number; y: number; distance: number }[] = []
      for (let x = Math.floor(at.x - reach); x <= at.x + reach; x++) {
        for (let y = Math.floor(at.y - reach); y <= at.y + reach; y++) {
          const distance = distanceTo(x, y)
          if (distance <= KEEP_WITHIN_M && !network.has(x, y)) wanted.push({ x, y, distance })
        }
      }
      wanted.sort((a, b) => a.distance - b.distance)
      for (const { x, y } of wanted) {
        const tile = tiles.get(x, y)
        if (!tile) continue
        network.add(x, y, tile)
        break
      }
      for (const key of [...network.tiles.keys()]) {
        const [x, y] = key.split('-').map(Number) as [number, number]
        if (distanceTo(x, y) > DROP_BEYOND_M) network.remove(x, y)
      }
    },
    inLane(id, pose, nowMs) {
      const { lat, lon, bearing, speedMps = 0 } = pose
      const point = toCityPoint(lat, lon)
      const angle = (bearing * Math.PI) / 180
      const dx = Math.sin(angle)
      const dy = Math.cos(angle)
      const known = shifts.get(id)
      let shift = known?.shift ?? USUAL_LEFT_M
      if (!known || known.atMs !== nowMs) {
        const match = network.match(point, { dx, dy })
        if (match) {
          const { road } = match
          // The kerb lane, but never over the kerb
          const lane = Math.min(road.lanes[0]!, road.width / 2 - BUS_WIDTH_M / 2 - 0.35)
          const wanted = Math.max(-0.4, lane) - match.left
          if (Math.abs(wanted) <= MOST_SHIFT_M) {
            const elapsed = known ? Math.min(0.25, (nowMs - known.atMs) / 1000) : Infinity
            const gap = wanted - shift
            // A bus that jumped to another road is drawn there at once
            const most = elapsed === Infinity ? Infinity : (0.35 + speedMps * 0.14) * elapsed
            const ease = elapsed === Infinity ? 1 : Math.min(1, elapsed * 1.5)
            shift += Math.max(-most, Math.min(most, gap * ease))
          }
        }
        shifts.delete(id)
        // Until the streets are loaded the first guess must not count as a lane change
        if (match || known) shifts.set(id, { shift, atMs: nowMs })
        if (shifts.size > 60) shifts.delete(shifts.keys().next().value!)
      }
      return { ...pose, ...fromCityPoint(point.x - dy * shift, point.y + dx * shift) }
    },
  }
}

let shared: CityStreets | undefined
/** The streets that both rides, their traffic and the camera agree on. */
export function sharedCityStreets(): CityStreets {
  shared ??= createCityStreets(sharedCityTiles())
  return shared
}
