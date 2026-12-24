import { decodePolyline } from '../../core/polyline.ts'
import type { MetroLine, MetroShapesMap } from './metro.types.ts'

export type LocalTrackPoint = { x: number; y: number }

export type MetroTrackDirection = '0' | '1'

export type MetroTrackRole = 'go' | 'return'

export type MetroDirectionalTrackGeometry = {
  id: string
  lineId: string
  direction: MetroTrackDirection
  role: MetroTrackRole
  /** Signed lateral offset from canonical GO centerline (+ right, - left). */
  offsetMeters: number
  /** Ordered [lon, lat] coordinates following the track's travel direction. */
  coords: [number, number][]
}

export type MetroDoubleTrackPair = {
  lineId: string
  /** Cleaned Z-shape-free corridor centerline ordered in GO direction (A -> B). */
  centerlineCoords: [number, number][]
  /** GO track (direction '0', A -> B, left-hand running: -halfSpacing from centerline). */
  goTrack: MetroDirectionalTrackGeometry
  /** RETURN track (direction '1', B -> A, left-hand running: +halfSpacing from GO centerline). */
  returnTrack: MetroDirectionalTrackGeometry
  /** Center-to-center track separation in meters. */
  spacingMeters: number
  /** True when GO and RETURN GTFS shapes represent the same physical centerline. */
  usesSharedCenterline: boolean
}

/** Standard gauge rail offset from a track's centerline (1.435m / 2). */
export const METRO_RAIL_HALF_GAUGE_METERS = 0.72

/** Center-to-center separation between parallel GO and RETURN tracks (Namma Metro viaduct standard). */
export const METRO_DOUBLE_TRACK_SPACING_METERS = 4.2

/** Half of center-to-center spacing (each directional track offsets ±2.1m from corridor centerline). */
export const METRO_TRACK_HALF_SPACING_METERS = METRO_DOUBLE_TRACK_SPACING_METERS / 2

/** Half width of the elevated double-track viaduct deck (8.6m total deck width). */
export const METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS = 4.3

/** Outer 750V DC third-rail offset relative to each track's centerline. */
export const METRO_THIRD_RAIL_OFFSET_METERS = 1.16

/** Lateral offset range for side platforms serving GO (-1) and RETURN (+1) outer edges. */
export const METRO_PLATFORM_INNER_OFFSET_METERS = 3.95
export const METRO_PLATFORM_OUTER_OFFSET_METERS = 8.25

/**
 * Signed lateral offset from the canonical GO (direction '0') centerline.
 * Indian metro (Namma Metro) uses left-hand running:
 * - GO (dir '0', A -> B): -2.1m (left side when facing A -> B)
 * - RETURN (dir '1', B -> A): +2.1m relative to GO centerline (= left side when facing B -> A)
 */
export function getCanonicalTrackOffsetMeters(direction: string): number {
  return direction === '1'
    ? METRO_TRACK_HALF_SPACING_METERS
    : -METRO_TRACK_HALF_SPACING_METERS
}

/**
 * Signed lateral offset relative to a polyline already oriented in its own direction of travel.
 * Always left-hand running (-2.1m) for both GO and RETURN.
 */
export function getTravelRelativeTrackOffsetMeters(): number {
  return -METRO_TRACK_HALF_SPACING_METERS
}

function getMetersPerDegree(refLat: number): { mLon: number; mLat: number } {
  const mLat = 111_320
  const mLon = mLat * Math.cos((refLat * Math.PI) / 180)
  return { mLon, mLat }
}

export function geoToLocalPoints(
  coords: readonly [number, number][],
  refCoord: readonly [number, number] = coords[0] ?? [77.5946, 12.9716],
): LocalTrackPoint[] {
  const { mLon, mLat } = getMetersPerDegree(refCoord[1])
  return coords.map(([lon, lat]) => ({
    x: (lon - refCoord[0]) * mLon,
    y: (lat - refCoord[1]) * mLat,
  }))
}

export function localPointsToGeo(
  points: readonly LocalTrackPoint[],
  refCoord: readonly [number, number],
): [number, number][] {
  const { mLon, mLat } = getMetersPerDegree(refCoord[1])
  return points.map((p) => [refCoord[0] + p.x / mLon, refCoord[1] + p.y / mLat])
}

function turnAngleCos(a: LocalTrackPoint, b: LocalTrackPoint, c: LocalTrackPoint): number {
  const d1 = Math.hypot(b.x - a.x, b.y - a.y)
  const d2 = Math.hypot(c.x - b.x, c.y - b.y)
  if (d1 < 1e-6 || d2 < 1e-6) return 1
  return Math.max(
    -1,
    Math.min(1, ((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) / (d1 * d2)),
  )
}

function distPointToSegment(
  p: LocalTrackPoint,
  a: LocalTrackPoint,
  b: LocalTrackPoint,
): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq))
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t))
}

/**
 * Removes near-duplicate vertices, terminal station-pin stubs, and Z-shaped GTFS
 * station-pin detours/hairpins while preserving real corridor curves.
 */
export function removeMetroStationPinArtifacts(
  rawPoints: readonly LocalTrackPoint[],
): LocalTrackPoint[] {
  if (rawPoints.length < 3) return rawPoints.map((p) => ({ x: p.x, y: p.y }))

  // Pass 1: drop consecutive near-identical vertices
  let pts: LocalTrackPoint[] = [{ x: rawPoints[0]!.x, y: rawPoints[0]!.y }]
  for (let i = 1; i < rawPoints.length; i++) {
    const prev = pts[pts.length - 1]!
    const curr = rawPoints[i]!
    if (Math.hypot(curr.x - prev.x, curr.y - prev.y) >= 0.25) {
      pts.push({ x: curr.x, y: curr.y })
    }
  }
  if (pts.length < 3) return pts

  // Pass 2: iteratively collapse terminal pin stubs, hairpins, and lateral/backward Z-jogs.
  // In upstream BMRCL GTFS shapes, station stop pins sit 2-15m beside true corridor vertices,
  // producing short segments (<= 22m) flanked by sharp bends (> ~30-35°).
  const SHORT_EDGE_METERS = 22
  const PIN_BEND_COS = 0.866 // ~30°
  const HAIRPIN_DOT = -0.35 // ~110°

  for (let pass = 0; pass < 6; pass++) {
    let changed = false

    // Collapse terminal start stub: p[0] -> p[1] -> p[2] where p[0]..p[1] is a short kinked stub
    if (pts.length >= 3) {
      const dStart = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y)
      if (dStart < SHORT_EDGE_METERS && turnAngleCos(pts[0]!, pts[1]!, pts[2]!) < PIN_BEND_COS) {
        pts.splice(1, 1)
        changed = true
      }
    }

    // Collapse terminal end stub: p[n-3] -> p[n-2] -> p[n-1]
    if (pts.length >= 3) {
      const n = pts.length
      const dEnd = Math.hypot(pts[n - 1]!.x - pts[n - 2]!.x, pts[n - 1]!.y - pts[n - 2]!.y)
      if (
        dEnd < SHORT_EDGE_METERS &&
        turnAngleCos(pts[n - 3]!, pts[n - 2]!, pts[n - 1]!) < PIN_BEND_COS
      ) {
        pts.splice(n - 2, 1)
        changed = true
      }
    }

    if (pts.length < 4) {
      if (!changed) break
      continue
    }

    const next: LocalTrackPoint[] = [pts[0]!]
    let i = 1
    while (i < pts.length - 1) {
      const prev = next[next.length - 1]!
      const curr = pts[i]!

      // Check for a contiguous cluster of short edges (<= 22m) representing a station-pin detour
      let endIdx = i
      while (endIdx < pts.length - 2) {
        const edgeLen = Math.hypot(
          pts[endIdx + 1]!.x - pts[endIdx]!.x,
          pts[endIdx + 1]!.y - pts[endIdx]!.y,
        )
        if (edgeLen <= SHORT_EDGE_METERS) endIdx++
        else break
      }

      if (endIdx > i && endIdx - i <= 4) {
        const after = pts[endIdx + 1]!
        let maxDev = 0
        let hasSharpBend = false
        for (let k = i; k <= endIdx; k++) {
          const pLeft = k === i ? prev : pts[k - 1]!
          const pRight = k === endIdx ? after : pts[k + 1]!
          if (turnAngleCos(pLeft, pts[k]!, pRight) < PIN_BEND_COS) {
            hasSharpBend = true
          }
          const dev = distPointToSegment(pts[k]!, prev, after)
          if (dev > maxDev) maxDev = dev
        }

        // Collapse the Z-jog / hairpin cluster into a single midpoint only when it stays
        // close to the corridor (preserving legitimate wide curves while removing pin spurs).
        if (hasSharpBend && maxDev <= 18) {
          let sx = 0
          let sy = 0
          const count = endIdx - i + 1
          for (let k = i; k <= endIdx; k++) {
            sx += pts[k]!.x
            sy += pts[k]!.y
          }
          const mid: LocalTrackPoint = { x: sx / count, y: sy / count }
          // If the midpoint itself is essentially collinear with prev -> after (< 0.8m offset),
          // drop it entirely so the straight corridor stays arrow-straight with zero bend!
          if (distPointToSegment(mid, prev, after) > 0.8) {
            next.push(mid)
          }
          i = endIdx + 1
          changed = true
          continue
        }
      }

      // Single-vertex hairpin or near-zero out-and-back spike
      const nxt = pts[i + 1]!
      const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y)
      const d2 = Math.hypot(nxt.x - curr.x, nxt.y - curr.y)
      const span = Math.hypot(nxt.x - prev.x, nxt.y - prev.y)
      const dot = turnAngleCos(prev, curr, nxt)
      if (
        (span < 6.5 && d1 < SHORT_EDGE_METERS && d2 < SHORT_EDGE_METERS) ||
        (Math.min(d1, d2) < SHORT_EDGE_METERS && dot < HAIRPIN_DOT)
      ) {
        i++
        changed = true
        continue
      }

      next.push(curr)
      i++
    }
    next.push(pts[pts.length - 1]!)
    pts = next
    if (!changed) break
  }

  return pts
}

/**
 * Cleans GTFS station-pin Z-shapes/hairpins and smoothly fillets genuine corridor curves.
 * Strictly operates on alignment geometry without inventing stations or modifying GTFS files.
 */
export function smoothMetroCenterlinePoints(rawPoints: readonly LocalTrackPoint[]): LocalTrackPoint[] {
  const cleaned = removeMetroStationPinArtifacts(rawPoints)
  if (cleaned.length < 3) return cleaned

  // Corner-fillet genuine railway bends so rails, viaduct, and side platforms curve smoothly
  const smoothed: LocalTrackPoint[] = [cleaned[0]!]
  for (let i = 1; i < cleaned.length - 1; i++) {
    const a = cleaned[i - 1]!
    const b = cleaned[i]!
    const c = cleaned[i + 1]!
    const len1 = Math.hypot(b.x - a.x, b.y - a.y)
    const len2 = Math.hypot(c.x - b.x, c.y - b.y)
    if (len1 < 0.5 || len2 < 0.5) {
      smoothed.push(b)
      continue
    }
    const ux1 = (b.x - a.x) / len1
    const uy1 = (b.y - a.y) / len1
    const ux2 = (c.x - b.x) / len2
    const uy2 = (c.y - b.y) / len2
    const dot = Math.max(-1, Math.min(1, ux1 * ux2 + uy1 * uy2))

    if (dot > 0.985) {
      smoothed.push(b)
      continue
    }

    const filletLimit = dot < 0.75 ? 42 : 26
    const fillet = Math.min(filletLimit, len1 * 0.42, len2 * 0.42)
    if (fillet < 2.2) {
      smoothed.push(b)
      continue
    }

    const pIn: LocalTrackPoint = { x: b.x - ux1 * fillet, y: b.y - uy1 * fillet }
    const pOut: LocalTrackPoint = { x: b.x + ux2 * fillet, y: b.y + uy2 * fillet }
    const subSteps = dot < 0.6 ? 6 : 4
    for (let s = 0; s <= subSteps; s++) {
      const t = s / subSteps
      const mt = 1 - t
      smoothed.push({
        x: mt * mt * pIn.x + 2 * mt * t * b.x + t * t * pOut.x,
        y: mt * mt * pIn.y + 2 * mt * t * b.y + t * t * pOut.y,
      })
    }
  }
  smoothed.push(cleaned[cleaned.length - 1]!)
  return smoothed
}

/**
 * Generates a parallel offset polyline in local meters using miter-clamped vertex bisectors.
 * Positive `lateralOffsetMeters` shifts right relative to polyline direction (nx = dy, ny = -dx).
 * Negative `lateralOffsetMeters` shifts left (Indian left-hand running convention).
 */
export function offsetLocalPolyline(
  points: readonly LocalTrackPoint[],
  lateralOffsetMeters: number,
  maxMiterScale = 1.6,
): LocalTrackPoint[] {
  if (points.length < 2 || Math.abs(lateralOffsetMeters) < 1e-6) {
    return points.map((p) => ({ x: p.x, y: p.y }))
  }

  const out: LocalTrackPoint[] = []
  const n = points.length

  for (let i = 0; i < n; i++) {
    const p = points[i]!
    const prev = i > 0 ? points[i - 1]! : undefined
    const next = i < n - 1 ? points[i + 1]! : undefined

    let n1x = 0
    let n1y = 0
    let hasPrev = false
    if (prev) {
      const dx = p.x - prev.x
      const dy = p.y - prev.y
      const len = Math.hypot(dx, dy)
      if (len > 1e-6) {
        n1x = dy / len
        n1y = -dx / len
        hasPrev = true
      }
    }

    let n2x = 0
    let n2y = 0
    let hasNext = false
    if (next) {
      const dx = next.x - p.x
      const dy = next.y - p.y
      const len = Math.hypot(dx, dy)
      if (len > 1e-6) {
        n2x = dy / len
        n2y = -dx / len
        hasNext = true
      }
    }

    if (!hasPrev && !hasNext) {
      out.push({ x: p.x, y: p.y })
      continue
    }
    if (!hasPrev) {
      out.push({ x: p.x + n2x * lateralOffsetMeters, y: p.y + n2y * lateralOffsetMeters })
      continue
    }
    if (!hasNext) {
      out.push({ x: p.x + n1x * lateralOffsetMeters, y: p.y + n1y * lateralOffsetMeters })
      continue
    }

    let bx = n1x + n2x
    let by = n1y + n2y
    const bLen = Math.hypot(bx, by)
    if (bLen < 1e-4) {
      out.push({ x: p.x + n1x * lateralOffsetMeters, y: p.y + n1y * lateralOffsetMeters })
      continue
    }
    bx /= bLen
    by /= bLen

    const denom = bx * n1x + by * n1y
    const rawScale = denom > 1e-3 ? 1 / denom : maxMiterScale
    const miterScale = Math.min(maxMiterScale, Math.max(1.0, rawScale))

    out.push({
      x: p.x + bx * lateralOffsetMeters * miterScale,
      y: p.y + by * lateralOffsetMeters * miterScale,
    })
  }

  return out
}

/**
 * Checks whether two GTFS directional polylines represent the same physical centerline
 * (in opposite order) within the given tolerance in meters.
 */
export function arePolylinesReverselyCoincident(
  coordsA: readonly [number, number][],
  coordsB: readonly [number, number][],
  toleranceMeters = 0.5,
): boolean {
  if (coordsA.length < 2 || coordsA.length !== coordsB.length) return false
  const ref = coordsA[0]!
  const { mLon, mLat } = getMetersPerDegree(ref[1])
  const last = coordsA.length - 1
  for (let i = 0; i <= last; i++) {
    const a = coordsA[i]!
    const b = coordsB[last - i]!
    const dx = (a[0] - b[0]) * mLon
    const dy = (a[1] - b[1]) * mLat
    if (dx * dx + dy * dy > toleranceMeters * toleranceMeters) return false
  }
  return true
}

/**
 * Cleans a geographic [lon, lat] centerline and removes Z-shapes/hairpins while
 * preserving real corridor alignment and optional curve filleting.
 */
export function cleanMetroGeoCenterline(
  rawCoords: readonly [number, number][],
  options?: { filletCurves?: boolean },
): [number, number][] {
  if (rawCoords.length < 2) return rawCoords.map((c) => [c[0], c[1]])
  const ref = rawCoords[0]!
  const local = geoToLocalPoints(rawCoords, ref)
  const cleaned = options?.filletCurves
    ? smoothMetroCenterlinePoints(local)
    : removeMetroStationPinArtifacts(local)
  return cleaned.length >= 2 ? localPointsToGeo(cleaned, ref) : rawCoords.map((c) => [c[0], c[1]])
}

/**
 * Offsets a geographic [lon, lat] track polyline laterally in meters using a local
 * equirectangular frame at the polyline origin.
 */
export function offsetGeoPolyline(
  coords: readonly [number, number][],
  lateralOffsetMeters: number,
): [number, number][] {
  if (coords.length < 2 || Math.abs(lateralOffsetMeters) < 1e-6) {
    return coords.map((c) => [c[0], c[1]])
  }
  const ref = coords[0]!
  const local = geoToLocalPoints(coords, ref)
  const shifted = offsetLocalPolyline(local, lateralOffsetMeters)
  return localPointsToGeo(shifted, ref)
}

/**
 * Builds independent parallel GO (direction '0') and RETURN (direction '1') track geometries
 * for a Metro line from its actual GTFS shapes.
 *
 * - When GO and RETURN share the same physical centerline (true for current BMRCL GTFS),
 *   both tracks derive symmetrically from the single cleaned canonical centerline:
 *     - GO (A -> B):     -halfSpacing (left-hand track)
 *     - RETURN (B -> A): +halfSpacing reversed (left-hand track facing B -> A)
 * - If a future GTFS feed supplies distinct physical UP/DOWN alignments, each shape is
 *   preserved independently and cleaned of station-pin Z-shapes without offsetting it twice.
 */
export function buildLineDoubleTrackPair(
  line: Pick<MetroLine, 'id' | 'directions' | 'shapeIds'>,
  shapes: MetroShapesMap,
  options?: {
    filletCurves?: boolean
    halfSpacingMeters?: number
  },
): MetroDoubleTrackPair | null {
  const filletCurves = options?.filletCurves ?? true
  const halfSpacing = options?.halfSpacingMeters ?? METRO_TRACK_HALF_SPACING_METERS

  const dir0 = line.directions.find((d) => d.direction === '0') ?? line.directions[0]
  const dir1 = line.directions.find((d) => d.direction === '1')
  const goShapeId = dir0?.shapeId ?? line.shapeIds[0]
  const retShapeId = dir1?.shapeId ?? line.shapeIds[1]

  const goEncoded = goShapeId ? shapes[goShapeId] : undefined
  if (!goEncoded) return null
  const rawGo = decodePolyline(goEncoded)
  if (rawGo.length < 2) return null

  const retEncoded = retShapeId ? shapes[retShapeId] : undefined
  const rawRet = retEncoded ? decodePolyline(retEncoded) : undefined

  const usesSharedCenterline =
    !rawRet || rawRet.length < 2 || arePolylinesReverselyCoincident(rawGo, rawRet)

  if (usesSharedCenterline) {
    const ref = rawGo[0]!
    const localRaw = geoToLocalPoints(rawGo, ref)
    const centerlineLocal = filletCurves
      ? smoothMetroCenterlinePoints(localRaw)
      : removeMetroStationPinArtifacts(localRaw)
    const goLocal = offsetLocalPolyline(centerlineLocal, -halfSpacing)
    const returnLocalForward = offsetLocalPolyline(centerlineLocal, +halfSpacing)

    return {
      lineId: line.id,
      centerlineCoords: localPointsToGeo(centerlineLocal, ref),
      goTrack: {
        id: `${line.id}-go`,
        lineId: line.id,
        direction: '0',
        role: 'go',
        offsetMeters: -halfSpacing,
        coords: localPointsToGeo(goLocal, ref),
      },
      returnTrack: {
        id: `${line.id}-return`,
        lineId: line.id,
        direction: '1',
        role: 'return',
        offsetMeters: +halfSpacing,
        // Ordered strictly in RETURN travel direction (B -> A)
        coords: localPointsToGeo(returnLocalForward, ref).reverse(),
      },
      spacingMeters: halfSpacing * 2,
      usesSharedCenterline: true,
    }
  }

  // Distinct physical GTFS geometries for GO and RETURN: preserve real alignments & clean Z-shapes
  const goClean = cleanMetroGeoCenterline(rawGo, { filletCurves })
  const retClean = cleanMetroGeoCenterline(rawRet, { filletCurves })
  return {
    lineId: line.id,
    centerlineCoords: goClean,
    goTrack: {
      id: `${line.id}-go`,
      lineId: line.id,
      direction: '0',
      role: 'go',
      offsetMeters: 0,
      coords: goClean,
    },
    returnTrack: {
      id: `${line.id}-return`,
      lineId: line.id,
      direction: '1',
      role: 'return',
      offsetMeters: 0,
      coords: retClean,
    },
    spacingMeters: halfSpacing * 2,
    usesSharedCenterline: false,
  }
}
