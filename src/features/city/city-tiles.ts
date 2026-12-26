/** Tiles written by scripts/build_city_tiles.py. */
export const CITY_TILE_ZOOM = 16
export const CITY_TILE_UNITS = 16384
const CITY_URL = '/data/city'
const HEADER_BYTES = 24
/** How many tiles stay decoded; both rides together never look at more. */
const MAX_TILES = 90

/** Road classes by number, the busiest first, as in the script. */
export const ROAD_CLASSES = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
] as const

export const ROAD_ONE_WAY = 1
export const ROAD_BRIDGE = 2
export const ROAD_TUNNEL = 4
export const ROAD_SLIP = 8

export type CityTile = {
  /** Outline corners of all buildings in turn: x east, y south, in 1/16384 of a tile. */
  vertices: Int16Array
  trees: Int16Array
  vertexCounts: Uint8Array
  /** Half metres. */
  heights: Uint8Array
  kinds: Uint8Array
  /** Fifths of a metre. */
  treeHeights: Uint8Array
  /** Points of all roads in turn. They may lie outside the tile; roads that meet share an end. */
  roadPoints: Int16Array
  roadPointCounts: Uint8Array
  roadClasses: Uint8Array
  roadFlags: Uint8Array
  /** Quarter metres; 0 where nobody mapped the width. */
  roadWidths: Uint8Array
}

export function decodeCityTile(buffer: ArrayBuffer): CityTile {
  if (buffer.byteLength < HEADER_BYTES) throw new Error('City tile is too short')
  const [version, ...counts] = new Uint32Array(buffer, 0, 6)
  const [buildings, vertices, trees, roads, roadPoints] = counts as [
    number,
    number,
    number,
    number,
    number,
  ]
  const expected =
    HEADER_BYTES + (vertices + trees + roadPoints) * 4 + buildings * 3 + trees + roads * 4
  if (version !== 2 || buffer.byteLength !== expected) throw new Error('Unknown city tile format')
  let offset = HEADER_BYTES
  const points = (count: number) => {
    const view = new Int16Array(buffer, offset, count * 2)
    offset += count * 4
    return view
  }
  const bytes = (count: number) => {
    const view = new Uint8Array(buffer, offset, count)
    offset += count
    return view
  }
  return {
    vertices: points(vertices),
    trees: points(trees),
    roadPoints: points(roadPoints),
    vertexCounts: bytes(buildings),
    heights: bytes(buildings),
    kinds: bytes(buildings),
    treeHeights: bytes(trees),
    roadPointCounts: bytes(roads),
    roadClasses: bytes(roads),
    roadFlags: bytes(roads),
    roadWidths: bytes(roads),
  }
}

/** Draws a tile from another source where the city data has none; undefined means "ask again". */
export type TileFallback = (x: number, y: number) => CityTile | undefined

export type CityTileSource = {
  /** False until it is known which tiles exist. */
  isReady: () => boolean
  /** The tile, or undefined while it loads. The first request starts the download. */
  get: (x: number, y: number) => CityTile | undefined
  /** Set while a ride is shown, whose map can stand in for missing tiles. */
  setFallback: (fallback: TileFallback | undefined) => void
  /** Called whenever something new has arrived; returns the way to stop it. */
  subscribe: (listener: () => void) => () => void
}

export function createCityTileSource(load: typeof fetch): CityTileSource {
  const tiles = new Map<string, CityTile | 'loading' | 'missing'>()
  const drawn = new Map<string, CityTile>()
  const listeners = new Set<() => void>()
  let index: Set<string> | undefined
  let indexRequested = false
  let loading = 0
  let fallback: TileFallback | undefined
  const announce = () => listeners.forEach((listener) => listener())

  const requestIndex = () => {
    if (indexRequested) return
    indexRequested = true
    load(`${CITY_URL}/index.json`)
      .then((response) => {
        if (!response.ok) throw new Error(`City index failed: ${response.status}`)
        return response.json() as Promise<{ tiles: string[] }>
      })
      .then(
        ({ tiles: keys }) => (index = new Set(keys)),
        (error: unknown) => {
          console.warn('The 3D city data could not be loaded:', error)
          index = new Set()
        },
      )
      .finally(announce)
  }

  const request = (key: string) => {
    tiles.set(key, 'loading')
    loading++
    load(`${CITY_URL}/${key}.bin`)
      .then((response) => {
        if (!response.ok) throw new Error(`City tile ${key} failed: ${response.status}`)
        return response.arrayBuffer()
      })
      .then(
        (buffer) => {
          tiles.set(key, decodeCityTile(buffer))
        },
        (error: unknown) => {
          console.warn(error)
          tiles.set(key, 'missing')
        },
      )
      .catch((error: unknown) => {
        console.warn(`City tile ${key} is damaged:`, error)
        tiles.set(key, 'missing')
      })
      .finally(() => {
        loading--
        announce()
      })
  }

  const standIn = (key: string, x: number, y: number) => {
    let tile = drawn.get(key)
    if (!tile && fallback) {
      tile = fallback(x, y)
      if (tile) drawn.set(key, tile)
      if (drawn.size > MAX_TILES) drawn.delete(drawn.keys().next().value!)
    }
    return tile
  }

  return {
    isReady: () => index !== undefined,
    get(x, y) {
      requestIndex()
      if (!index) return undefined
      const key = `${x}-${y}`
      if (!index.has(key)) return standIn(key, x, y)
      const tile = tiles.get(key)
      if (tile === 'missing') return standIn(key, x, y)
      if (tile === 'loading') return undefined
      if (tile) {
        // Move to the end, so that the first entry is always the least recently used
        tiles.delete(key)
        tiles.set(key, tile)
        return tile
      }
      if (loading < 4) request(key)
      if (tiles.size > MAX_TILES) {
        const oldest = tiles.keys().next().value!
        if (tiles.get(oldest) !== 'loading') tiles.delete(oldest)
      }
      return undefined
    },
    setFallback(next) {
      fallback = next
      // Another map may know more, or be drawn in another place
      drawn.clear()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

let shared: CityTileSource | undefined
/** One set of decoded tiles for the BMTC ride, the Metro ride and the map's camera. */
export function sharedCityTiles(): CityTileSource {
  shared ??= createCityTileSource((...request) => fetch(...request))
  return shared
}
