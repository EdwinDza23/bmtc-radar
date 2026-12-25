import * as THREE from 'three'
import { MercatorCoordinate, type Map as MapInstance } from 'maplibre-gl'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import type { MetroLegTrackGeometry } from './metro-tracking.ts'
import { smoothMetroCenterlinePoints } from './metro-track-geometry.ts'

export type LocalPoint = { x: number; y: number }

export type TrackFrameSample = {
  x: number
  y: number
  dx: number
  dy: number
  nx: number
  ny: number
  angle: number
  distMeters: number
}

export type TrackFrameSampler = {
  points: LocalPoint[]
  cumDist: number[]
  totalLength: number
  sampleAt: (distMeters: number) => TrackFrameSample
  projectPoint: (x: number, y: number) => { distMeters: number; distSq: number }
  minDistanceOutsideRange: (
    x: number,
    y: number,
    excludeStartDist: number,
    excludeEndDist: number,
  ) => number
}

export function buildLocalCumDist(points: readonly LocalPoint[]): number[] {
  const cum = new Array<number>(points.length).fill(0)
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!
    const b = points[i]!
    cum[i] = cum[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y)
  }
  return cum
}

/**
 * Cleans out-and-back GTFS station pin spurs and Z-shaped jogs, and rounds sharp
 * polyline bends strictly in rendering space without altering underlying GTFS files.
 */
export function smoothMetroTrackPoints(rawPoints: readonly LocalPoint[]): LocalPoint[] {
  return smoothMetroCenterlinePoints(rawPoints)
}

export function buildTrackFrameSampler(points: LocalPoint[]): TrackFrameSampler {
  const cumDist = buildLocalCumDist(points)
  const totalLength = cumDist[cumDist.length - 1] ?? 0

  const interpPos = (d: number): LocalPoint => {
    if (points.length === 0) return { x: 0, y: 0 }
    if (points.length === 1 || totalLength <= 0) return points[0]!
    const clamped = Math.max(0, Math.min(totalLength, d))
    let lo = 0
    let hi = cumDist.length - 2
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (cumDist[mid]! <= clamped) lo = mid
      else hi = mid - 1
    }
    const d0 = cumDist[lo]!
    const d1 = cumDist[lo + 1]!
    const len = d1 - d0
    const t = len > 0 ? (clamped - d0) / len : 0
    const a = points[lo]!
    const b = points[lo + 1]!
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
  }

  const sampleAt = (distMeters: number): TrackFrameSample => {
    const clamped = Math.max(0, Math.min(totalLength, distMeters))
    const p = interpPos(clamped)
    const back = interpPos(Math.max(0, clamped - 8.0))
    const ahead = interpPos(Math.min(totalLength, clamped + 8.0))
    let dx = ahead.x - back.x
    let dy = ahead.y - back.y
    const len = Math.hypot(dx, dy) || 1
    dx /= len
    dy /= len
    // Right-hand lateral normal (matches buildRibbonGeometry convention: nx = dy, ny = -dx)
    const nx = dy
    const ny = -dx
    const angle = Math.atan2(dy, dx) - Math.PI / 2
    return { x: p.x, y: p.y, dx, dy, nx, ny, angle, distMeters: clamped }
  }

  const projectPoint = (x: number, y: number): { distMeters: number; distSq: number } => {
    let bestSq = Infinity
    let bestDist = 0
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i]!
      const b = points[i + 1]!
      const sx = b.x - a.x
      const sy = b.y - a.y
      const segSq = sx * sx + sy * sy
      const t = segSq > 0 ? Math.max(0, Math.min(1, ((x - a.x) * sx + (y - a.y) * sy) / segSq)) : 0
      const px = a.x + sx * t
      const py = a.y + sy * t
      const dSq = (x - px) ** 2 + (y - py) ** 2
      if (dSq < bestSq) {
        bestSq = dSq
        bestDist = (cumDist[i] ?? 0) + Math.sqrt(segSq) * t
      }
    }
    return { distMeters: bestDist, distSq: bestSq }
  }

  const minDistanceOutsideRange = (
    x: number,
    y: number,
    excludeStartDist: number,
    excludeEndDist: number,
  ): number => {
    let minSq = Infinity
    for (let i = 0; i < points.length - 1; i++) {
      const d0 = cumDist[i]!
      const d1 = cumDist[i + 1]!
      if (d1 >= excludeStartDist && d0 <= excludeEndDist) continue
      const a = points[i]!
      const b = points[i + 1]!
      const sx = b.x - a.x
      const sy = b.y - a.y
      const segSq = sx * sx + sy * sy
      const t = segSq > 0 ? Math.max(0, Math.min(1, ((x - a.x) * sx + (y - a.y) * sy) / segSq)) : 0
      const px = a.x + sx * t
      const py = a.y + sy * t
      const dSq = (x - px) ** 2 + (y - py) ** 2
      if (dSq < minSq) minSq = dSq
    }
    return Math.sqrt(minSq)
  }

  return { points, cumDist, totalLength, sampleAt, projectPoint, minDistanceOutsideRange }
}

export function chooseClearPlatformSide(
  sampler: TrackFrameSampler,
  centerDist: number,
  halfLen: number,
): 1 | -1 {
  const evalSide = (side: 1 | -1): number => {
    let worst = Infinity
    const excludeA = centerDist - halfLen - 10
    const excludeB = centerDist + halfLen + 10
    for (let off = -halfLen; off <= halfLen; off += 7) {
      const s = sampler.sampleAt(centerDist + off)
      const probeX = s.x + s.nx * side * 5.2
      const probeY = s.y + s.ny * side * 5.2
      const d = sampler.minDistanceOutsideRange(probeX, probeY, excludeA, excludeB)
      if (d < worst) worst = d
    }
    return worst
  }
  const rightClear = evalSide(1)
  const leftClear = evalSide(-1)
  return rightClear >= leftClear ? 1 : -1
}

export function buildCurvedBandGeometry(
  samples: readonly TrackFrameSample[],
  innerOffset: number,
  outerOffset: number,
  zBottom: number,
  zTop: number,
  side: 1 | -1,
): THREE.BufferGeometry | null {
  if (samples.length < 2) return null
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []

  const addQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    nx: number,
    ny: number,
    nz: number,
  ) => {
    const base = positions.length / 3
    positions.push(...a, ...b, ...c, ...d)
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz)
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }

  const off0 = side * Math.min(innerOffset, outerOffset)
  const off1 = side * Math.max(innerOffset, outerOffset)
  const lo = Math.min(off0, off1)
  const hi = Math.max(off0, off1)

  for (let i = 0; i < samples.length - 1; i++) {
    const s0 = samples[i]!
    const s1 = samples[i + 1]!
    const p0a: [number, number, number] = [s0.x + s0.nx * lo, s0.y + s0.ny * lo, zTop]
    const p0b: [number, number, number] = [s0.x + s0.nx * hi, s0.y + s0.ny * hi, zTop]
    const p1b: [number, number, number] = [s1.x + s1.nx * hi, s1.y + s1.ny * hi, zTop]
    const p1a: [number, number, number] = [s1.x + s1.nx * lo, s1.y + s1.ny * lo, zTop]
    addQuad(p0a, p0b, p1b, p1a, 0, 0, 1)

    if (zTop - zBottom > 0.02) {
      const b0a: [number, number, number] = [p0a[0], p0a[1], zBottom]
      const b0b: [number, number, number] = [p0b[0], p0b[1], zBottom]
      const b1b: [number, number, number] = [p1b[0], p1b[1], zBottom]
      const b1a: [number, number, number] = [p1a[0], p1a[1], zBottom]
      // Inner vertical fascia
      addQuad(b0a, p0a, p1a, b1a, -s0.nx, -s0.ny, 0)
      // Outer vertical fascia
      addQuad(p0b, b0b, b1b, p1b, s0.nx, s0.ny, 0)
      // Bottom cap
      addQuad(b0b, b0a, b1a, b1b, 0, 0, -1)

      if (i === 0) {
        addQuad(b0a, b0b, p0b, p0a, -s0.dx, -s0.dy, 0)
      }
      if (i === samples.length - 2) {
        addQuad(p1a, p1b, b1b, b1a, s1.dx, s1.dy, 0)
      }
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setIndex(indices)
  geo.computeBoundingSphere()
  return geo
}

/**
 * Generates an English + Kannada Namma Metro platform nameboard texture.
 */
export function createStationSignTexture(
  englishName: string,
  kannadaName: string | undefined,
  lineColor: string,
): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([25, 36, 46, 255]), 1, 1, THREE.RGBAFormat)
    tex.needsUpdate = true
    return tex
  }
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 192
  const ctx = canvas.getContext('2d')
  if (ctx) {
    // Dark slate background with clean BMRCL line accent stripe
    ctx.fillStyle = '#14202b'
    ctx.fillRect(0, 0, 512, 192)
    ctx.strokeStyle = '#dbe5ee'
    ctx.lineWidth = 6
    ctx.strokeRect(4, 4, 504, 184)

    ctx.fillStyle = lineColor || '#168567'
    ctx.fillRect(8, 8, 496, 24)

    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    const cleanKn = kannadaName?.trim()
    if (cleanKn) {
      ctx.font = '700 42px "Noto Sans Kannada", "Tunga", "Inter Variable", sans-serif'
      ctx.fillText(cleanKn, 256, 78, 476)
      ctx.font = '800 36px "Manrope Variable", "Inter Variable", sans-serif'
      ctx.fillStyle = '#f2f6fa'
      ctx.fillText(englishName.toUpperCase(), 256, 138, 476)
    } else {
      ctx.font = '800 44px "Manrope Variable", "Inter Variable", sans-serif'
      ctx.fillText(englishName.toUpperCase(), 256, 112, 476)
    }
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

// ============================================================================
// Bengaluru Urban Environment (Buildings with Facades shader + Park Trees)
// ============================================================================

type GeoRing = [number, number][]

type TrackSegmentEntry = {
  ax: number
  ay: number
  dx: number
  dy: number
  invLenSq: number
  minClear: number
}

const CELL_DEG = 0.0019 // ~205m cell grid at Bengaluru latitude
const CORRIDOR_GRID_M = 48
const MAX_VISIBLE_RADIUS_M = 740
const EVICT_RADIUS_M = 1180
const COMPACT_MAX_VISIBLE_RADIUS_M = 520
const COMPACT_EVICT_RADIUS_M = 860

const RESIDENTIAL_PALETTE = [
  0xede5d8, // warm off-white plaster
  0xe3d4be, // Bengaluru sandstone
  0xdcdad2, // pale limestone
  0xe8cab0, // muted terracotta/peach
  0xd1dcd4, // soft Bengaluru sage
  0xdfe3e6, // warm concrete
  0xebd8c3, // warm cream
]

const COMMERCIAL_PALETTE = [
  0x8ea3b4, // cool glass-slate
  0x7a90a2, // corporate steel-blue
  0xbec8d1, // light aluminium facade
  0x9ba8b2, // architectural slate
  0xc9c2b8, // commercial stone cladding
]

const ROOF_PALETTE = [0xa9a298, 0x8f8a82, 0xb8ada0, 0x7b868e, 0x9e958a]

const GREEN_LANDUSE_KINDS = new Set([
  'park',
  'garden',
  'grass',
  'wood',
  'forest',
  'recreation_ground',
  'meadow',
  'scrub',
  'playground',
  'village_green',
  'national_park',
  'nature_reserve',
])

const COMMERCIAL_LANDUSE_KINDS = new Set(['commercial', 'retail', 'industrial'])

function hashSeed(n: number): () => number {
  let s = (n ^ 0x9e3779b9) >>> 0
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function classifyBengaluruBuilding(params: {
  kind?: string
  kindDetail?: string
  heightProp?: number
  areaM2: number
  inCommercialZone: boolean
  seedVal: number
}): {
  isCommercial: boolean
  heightMeters: number
  wallColor: number
  roofColor: number
} {
  const { kind, kindDetail, heightProp, areaM2, inCommercialZone, seedVal } = params
  const rng = hashSeed(seedVal)
  const k = `${kind ?? ''} ${kindDetail ?? ''}`.toLowerCase()
  const explicitCommercial =
    k.includes('commercial') ||
    k.includes('office') ||
    k.includes('retail') ||
    k.includes('hotel') ||
    k.includes('mall') ||
    k.includes('industrial') ||
    k.includes('hospital') ||
    k.includes('college')

  const isCommercial =
    explicitCommercial ||
    (inCommercialZone && areaM2 >= 180) ||
    (heightProp !== undefined && heightProp >= 18) ||
    areaM2 >= 680

  let heightMeters: number
  if (heightProp !== undefined && Number.isFinite(heightProp) && heightProp >= 3) {
    heightMeters = Math.min(72, heightProp)
  } else if (isCommercial) {
    const base = areaM2 > 750 ? 18 : 13
    heightMeters = base + rng() * 14
  } else if (areaM2 > 280) {
    // Apartment block / multi-storey residential
    heightMeters = 11 + rng() * 9
  } else {
    // Residential house / low-rise Bengaluru building
    heightMeters = 6.2 + rng() * 6.5
  }

  const wallPalette = isCommercial ? COMMERCIAL_PALETTE : RESIDENTIAL_PALETTE
  const wallColor = wallPalette[Math.floor(rng() * wallPalette.length)]!
  const roofColor = ROOF_PALETTE[Math.floor(rng() * ROOF_PALETTE.length)]!

  return { isCommercial, heightMeters, wallColor, roofColor }
}

function createFacadeMaterial(isDark: boolean): {
  material: THREE.MeshStandardMaterial
  uniforms: { afterDark: { value: number }; ambientLift: { value: number } }
} {
  const uniforms = {
    afterDark: { value: isDark ? 1.0 : 0.0 },
    ambientLift: { value: isDark ? 0.14 : 0.0 },
  }
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.1,
    vertexColors: true,
    side: THREE.DoubleSide,
  })
  material.onBeforeCompile = (shader) => {
    shader.uniforms.afterDark = uniforms.afterDark
    shader.uniforms.ambientLift = uniforms.ambientLift
    shader.vertexShader =
      'attribute vec3 rooms; varying vec3 vRooms;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvRooms = rooms;',
      )
    shader.fragmentShader =
      'varying vec3 vRooms; uniform float afterDark; uniform float ambientLift;\n' +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
        if (vRooms.z > 0.0 && vRooms.y > 0.0) {
          vec2 cell = floor(vRooms.xy);
          vec2 pos = fract(vRooms.xy);
          vec2 edge = max(vec2(0.012), fwidth(vRooms.xy) * 0.55);
          float id = fract(sin(dot(cell, vec2(47.723, 9.105)) + vRooms.z * 29.0) * 492.91);
          float style = fract(vRooms.z * 5.381);
          float isCommercial = step(0.65, style);
          float winW = mix(0.24, 0.36, isCommercial);
          vec2 inset = abs(pos - vec2(0.5, 0.54));
          vec2 pane = 1.0 - smoothstep(vec2(winW, 0.21) - edge, vec2(winW, 0.21) + edge, inset);
          float sill = 1.0 - smoothstep(0.025 - edge.y, 0.025 + edge.y, abs(pos.y - 0.27));
          float mullion = 1.0 - smoothstep(0.016 - edge.x, 0.016 + edge.x, abs(pos.x - 0.5));
          float floorBand = 1.0 - smoothstep(0.024 - edge.y, 0.024 + edge.y, abs(pos.y - 0.92));
          float fade = 1.0 - smoothstep(0.28, 0.95, max(edge.x, edge.y));
          vec3 dayGlass = mix(vec3(0.11, 0.17, 0.23), vec3(0.23, 0.32, 0.38), id);
          dayGlass *= 0.85 + 0.25 * pos.y;
          vec3 litColor = id > 0.82
            ? vec3(0.86, 0.93, 1.0)
            : mix(vec3(0.95, 0.64, 0.28), vec3(1.0, 0.86, 0.58), id);
          float litChance = mix(0.52, 0.64, isCommercial);
          vec3 nightGlass = id > litChance ? litColor * (0.75 + 0.35 * afterDark) : vec3(0.03, 0.05, 0.09);
          vec3 glass = mix(dayGlass, nightGlass, clamp(afterDark, 0.0, 1.0));
          outgoingLight *= 1.0 - 0.14 * floorBand * fade;
          outgoingLight *= 1.0 - 0.25 * sill * fade;
          float windowMask = pane.x * pane.y * fade * (1.0 - mullion * 0.52);
          outgoingLight = mix(outgoingLight + vec3(ambientLift * 0.06), glass, windowMask);
        }
        #include <opaque_fragment>`,
      )
  }
  return { material, uniforms }
}

export function createAvenueTreeCanopyGeometry(): THREE.BufferGeometry {
  // Lean 2-tier low-poly canopy (40 tris vs 108 tris for park trees) for roadside avenues
  const g1 = new THREE.DodecahedronGeometry(2.55, 0)
  g1.scale(1.18, 1.12, 0.72)
  g1.translate(0, 0, 4.35)
  return g1
}

export function createTreeCanopyGeometry(): THREE.BufferGeometry {
  // Multi-tiered low-poly Bengaluru rain tree / neem canopy
  const g1 = new THREE.DodecahedronGeometry(2.6, 0)
  g1.scale(1.18, 1.12, 0.68)
  g1.translate(0, 0, 4.4)
  const g2 = new THREE.DodecahedronGeometry(1.75, 0)
  g2.scale(1.1, 1.05, 0.72)
  g2.translate(0.95, 0.65, 3.8)
  const g3 = new THREE.DodecahedronGeometry(1.65, 0)
  g3.scale(1.05, 1.15, 0.7)
  g3.translate(-0.85, -0.55, 3.9)
  return mergeSimpleGeometries([g1, g2, g3])
}

export function createTreeTrunkGeometry(): THREE.BufferGeometry {
  const cyl = new THREE.CylinderGeometry(0.24, 0.42, 3.5, 6)
  cyl.rotateX(Math.PI / 2)
  cyl.translate(0, 0, 1.75)
  return cyl
}

function mergeSimpleGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = []
  const norm: number[] = []
  const idx: number[] = []
  let offset = 0
  for (const g of geos) {
    const nonIdx = g.index ? g.toNonIndexed() : g
    const p = nonIdx.getAttribute('position')
    const n = nonIdx.getAttribute('normal')
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i))
      if (n) norm.push(n.getX(i), n.getY(i), n.getZ(i))
      else norm.push(0, 0, 1)
      idx.push(offset + i)
    }
    offset += p.count
    if (nonIdx !== g) nonIdx.dispose()
    g.dispose()
  }
  const merged = new THREE.BufferGeometry()
  merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3))
  merged.setIndex(idx)
  merged.computeBoundingSphere()
  return merged
}

function polygonAreaSigned(pts: readonly LocalPoint[]): number {
  let sum = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!
    const b = pts[(i + 1) % pts.length]!
    sum += a.x * b.y - b.x * a.y
  }
  return sum * 0.5
}

function pointInRing(x: number, y: number, ring: GeoRing): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0]
    const yi = ring[i]![1]
    const xj = ring[j]![0]
    const yj = ring[j]![1]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi) {
      inside = !inside
    }
  }
  return inside
}

type CellEntry = {
  key: string
  group: THREE.Group
  anchor: MercatorCoordinate
  metres: number
  centerLon: number
  centerLat: number
  geometries: THREE.BufferGeometry[]
  dedupKeys: string[]
  treeKeys: string[]
  roadKeys: string[]
  centerX: number
  centerY: number
}

export type MetroUrbanEnvironment = {
  group: THREE.Group
  update: (
    frameOrigin: MercatorCoordinate,
    frameMetres: number,
    leadLon: number,
    leadLat: number,
    lighting: RideLightingMode,
  ) => void
  dispose: () => void
}

export function createMetroUrbanEnvironment(params: {
  map: MapInstance | undefined
  tracks: readonly (Pick<MetroLegTrackGeometry, 'coords' | 'stationCoords' | 'totalLengthMeters'> &
    Partial<MetroLegTrackGeometry>)[]
  tracker: ThreeResourceTracker
  isDark: boolean
  compact: boolean
  /** How close the city may come to the tracks; by default it leaves room for a metro viaduct. */
  corridor?: {
    clearMeters: number
    treeClearMeters: number
    heightLimit: (distanceMeters: number) => number
  }
  /** Called with every material of things that stand on the ground. */
  prepareMaterial?: (material: THREE.Material) => void
}): MetroUrbanEnvironment {
  const { map, tracks, tracker, isDark, compact, corridor, prepareMaterial } = params
  const envGroup = new THREE.Group()

  // Pre-build fast spatial corridor clearance grid in city-origin Mercator meters
  const refCoord = tracks[0]?.coords[0] ?? [77.5946, 12.9716]
  const cityOrigin = MercatorCoordinate.fromLngLat(refCoord)
  const cityMetres = cityOrigin.meterInMercatorCoordinateUnits()
  const toCityXY = (lon: number, lat: number): LocalPoint => {
    const m = MercatorCoordinate.fromLngLat([lon, lat])
    return {
      x: (m.x - cityOrigin.x) / cityMetres,
      y: (cityOrigin.y - m.y) / cityMetres,
    }
  }

  const corridorCells = new Map<number, TrackSegmentEntry[]>()
  const stationCenters: LocalPoint[] = []
  const gridKey = (gx: number, gy: number) => gx * 65536 + gy

  for (const track of tracks) {
    const minClear =
      corridor?.clearMeters ?? (track.elevationSampler?.hasDoubleDecker ? 21.5 : 19.0)
    const indexCorridorPoints = (pts: readonly LocalPoint[], padMeters: number) => {
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]!
        const b = pts[i + 1]!
        const dx = b.x - a.x
        const dy = b.y - a.y
        const lenSq = dx * dx + dy * dy
        if (lenSq < 0.01) continue
        const entry: TrackSegmentEntry = {
          ax: a.x,
          ay: a.y,
          dx,
          dy,
          invLenSq: 1 / lenSq,
          minClear: padMeters,
        }
        const minGx = Math.floor((Math.min(a.x, b.x) - 55) / CORRIDOR_GRID_M)
        const maxGx = Math.floor((Math.max(a.x, b.x) + 55) / CORRIDOR_GRID_M)
        const minGy = Math.floor((Math.min(a.y, b.y) - 55) / CORRIDOR_GRID_M)
        const maxGy = Math.floor((Math.max(a.y, b.y) + 55) / CORRIDOR_GRID_M)
        for (let gx = minGx; gx <= maxGx; gx++) {
          for (let gy = minGy; gy <= maxGy; gy++) {
            const k = gridKey(gx, gy)
            let list = corridorCells.get(k)
            if (!list) corridorCells.set(k, (list = []))
            list.push(entry)
          }
        }
      }
    }

    const corridorGeo = track.centerlineCoords ?? track.coords
    const rawPts = smoothMetroTrackPoints(corridorGeo.map(([lon, lat]) => toCityXY(lon, lat)))
    const elevSampler = track.elevationSampler
    const isPointDeepUnderground = (
      ratio: number,
    ): boolean => {
      if (!elevSampler || !elevSampler.hasUnderground) return false
      const d = Math.max(0, Math.min(elevSampler.totalLengthMeters, ratio * elevSampler.totalLengthMeters))
      return elevSampler.sampleAt(d).metroZ <= -5.0
    }
    if (rawPts.length >= 2) {
      if (!elevSampler?.hasUnderground) {
        const pStart = rawPts[0]!
        const pNext = rawPts[1]!
        const sDx = pNext.x - pStart.x
        const sDy = pNext.y - pStart.y
        const sLen = Math.hypot(sDx, sDy) || 1
        const pEnd = rawPts[rawPts.length - 1]!
        const pPrev = rawPts[rawPts.length - 2]!
        const eDx = pEnd.x - pPrev.x
        const eDy = pEnd.y - pPrev.y
        const eLen = Math.hypot(eDx, eDy) || 1
        indexCorridorPoints(
          [
            { x: pStart.x - (sDx / sLen) * 52, y: pStart.y - (sDy / sLen) * 52 },
            ...rawPts,
            { x: pEnd.x + (eDx / eLen) * 28, y: pEnd.y + (eDy / eLen) * 28 },
          ],
          minClear,
        )
      } else {
        // Compute cumulative length so surface buildings above deep bored tunnels (metroZ <= -5.0m)
        // remain intact while elevated corridors & open portal ramps preserve full clearance.
        let totalRawLen = 0
        const cumRaw: number[] = [0]
        for (let i = 1; i < rawPts.length; i++) {
          totalRawLen += Math.hypot(
            rawPts[i]!.x - rawPts[i - 1]!.x,
            rawPts[i]!.y - rawPts[i - 1]!.y,
          )
          cumRaw.push(totalRawLen)
        }
        const safeInvTotal = totalRawLen > 1 ? 1 / totalRawLen : 0
        let run: LocalPoint[] = []
        const flushRun = () => {
          if (run.length >= 2) indexCorridorPoints(run, minClear)
          run = []
        }
        for (let i = 0; i < rawPts.length; i++) {
          const midRatio = (cumRaw[i] ?? 0) * safeInvTotal
          if (isPointDeepUnderground(midRatio)) {
            flushRun()
          } else {
            run.push(rawPts[i]!)
          }
        }
        flushRun()
        // Keep approach/tail clearance only when endpoints themselves are above deep tunnel depth
        if (!isPointDeepUnderground(0)) {
          const pStart = rawPts[0]!
          const pNext = rawPts[1]!
          const sLen = Math.hypot(pNext.x - pStart.x, pNext.y - pStart.y) || 1
          indexCorridorPoints(
            [
              {
                x: pStart.x - ((pNext.x - pStart.x) / sLen) * 52,
                y: pStart.y - ((pNext.y - pStart.y) / sLen) * 52,
              },
              pStart,
            ],
            minClear,
          )
        }
        if (!isPointDeepUnderground(1)) {
          const pEnd = rawPts[rawPts.length - 1]!
          const pPrev = rawPts[rawPts.length - 2]!
          const eLen = Math.hypot(pEnd.x - pPrev.x, pEnd.y - pPrev.y) || 1
          indexCorridorPoints(
            [
              pEnd,
              {
                x: pEnd.x + ((pEnd.x - pPrev.x) / eLen) * 28,
                y: pEnd.y + ((pEnd.y - pPrev.y) / eLen) * 28,
              },
            ],
            minClear,
          )
        }
      }
    }
    for (const rd of track.corridorProfile?.roadDecks ?? []) {
      if (rd.coords.length >= 2) {
        indexCorridorPoints(
          rd.coords.map(([lon, lat]) => toCityXY(lon, lat)),
          Math.max(12, rd.widthMeters * 0.5 + 3.5),
        )
      }
    }
    for (const st of track.stationCoords) {
      if (elevSampler?.hasUnderground) {
        const stSpec = elevSampler.stationSpecsById?.get(st.stationId)
        if (stSpec?.infrastructureType === 'underground') continue
        const stRatio =
          track.totalLengthMeters > 1 ? st.distMeters / track.totalLengthMeters : 0
        if (isPointDeepUnderground(stRatio)) continue
      }
      stationCenters.push(toCityXY(st.lon, st.lat))
    }
  }

  const clearanceToTrack = (
    x: number,
    y: number,
  ): { dist: number; nearStation: boolean; minClear: number } => {
    const segs = corridorCells.get(
      gridKey(Math.floor(x / CORRIDOR_GRID_M), Math.floor(y / CORRIDOR_GRID_M)),
    )
    let bestSq = 60 * 60
    let minClear = corridor?.clearMeters ?? 17
    if (segs) {
      for (const s of segs) {
        const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (y - s.ay) * s.dy) * s.invLenSq))
        const px = s.ax + s.dx * t
        const py = s.ay + s.dy * t
        const dSq = (x - px) ** 2 + (y - py) ** 2
        if (dSq < bestSq) {
          bestSq = dSq
          minClear = s.minClear
        }
      }
    }
    const dist = Math.sqrt(bestSq)
    let nearStation = false
    if (dist < 48) {
      for (const st of stationCenters) {
        if ((x - st.x) ** 2 + (y - st.y) ** 2 < 46 * 46) {
          nearStation = true
          break
        }
      }
    }
    return { dist, nearStation, minClear }
  }

  const { material: facadeMat, uniforms: facadeUniforms } = createFacadeMaterial(isDark)
  tracker.trackMat(facadeMat)

  const treeCanopyGeo = tracker.trackGeo(createTreeCanopyGeometry())
  const treeTrunkGeo = tracker.trackGeo(createTreeTrunkGeometry())
  const treeCanopyMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: isDark ? 0x224230 : 0x457d47,
      roughness: 0.88,
      flatShading: true,
    }),
  )
  const treeTrunkMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: isDark ? 0x332b24 : 0x5c4a3a,
      roughness: 0.92,
    }),
  )
  const parkPadMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: isDark ? 0x172b24 : 0xcbe0c2,
      roughness: 0.95,
      depthWrite: false,
    }),
  )
  const envRoadMat = tracker.trackMat(
    new THREE.MeshStandardMaterial({
      color: isDark ? 0x263442 : 0x56606b,
      roughness: 0.9,
      metalness: 0.04,
      depthWrite: false,
    }),
  )
  const envRoadMarkMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({
      color: isDark ? 0x4a5866 : 0xb2b8be,
      depthWrite: false,
    }),
  )

  for (const material of [facadeMat, treeCanopyMat, treeTrunkMat]) prepareMaterial?.(material)

  // Detect MapLibre vector tile sources holding 'buildings' and 'roads'/'transportation'
  let vectorSourceId: string | undefined
  let roadSourceLayer: string | undefined
  if (map) {
    try {
      const layers = map.getStyle()?.layers ?? []
      const bLayer = layers.find(
        (l) => 'source-layer' in l && l['source-layer'] === 'buildings' && 'source' in l,
      )
      if (bLayer && 'source' in bLayer && typeof bLayer.source === 'string') {
        vectorSourceId = bLayer.source
      }
      const rLayer = layers.find(
        (l) =>
          'source-layer' in l &&
          (l['source-layer'] === 'roads' || l['source-layer'] === 'transportation') &&
          'source' in l,
      )
      if (rLayer && 'source-layer' in rLayer && typeof rLayer['source-layer'] === 'string') {
        roadSourceLayer = rLayer['source-layer']
      }
    } catch {
      vectorSourceId = undefined
      roadSourceLayer = undefined
    }
  }

  const activeCells = new Map<string, CellEntry>()
  const seenBuildings = new Set<string>()
  const seenTrees = new Set<string>()
  const seenRoads = new Set<string>()
  const dummy = new THREE.Object3D()
  const tmpColor = new THREE.Color()

  let lastHarvestLon = Infinity
  let lastHarvestLat = Infinity
  let lastHarvestMs = 0
  let tilesDirty = true
  let lastLighting: RideLightingMode = isDark ? 'night' : 'day'

  // Only a newly loaded basemap tile brings new buildings; train markers update their own source
  // every frame and must not trigger a rescan.
  const onSourceData = (e: { sourceId?: string; tile?: unknown }) => {
    if (e.sourceId === vectorSourceId && e.tile) tilesDirty = true
  }
  if (map && typeof map.on === 'function') {
    map.on('sourcedata', onSourceData)
  }

  let pendingBuckets: {
    key: string
    gx: number
    gy: number
    buildings: { ring: GeoRing; props: Record<string, unknown>; cx: number; cy: number; dedupKey: string }[]
    parks: { ring: GeoRing; kind: string }[]
    roads: { coords: [number, number][]; halfWidth: number; dedupKey: string }[]
    commercialZones: GeoRing[]
  }[] = []

  const harvestFeatures = (leadLon: number, leadLat: number) => {
    if (!map || !vectorSourceId) return
    // Tilted views load tiles far past the visible city. Cells out there would be evicted the
    // moment they were built and then rebuilt forever, so they wait until the train comes closer.
    const lead = toCityXY(leadLon, leadLat)
    const reach = compact ? COMPACT_EVICT_RADIUS_M : EVICT_RADIUS_M
    const inReachByCell = new Map<string, boolean>()
    const isInReach = (gx: number, gy: number): boolean => {
      const key = `${gx}:${gy}`
      let inReach = inReachByCell.get(key)
      if (inReach === undefined) {
        const c = toCityXY((gx + 0.5) * CELL_DEG, (gy + 0.5) * CELL_DEG)
        inReach = (c.x - lead.x) ** 2 + (c.y - lead.y) ** 2 < reach * reach
        inReachByCell.set(key, inReach)
      }
      return inReach
    }
    let rawBuildings: GeoJSON.Feature[] = []
    let rawLanduse: GeoJSON.Feature[] = []
    let rawRoads: GeoJSON.Feature[] = []
    try {
      rawBuildings = map.querySourceFeatures(vectorSourceId, {
        sourceLayer: 'buildings',
      }) as unknown as GeoJSON.Feature[]
      rawLanduse = map.querySourceFeatures(vectorSourceId, {
        sourceLayer: 'landuse',
      }) as unknown as GeoJSON.Feature[]
      if (roadSourceLayer) {
        rawRoads = map.querySourceFeatures(vectorSourceId, {
          sourceLayer: roadSourceLayer,
        }) as unknown as GeoJSON.Feature[]
      }
    } catch {
      return
    }

    if (!rawBuildings.length && !rawLanduse.length && !rawRoads.length) return

    const commercialRings: GeoRing[] = []
    const parkBuckets = new Map<string, { ring: GeoRing; kind: string }[]>()

    for (const f of rawLanduse) {
      if (!f.geometry || (f.geometry.type !== 'Polygon' && f.geometry.type !== 'MultiPolygon')) {
        continue
      }
      const kind = String((f.properties as Record<string, unknown> | undefined)?.kind ?? '').toLowerCase()
      const polys: GeoRing[][] =
        f.geometry.type === 'Polygon'
          ? [f.geometry.coordinates as GeoRing[]]
          : (f.geometry.coordinates as GeoRing[][])

      for (const poly of polys) {
        const ring = poly[0]
        if (!ring || ring.length < 3) continue
        if (COMMERCIAL_LANDUSE_KINDS.has(kind)) {
          commercialRings.push(ring)
        } else if (GREEN_LANDUSE_KINDS.has(kind)) {
          const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length
          const cy = ring.reduce((s, p) => s + p[1], 0) / ring.length
          const gx = Math.floor(cx / CELL_DEG)
          const gy = Math.floor(cy / CELL_DEG)
          if (!isInReach(gx, gy)) continue
          const key = `${gx}:${gy}`
          let list = parkBuckets.get(key)
          if (!list) parkBuckets.set(key, (list = []))
          list.push({ ring, kind })
        }
      }
    }

    const buildingBuckets = new Map<
      string,
      {
        gx: number
        gy: number
        buildings: { ring: GeoRing; props: Record<string, unknown>; cx: number; cy: number; dedupKey: string }[]
      }
    >()

    for (const f of rawBuildings) {
      if (!f.geometry || (f.geometry.type !== 'Polygon' && f.geometry.type !== 'MultiPolygon')) {
        continue
      }
      const props = (f.properties ?? {}) as Record<string, unknown>
      if (props.kind === 'address') continue
      const polys: GeoRing[][] =
        f.geometry.type === 'Polygon'
          ? [f.geometry.coordinates as GeoRing[]]
          : (f.geometry.coordinates as GeoRing[][])

      for (const poly of polys) {
        const ring = poly[0]
        if (!ring || ring.length < 3) continue
        let cx = 0
        let cy = 0
        for (const p of ring) {
          cx += p[0]
          cy += p[1]
        }
        cx /= ring.length
        cy /= ring.length

        const gx = Math.floor(cx / CELL_DEG)
        const gy = Math.floor(cy / CELL_DEG)
        if (!isInReach(gx, gy)) continue
        const dedupKey = `${Math.round(cx * 120_000)}:${Math.round(cy * 120_000)}`
        if (seenBuildings.has(dedupKey)) continue
        seenBuildings.add(dedupKey)

        const cellKey = `${gx}:${gy}`

        let bucket = buildingBuckets.get(cellKey)
        if (!bucket) {
          bucket = { gx, gy, buildings: [] }
          buildingBuckets.set(cellKey, bucket)
        }
        bucket.buildings.push({ ring, props, cx, cy, dedupKey })
      }
    }

    const roadBuckets = new Map<
      string,
      { coords: [number, number][]; halfWidth: number; dedupKey: string }[]
    >()
    for (const f of rawRoads) {
      if (!f.geometry || (f.geometry.type !== 'LineString' && f.geometry.type !== 'MultiLineString')) {
        continue
      }
      const props = (f.properties ?? {}) as Record<string, unknown>
      if (props.is_tunnel || props.brunnel === 'tunnel') continue
      const kind = String(props.kind ?? props.class ?? '').toLowerCase()
      const kindDetail = String(props.kind_detail ?? props.subclass ?? '').toLowerCase()
      if (
        kind === 'path' ||
        kind === 'footway' ||
        kind === 'cycleway' ||
        kind === 'steps' ||
        kind === 'rail'
      ) {
        continue
      }
      const halfWidth =
        kind === 'highway' || kindDetail === 'motorway' || kindDetail === 'trunk'
          ? 6.2
          : kind === 'major_road' || kindDetail === 'primary'
            ? 5.2
            : kind === 'medium_road' || kindDetail === 'secondary' || kindDetail === 'tertiary'
              ? 4.0
              : 2.8
      const lines: [number, number][][] =
        f.geometry.type === 'LineString'
          ? [f.geometry.coordinates as [number, number][]]
          : (f.geometry.coordinates as [number, number][][])
      for (const line of lines) {
        if (line.length < 2) continue
        const mid = line[Math.floor(line.length / 2)]!
        const gx = Math.floor(mid[0] / CELL_DEG)
        const gy = Math.floor(mid[1] / CELL_DEG)
        if (!isInReach(gx, gy)) continue
        const dedupKey = `${Math.round(mid[0] * 60_000)}:${Math.round(mid[1] * 60_000)}:${line.length}`
        if (seenRoads.has(dedupKey)) continue
        seenRoads.add(dedupKey)
        const key = `${gx}:${gy}`
        let list = roadBuckets.get(key)
        if (!list) roadBuckets.set(key, (list = []))
        list.push({ coords: line, halfWidth, dedupKey })
      }
    }

    const allKeys = new Set<string>([
      ...buildingBuckets.keys(),
      ...parkBuckets.keys(),
      ...roadBuckets.keys(),
    ])
    for (const cellKey of allKeys) {
      const b = buildingBuckets.get(cellKey)
      const p = parkBuckets.get(cellKey) ?? []
      const r = roadBuckets.get(cellKey) ?? []
      if (
        (!b || b.buildings.length === 0) &&
        r.length === 0 &&
        (activeCells.has(cellKey) || p.length === 0)
      ) {
        continue
      }
      const existingPending = pendingBuckets.find((item) => item.key === cellKey)
      if (existingPending) {
        if (b?.buildings.length) existingPending.buildings.push(...b.buildings)
        if (p.length && !activeCells.has(cellKey)) existingPending.parks.push(...p)
        if (r.length) existingPending.roads.push(...r)
        continue
      }
      const [gxStr, gyStr] = cellKey.split(':')
      const gx = b?.gx ?? Number(gxStr)
      const gy = b?.gy ?? Number(gyStr)
      pendingBuckets.push({
        key: cellKey,
        gx,
        gy,
        buildings: b?.buildings ?? [],
        parks: activeCells.has(cellKey) ? [] : p,
        roads: r,
        commercialZones: commercialRings,
      })
    }
  }

  const buildCell = (bucket: (typeof pendingBuckets)[number]): CellEntry | null => {
    const centerLon = (bucket.gx + 0.5) * CELL_DEG
    const centerLat = (bucket.gy + 0.5) * CELL_DEG
    const anchor = MercatorCoordinate.fromLngLat([centerLon, centerLat])
    const metres = anchor.meterInMercatorCoordinateUnits()
    const toCellLocal = (lon: number, lat: number): LocalPoint => {
      const m = MercatorCoordinate.fromLngLat([lon, lat])
      return { x: (m.x - anchor.x) / metres, y: (anchor.y - m.y) / metres }
    }

    const positions: number[] = []
    const normals: number[] = []
    const colors: number[] = []
    const rooms: number[] = []
    const indices: number[] = []
    const cellGeometries: THREE.BufferGeometry[] = []
    const cellDedupKeys: string[] = []
    const cellTreeKeys: string[] = []
    const cellRoadKeys: string[] = []

    const pushFace = (
      colHex: number,
      a: [number, number, number],
      b: [number, number, number],
      c: [number, number, number],
      d: [number, number, number] | undefined,
      shade: number,
      roomMeta?: [number, number, number, number],
    ) => {
      tmpColor.setHex(colHex)
      const r = tmpColor.r * shade
      const g = tmpColor.g * shade
      const bl = tmpColor.b * shade
      const ux = b[0] - a[0]
      const uy = b[1] - a[1]
      const uz = b[2] - a[2]
      const vx = c[0] - a[0]
      const vy = c[1] - a[1]
      const vz = c[2] - a[2]
      let nx = uy * vz - uz * vy
      let ny = uz * vx - ux * vz
      let nz = ux * vy - uy * vx
      const nLen = Math.hypot(nx, ny, nz) || 1
      nx /= nLen
      ny /= nLen
      nz /= nLen

      const base = positions.length / 3
      positions.push(...a, ...b, ...c)
      normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz)
      colors.push(r, g, bl, r, g, bl, r, g, bl)
      if (roomMeta) {
        const [uMax, vMin, vMax, seedV] = roomMeta
        rooms.push(0, vMin, seedV, uMax, vMin, seedV, uMax, vMax, seedV)
      } else {
        rooms.push(0, 0, 0, 0, 0, 0, 0, 0, 0)
      }
      indices.push(base, base + 1, base + 2)

      if (d) {
        positions.push(...d)
        normals.push(nx, ny, nz)
        colors.push(r, g, bl)
        if (roomMeta) {
          const [, , vMax, seedV] = roomMeta
          rooms.push(0, vMax, seedV)
        } else {
          rooms.push(0, 0, 0)
        }
        indices.push(base, base + 2, base + 3)
      }
    }

    const maxBuildingsPerCell = compact ? 52 : 95
    let builtCount = 0

    for (const b of bucket.buildings) {
      cellDedupKeys.push(b.dedupKey)
      if (builtCount >= maxBuildingsPerCell) continue
      const rawLocal = b.ring.map(([lon, lat]) => toCellLocal(lon, lat))
      if (
        rawLocal.length > 2 &&
        Math.hypot(
          rawLocal[0]!.x - rawLocal[rawLocal.length - 1]!.x,
          rawLocal[0]!.y - rawLocal[rawLocal.length - 1]!.y,
        ) < 0.05
      ) {
        rawLocal.pop()
      }
      if (rawLocal.length < 3 || rawLocal.length > 48) continue

      const signedArea = polygonAreaSigned(rawLocal)
      const areaM2 = Math.abs(signedArea)
      if (areaM2 < 18 || areaM2 > 28_000) continue
      const pts = signedArea < 0 ? [...rawLocal].reverse() : rawLocal

      // Check track & station corridor clearance across centroid, vertices, and edge midpoints
      // so no building or OSM station-footprint polygon ever overlaps tracks/stations or blocks Chase/Orbit.
      const cityCentroid = toCityXY(b.cx, b.cy)
      const clearCenter = clearanceToTrack(cityCentroid.x, cityCentroid.y)
      if (clearCenter.dist < (clearCenter.nearStation ? 26 : clearCenter.minClear)) continue

      let minClearDist = clearCenter.dist
      let nearStation = clearCenter.nearStation
      const cityPts = b.ring.map(([lon, lat]) => toCityXY(lon, lat))
      let overlapsCorridor = false
      for (let i = 0; i < cityPts.length && !overlapsCorridor; i++) {
        const p0 = cityPts[i]!
        const p1 = cityPts[(i + 1) % cityPts.length]!
        const edgeLen = Math.hypot(p1.x - p0.x, p1.y - p0.y)
        const steps = Math.max(1, Math.ceil(edgeLen / 8))
        for (let s = 0; s < steps; s++) {
          const t = s / steps
          const c = clearanceToTrack(p0.x + (p1.x - p0.x) * t, p0.y + (p1.y - p0.y) * t)
          if (c.dist < minClearDist) minClearDist = c.dist
          if (c.nearStation) nearStation = true
          if (c.dist < (c.nearStation ? 26 : c.minClear)) {
            overlapsCorridor = true
            break
          }
        }
      }
      if (overlapsCorridor) continue

      const rawH =
        typeof b.props.height === 'number'
          ? b.props.height
          : typeof b.props.render_height === 'number'
            ? b.props.render_height
            : undefined
      const baseZ =
        typeof b.props.min_height === 'number'
          ? Math.max(0, b.props.min_height)
          : typeof b.props.render_min_height === 'number'
            ? Math.max(0, b.props.render_min_height)
            : 0
      // Skip elevated OSM station-concourse / footbridge parts close to the track
      if (baseZ > 0 && minClearDist < 34) continue

      let inCommercialZone = false
      for (const zone of bucket.commercialZones) {
        if (pointInRing(b.cx, b.cy, zone)) {
          inCommercialZone = true
          break
        }
      }

      const seedVal = Math.floor(Math.abs(b.cx * 1e5) * 13 + Math.abs(b.cy * 1e5) * 29)
      const info = classifyBengaluruBuilding({
        kind: typeof b.props.kind === 'string' ? b.props.kind : undefined,
        kindDetail: typeof b.props.kind_detail === 'string' ? b.props.kind_detail : undefined,
        heightProp: rawH,
        areaM2,
        inCommercialZone,
        seedVal,
      })

      // Keep structures near the corridor stepped down so Chase/Orbit cameras always see the train clearly
      let h = info.heightMeters
      if (minClearDist < 48 || nearStation) {
        h = Math.min(
          h,
          corridor?.heightLimit(minClearDist) ?? Math.max(6.5, (minClearDist - 15.5) * 0.7),
        )
      }
      // Micro-offset per building avoids coplanar roof Z-fighting on adjacent OSM building parts
      const topZ = baseZ + h + (seedVal % 9) * 0.04
      if (topZ <= baseZ + 1.5) continue

      const outline = pts.map((p) => new THREE.Vector2(p.x, p.y))
      const tris = THREE.ShapeUtils.triangulateShape(outline, [])
      for (const [i0, i1, i2] of tris) {
        const p0 = pts[i0]!
        const p1 = pts[i1]!
        const p2 = pts[i2]!
        pushFace(info.roofColor, [p0.x, p0.y, topZ], [p1.x, p1.y, topZ], [p2.x, p2.y, topZ], undefined, 1.04)
      }

      const rng = hashSeed(seedVal + 71)
      const facadeSeed = (info.isCommercial ? 0.72 : 0.12) + rng() * 0.25
      const floors = Math.max(1, Math.round(h / 3.2))

      for (let i = 0; i < pts.length; i++) {
        const p0 = pts[i]!
        const p1 = pts[(i + 1) % pts.length]!
        const edgeLen = Math.hypot(p1.x - p0.x, p1.y - p0.y)
        if (edgeLen < 0.4) continue
        const nx = (p1.y - p0.y) / edgeLen
        const ny = (p0.x - p1.x) / edgeLen
        const shade = 0.78 + 0.2 * (-nx * 0.65 + ny * 0.55)
        const roomCount = Math.max(1, Math.round(edgeLen / 3.1))
        pushFace(
          info.wallColor,
          [p0.x, p0.y, baseZ],
          [p1.x, p1.y, baseZ],
          [p1.x, p1.y, topZ],
          [p0.x, p0.y, topZ],
          shade,
          edgeLen >= 2.2 ? [roomCount, 0.05, floors, facadeSeed] : undefined,
        )
      }

      // Subtle rooftop penthouse/water-tank silhouette on larger buildings
      if (!compact && areaM2 > 95 && h > 9 && rng() < 0.52) {
        const cxLocal = pts.reduce((s, p) => s + p.x, 0) / pts.length
        const cyLocal = pts.reduce((s, p) => s + p.y, 0) / pts.length
        const pw = info.isCommercial ? 3.2 : 1.6
        const ph = info.isCommercial ? 2.1 : 1.4
        const hw = pw * 0.5
        const z0 = topZ
        const z1 = topZ + ph
        const cCol = info.isCommercial ? 0x62707c : 0x5c646b
        pushFace(cCol, [cxLocal - hw, cyLocal - hw, z1], [cxLocal + hw, cyLocal - hw, z1], [cxLocal + hw, cyLocal + hw, z1], [cxLocal - hw, cyLocal + hw, z1], 1.0)
        pushFace(cCol, [cxLocal - hw, cyLocal - hw, z0], [cxLocal + hw, cyLocal - hw, z0], [cxLocal + hw, cyLocal - hw, z1], [cxLocal - hw, cyLocal - hw, z1], 0.86)
        pushFace(cCol, [cxLocal + hw, cyLocal - hw, z0], [cxLocal + hw, cyLocal + hw, z0], [cxLocal + hw, cyLocal + hw, z1], [cxLocal + hw, cyLocal - hw, z1], 0.82)
        pushFace(cCol, [cxLocal + hw, cyLocal + hw, z0], [cxLocal - hw, cyLocal + hw, z0], [cxLocal - hw, cyLocal + hw, z1], [cxLocal + hw, cyLocal + hw, z1], 0.9)
        pushFace(cCol, [cxLocal - hw, cyLocal + hw, z0], [cxLocal - hw, cyLocal - hw, z0], [cxLocal - hw, cyLocal - hw, z1], [cxLocal - hw, cyLocal + hw, z1], 0.88)
      }

      builtCount++
    }

    // Scatter instanced Bengaluru park trees inside verified landuse green polygons
    const treePlacements: { x: number; y: number; scale: number; yaw: number; tone: number }[] = []
    const maxTreesPerCell = compact ? 22 : 42
    const parkPos: number[] = []
    const parkNorm: number[] = []
    const parkIdx: number[] = []

    for (const park of bucket.parks) {
      if (treePlacements.length >= maxTreesPerCell) break
      const ring = park.ring
      let minLon = Infinity
      let maxLon = -Infinity
      let minLat = Infinity
      let maxLat = -Infinity
      for (const [lon, lat] of ring) {
        if (lon < minLon) minLon = lon
        if (lon > maxLon) maxLon = lon
        if (lat < minLat) minLat = lat
        if (lat > maxLat) maxLat = lat
      }
      const localRing = ring.map(([lon, lat]) => toCellLocal(lon, lat))
      if (
        localRing.length > 2 &&
        Math.hypot(
          localRing[0]!.x - localRing[localRing.length - 1]!.x,
          localRing[0]!.y - localRing[localRing.length - 1]!.y,
        ) < 0.05
      ) {
        localRing.pop()
      }
      if (localRing.length >= 3 && localRing.length <= 64) {
        const area = Math.abs(polygonAreaSigned(localRing))
        if (area > 80 && area < 80_000) {
          const ordered = polygonAreaSigned(localRing) < 0 ? [...localRing].reverse() : localRing
          const tris = THREE.ShapeUtils.triangulateShape(
            ordered.map((p) => new THREE.Vector2(p.x, p.y)),
            [],
          )
          const pBase = parkPos.length / 3
          for (const p of ordered) {
            parkPos.push(p.x, p.y, 0.03)
            parkNorm.push(0, 0, 1)
          }
          for (const [a, b, c] of tris) {
            parkIdx.push(pBase + a, pBase + b, pBase + c)
          }
        }
      }

      const stepDeg = compact ? 0.00024 : 0.00018
      for (let lon = minLon + stepDeg * 0.5; lon < maxLon; lon += stepDeg) {
        for (let lat = minLat + stepDeg * 0.5; lat < maxLat; lat += stepDeg) {
          if (treePlacements.length >= maxTreesPerCell) break
          const rng = hashSeed(Math.floor(lon * 1e5) * 4999 + Math.floor(lat * 1e5) * 7919)
          const jLon = lon + (rng() - 0.5) * stepDeg * 0.7
          const jLat = lat + (rng() - 0.5) * stepDeg * 0.7
          if (!pointInRing(jLon, jLat, ring)) continue

          const tKey = `${Math.round(jLon * 60_000)}:${Math.round(jLat * 60_000)}`
          if (seenTrees.has(tKey)) continue
          seenTrees.add(tKey)
          cellTreeKeys.push(tKey)

          const cityPt = toCityXY(jLon, jLat)
          const clear = clearanceToTrack(cityPt.x, cityPt.y)
          if (clear.dist < (corridor?.treeClearMeters ?? 16)) continue

          const localPt = toCellLocal(jLon, jLat)
          treePlacements.push({
            x: localPt.x,
            y: localPt.y,
            scale: 0.72 + rng() * 0.65,
            yaw: rng() * Math.PI * 2,
            tone: 0.78 + rng() * 0.36,
          })
        }
      }
    }

    // Extrude surrounding ground-level OSM roads in 3D at z = 0.018m with dashed lane centerline on major roads
    const roadPos: number[] = []
    const roadNorm: number[] = []
    const roadIdx: number[] = []
    const markPos: number[] = []
    const markNorm: number[] = []
    const markIdx: number[] = []
    for (const rd of bucket.roads) {
      cellRoadKeys.push(rd.dedupKey)
      const localPts = rd.coords.map(([lon, lat]) => toCellLocal(lon, lat))
      if (localPts.length < 2) continue
      const baseVertex = roadPos.length / 3
      const drawCenterMark = rd.halfWidth >= 3.8
      const markBase = markPos.length / 3
      for (let i = 0; i < localPts.length; i++) {
        const prev = localPts[Math.max(0, i - 1)]!
        const next = localPts[Math.min(localPts.length - 1, i + 1)]!
        const dx = next.x - prev.x
        const dy = next.y - prev.y
        const len = Math.hypot(dx, dy) || 1
        const nx = dy / len
        const ny = -dx / len
        const p = localPts[i]!
        roadPos.push(
          p.x - nx * rd.halfWidth,
          p.y - ny * rd.halfWidth,
          0.018,
          p.x + nx * rd.halfWidth,
          p.y + ny * rd.halfWidth,
          0.018,
        )
        roadNorm.push(0, 0, 1, 0, 0, 1)
        if (i > 0) {
          const b = baseVertex + (i - 1) * 2
          roadIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2)
        }
        if (drawCenterMark) {
          markPos.push(
            p.x - nx * 0.11,
            p.y - ny * 0.11,
            0.024,
            p.x + nx * 0.11,
            p.y + ny * 0.11,
            0.024,
          )
          markNorm.push(0, 0, 1, 0, 0, 1)
          if (i > 0) {
            const mb = markBase + (i - 1) * 2
            markIdx.push(mb, mb + 1, mb + 2, mb + 1, mb + 3, mb + 2)
          }
        }
      }
    }

    if (
      indices.length === 0 &&
      treePlacements.length === 0 &&
      parkIdx.length === 0 &&
      roadIdx.length === 0
    ) {
      return null
    }

    const cellGroup = new THREE.Group()
    // Parks and roads are painted like the basemap: first and without depth, so they can never
    // cover the metro cuttings and tunnels that pass below them.
    const addGroundDecal = (geo: THREE.BufferGeometry, mat: THREE.Material, layer: number) => {
      const decal = new THREE.Mesh(geo, mat)
      decal.renderOrder = -20 + layer
      cellGroup.add(decal)
    }

    if (roadIdx.length > 0) {
      const roadGeo = new THREE.BufferGeometry()
      roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadPos, 3))
      roadGeo.setAttribute('normal', new THREE.Float32BufferAttribute(roadNorm, 3))
      roadGeo.setIndex(roadIdx)
      roadGeo.computeBoundingSphere()
      cellGeometries.push(roadGeo)
      addGroundDecal(roadGeo, envRoadMat, 1)
    }
    if (markIdx.length > 0) {
      const markGeo = new THREE.BufferGeometry()
      markGeo.setAttribute('position', new THREE.Float32BufferAttribute(markPos, 3))
      markGeo.setAttribute('normal', new THREE.Float32BufferAttribute(markNorm, 3))
      markGeo.setIndex(markIdx)
      markGeo.computeBoundingSphere()
      cellGeometries.push(markGeo)
      addGroundDecal(markGeo, envRoadMarkMat, 2)
    }

    if (indices.length > 0) {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      geo.setAttribute('rooms', new THREE.Float32BufferAttribute(rooms, 3))
      geo.setIndex(indices)
      geo.computeBoundingSphere()
      cellGeometries.push(geo)
      cellGroup.add(new THREE.Mesh(geo, facadeMat))
    }

    if (parkIdx.length > 0) {
      const parkGeo = new THREE.BufferGeometry()
      parkGeo.setAttribute('position', new THREE.Float32BufferAttribute(parkPos, 3))
      parkGeo.setAttribute('normal', new THREE.Float32BufferAttribute(parkNorm, 3))
      parkGeo.setIndex(parkIdx)
      parkGeo.computeBoundingSphere()
      cellGeometries.push(parkGeo)
      addGroundDecal(parkGeo, parkPadMat, 0)
    }

    if (treePlacements.length > 0) {
      const canopies = new THREE.InstancedMesh(treeCanopyGeo, treeCanopyMat, treePlacements.length)
      const trunks = new THREE.InstancedMesh(treeTrunkGeo, treeTrunkMat, treePlacements.length)
      for (let i = 0; i < treePlacements.length; i++) {
        const t = treePlacements[i]!
        dummy.position.set(t.x, t.y, 0)
        dummy.rotation.set(0, 0, t.yaw)
        dummy.scale.setScalar(t.scale)
        dummy.updateMatrix()
        canopies.setMatrixAt(i, dummy.matrix)
        trunks.setMatrixAt(i, dummy.matrix)
        tmpColor.setRGB(t.tone, t.tone, t.tone)
        canopies.setColorAt(i, tmpColor)
      }
      canopies.instanceMatrix.needsUpdate = true
      if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true
      trunks.instanceMatrix.needsUpdate = true
      canopies.computeBoundingSphere()
      trunks.computeBoundingSphere()
      cellGroup.add(trunks, canopies)
    }

    const cityCenter = toCityXY(centerLon, centerLat)
    envGroup.add(cellGroup)
    return {
      key: bucket.key,
      group: cellGroup,
      anchor,
      metres,
      centerLon,
      centerLat,
      geometries: cellGeometries,
      dedupKeys: cellDedupKeys,
      treeKeys: cellTreeKeys,
      roadKeys: cellRoadKeys,
      centerX: cityCenter.x,
      centerY: cityCenter.y,
    }
  }

  const applyLighting = (mode: RideLightingMode) => {
    if (mode === 'day') {
      facadeUniforms.afterDark.value = 0.0
      facadeUniforms.ambientLift.value = 0.0
      treeCanopyMat.color.setHex(0x457d47)
      treeTrunkMat.color.setHex(0x5c4a3a)
      parkPadMat.color.setHex(0xcbe0c2)
      envRoadMat.color.setHex(0x56606b)
      envRoadMarkMat.color.setHex(0xb2b8be)
    } else if (mode === 'sunset') {
      facadeUniforms.afterDark.value = 0.48
      facadeUniforms.ambientLift.value = 0.08
      treeCanopyMat.color.setHex(0x375f39)
      treeTrunkMat.color.setHex(0x493b30)
      parkPadMat.color.setHex(0x8ea07f)
      envRoadMat.color.setHex(0x454d58)
      envRoadMarkMat.color.setHex(0x969495)
    } else {
      facadeUniforms.afterDark.value = 1.0
      facadeUniforms.ambientLift.value = 0.14
      treeCanopyMat.color.setHex(0x1e3829)
      treeTrunkMat.color.setHex(0x2d2620)
      parkPadMat.color.setHex(0x152721)
      envRoadMat.color.setHex(0x263442)
      envRoadMarkMat.color.setHex(0x4a5866)
    }
  }
  applyLighting(lastLighting)

  return {
    group: envGroup,
    update(frameOrigin, frameMetres, leadLon, leadLat, lighting) {
      if (lighting !== lastLighting) {
        lastLighting = lighting
        applyLighting(lighting)
      }

      // Re-harvest vector tiles incrementally when tiles load or train moves > ~140m
      const nowMs = performance.now()
      const movedDeg = Math.hypot(leadLon - lastHarvestLon, leadLat - lastHarvestLat)
      if (movedDeg > 0.0013 || (tilesDirty && nowMs - lastHarvestMs > 400)) {
        lastHarvestLon = leadLon
        lastHarvestLat = leadLat
        lastHarvestMs = nowMs
        tilesDirty = false
        harvestFeatures(leadLon, leadLat)
      }

      // Budgeted incremental cell construction (prioritizing cells nearest to the train)
      if (pendingBuckets.length > 0) {
        pendingBuckets.sort((a, b) => {
          const da = ((a.gx + 0.5) * CELL_DEG - leadLon) ** 2 + ((a.gy + 0.5) * CELL_DEG - leadLat) ** 2
          const db = ((b.gx + 0.5) * CELL_DEG - leadLon) ** 2 + ((b.gy + 0.5) * CELL_DEG - leadLat) ** 2
          return da - db
        })
        // Budget time, not cells: a dense block costs many times more than a sparse one
        const buildUntilMs = performance.now() + (compact ? 3 : 5)
        do {
          const next = pendingBuckets.shift()!
          const existing = activeCells.get(next.key)
          const chunk = buildCell(next)
          if (chunk) {
            if (existing) {
              envGroup.remove(chunk.group)
              for (const child of [...chunk.group.children]) {
                existing.group.add(child)
              }
              existing.geometries.push(...chunk.geometries)
              existing.dedupKeys.push(...chunk.dedupKeys)
              existing.treeKeys.push(...chunk.treeKeys)
              existing.roadKeys.push(...chunk.roadKeys)
            } else {
              activeCells.set(next.key, chunk)
            }
          }
        } while (pendingBuckets.length > 0 && performance.now() < buildUntilMs)
      }

      const leadCity = toCityXY(leadLon, leadLat)
      const visRadius = compact ? COMPACT_MAX_VISIBLE_RADIUS_M : MAX_VISIBLE_RADIUS_M
      const evictRadius = compact ? COMPACT_EVICT_RADIUS_M : EVICT_RADIUS_M
      const maxVisSq = visRadius * visRadius
      const evictSq = evictRadius * evictRadius

      for (const [key, cell] of activeCells) {
        const dx = cell.centerX - leadCity.x
        const dy = cell.centerY - leadCity.y
        const distSq = dx * dx + dy * dy
        if (distSq > evictSq) {
          envGroup.remove(cell.group)
          for (const g of cell.geometries) g.dispose()
          cell.group.traverse((obj) => {
            if (obj instanceof THREE.InstancedMesh) obj.dispose()
          })
          for (const dk of cell.dedupKeys) seenBuildings.delete(dk)
          for (const tk of cell.treeKeys) seenTrees.delete(tk)
          for (const rk of cell.roadKeys) seenRoads.delete(rk)
          activeCells.delete(key)
          continue
        }
        const visible = distSq <= maxVisSq
        cell.group.visible = visible
        if (visible) {
          cell.group.position.set(
            (cell.anchor.x - frameOrigin.x) / frameMetres,
            (frameOrigin.y - cell.anchor.y) / frameMetres,
            0,
          )
          cell.group.scale.setScalar(cell.metres / frameMetres)
        }
      }
    },
    dispose() {
      if (map && typeof map.off === 'function') {
        map.off('sourcedata', onSourceData)
      }
      for (const cell of activeCells.values()) {
        for (const g of cell.geometries) g.dispose()
        cell.group.traverse((obj) => {
          if (obj instanceof THREE.InstancedMesh) obj.dispose()
        })
      }
      activeCells.clear()
      pendingBuckets = []
      seenBuildings.clear()
      seenTrees.clear()
      seenRoads.clear()
      envGroup.clear()
    },
  }
}
