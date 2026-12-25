import * as THREE from 'three'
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
