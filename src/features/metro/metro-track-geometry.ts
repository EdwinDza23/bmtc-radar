import { decodePolyline } from '../../core/polyline.ts'
import type { MetroCorridorProfile, MetroTerminalInfraSpec } from './metro-infrastructure.types.ts'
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

export type MetroTerminalEnd = 'start' | 'end'

export type MetroTerminalLayoutType = 'scissors_crossover_tail' | 'explicit_crossover'

export type MetroDirectionalCrossover = {
  id: string
  fromDirection: MetroTrackDirection
  toDirection: MetroTrackDirection
  /** Ordered [lon, lat] coordinates from station platform end -> S-curve -> straight reversing pocket apex. */
  outCoords: [number, number][]
  /** Ordered [lon, lat] coordinates straight along opposite track from reversing pocket apex -> terminal station platform. */
  inCoords: [number, number][]
}

export type MetroTerminalTrackLayout = {
  lineId: string
  end: MetroTerminalEnd
  stationId: string
  layoutType: MetroTerminalLayoutType
  /** 'infrastructure' when driven by explicit spec; 'fallback_tangent' when derived from canonical centerline tangent. */
  geometrySource: 'infrastructure' | 'fallback_tangent'
  /** Incoming track direction entering this terminal (end: '0' GO, start: '1' RETURN). */
  incomingDirection: MetroTrackDirection
  /** Outgoing track direction leaving this terminal after reversal (end: '1' RETURN, start: '0' GO). */
  outgoingDirection: MetroTrackDirection
  incomingTrackId: string
  outgoingTrackId: string
  incomingOffsetMeters: number
  outgoingOffsetMeters: number
  /** Where the middle of the train stops in the reversing tail, measured from the station. */
  tailLengthMeters: number
  /** Length of the cosine-eased S-curve crossover between GO and RETURN tracks. */
  crossoverLengthMeters: number
  /** Buffer stop clearance past the reversing apex for viaduct/rail termination. */
  bufferClearanceMeters: number
  /** Centerline extension beyond the terminal station along outward corridor tangent. */
  centerlineTailCoords: [number, number][]
  /** Primary operational reversal crossover matching this terminal's natural arrival -> departure transition. */
  primaryCrossover: MetroDirectionalCrossover
  /** Opposing diagonal of the double-track scissors crossover (for complete 3D trackwork rendering). */
  opposingCrossover: MetroDirectionalCrossover
  /** Optional platform arrival dwell override in seconds. */
  platformDwellSec?: number
  /** Optional reversing pocket cab-changeover pause override in seconds. */
  reversingPauseSec?: number
}

export type MetroLineTerminalLayouts = {
  lineId: string
  start: MetroTerminalTrackLayout
  end: MetroTerminalTrackLayout
}

/** Straight track past the station pin before the crossover: half a six-car platform. */
export const METRO_TERMINAL_CROSSOVER_START_METERS = 66

/** Where the middle of a six-car train stops to reverse, with its rear clear of the crossover (m). */
export const METRO_TERMINAL_TAIL_LENGTH_METERS = 190

/** Default cosine S-curve crossover transition length (m) — max turnout angle ~5.9 deg across 4.2m spacing. */
export const METRO_TERMINAL_CROSSOVER_LENGTH_METERS = 58

/** From the middle of the reversing train to the buffer stop: half a train plus a 16 m margin. */
export const METRO_TERMINAL_BUFFER_CLEARANCE_METERS = 79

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

        // Collapse the Z-jog / hairpin cluster without pulling a straight corridor sideways
        // toward an off-corridor station pin spur.
        if (hasSharpBend && maxDev <= 18) {
          const anchorFirst = pts[i]!
          const anchorLast = pts[endIdx]!
          const anchorGap = Math.hypot(anchorLast.x - anchorFirst.x, anchorLast.y - anchorFirst.y)
          let replacement: LocalTrackPoint

          if (anchorGap <= 2.5) {
            // Exact out-and-back station-pin spike (A -> pin -> A'): keep only the corridor
            // anchor midpoint, never averaging in the protruding pin vertex.
            replacement = {
              x: (anchorFirst.x + anchorLast.x) * 0.5,
              y: (anchorFirst.y + anchorLast.y) * 0.5,
            }
          } else {
            // Asymmetric station-pin detour: average only vertices closest to the straight
            // chord prev -> after (excluding protruding pin spikes > 2m beyond the best anchor).
            let minDev = Infinity
            const devs: number[] = []
            for (let k = i; k <= endIdx; k++) {
              const dev = distPointToSegment(pts[k]!, prev, after)
              devs.push(dev)
              if (dev < minDev) minDev = dev
            }
            const keepTol = minDev + 1.8
            let sx = 0
            let sy = 0
            let count = 0
            for (let k = i; k <= endIdx; k++) {
              if (devs[k - i]! <= keepTol) {
                sx += pts[k]!.x
                sy += pts[k]!.y
                count++
              }
            }
            replacement =
              count > 0
                ? { x: sx / count, y: sy / count }
                : { x: (anchorFirst.x + anchorLast.x) * 0.5, y: (anchorFirst.y + anchorLast.y) * 0.5 }
          }

          // If the replacement itself is essentially collinear with prev -> after (< 0.8m offset),
          // drop it entirely so the straight corridor stays arrow-straight with zero bend.
          if (distPointToSegment(replacement, prev, after) > 0.8) {
            next.push(replacement)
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
 * Puts the vertices that cleaning dropped back onto the cleaned line, without moving it. GTFS
 * draws a vertex at every station, and callers find a station by its nearest vertex: on a long
 * straight with no vertices, two stations would otherwise land on the same point.
 */
function restoreVerticesOnLine(
  line: readonly LocalTrackPoint[],
  raw: readonly LocalTrackPoint[],
): LocalTrackPoint[] {
  const MAX_OFFSET_METERS = 25
  const MIN_GAP_METERS = 3
  const extra: LocalTrackPoint[][] = line.map(() => [])
  for (const p of raw) {
    let best = MAX_OFFSET_METERS
    let bestSeg = -1
    let bestT = 0
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i]!
      const dx = line[i + 1]!.x - a.x
      const dy = line[i + 1]!.y - a.y
      const lenSq = dx * dx + dy * dy
      if (lenSq < 1e-6) continue
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq))
      const d = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t))
      if (d < best) {
        best = d
        bestSeg = i
        bestT = t
      }
    }
    if (bestSeg < 0) continue
    const a = line[bestSeg]!
    const b = line[bestSeg + 1]!
    const at = { x: a.x + (b.x - a.x) * bestT, y: a.y + (b.y - a.y) * bestT }
    const isClear = [a, b, ...extra[bestSeg]!].every(
      (q) => Math.hypot(q.x - at.x, q.y - at.y) >= MIN_GAP_METERS,
    )
    if (isClear) extra[bestSeg]!.push(at)
  }
  return line.flatMap((a, i) => [
    a,
    ...extra[i]!.sort(
      (p, q) => Math.hypot(p.x - a.x, p.y - a.y) - Math.hypot(q.x - a.x, q.y - a.y),
    ),
  ])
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

const doubleTrackPairCache = new WeakMap<MetroShapesMap, Map<string, MetroDoubleTrackPair | null>>()

/**
 * Builds independent parallel GO (direction '0') and RETURN (direction '1') track geometries
 * for a Metro line from its actual GTFS shapes.
 *
 * Results are cached per `shapes` object identity so repeated calls across map layers,
 * routing, tracking, schedule simulation, and 3D rendering reuse identical canonical geometry.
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
  const cacheKey = `${line.id}|${goShapeId ?? ''}|${retShapeId ?? ''}|${filletCurves ? 1 : 0}|${halfSpacing}`

  let byKey = doubleTrackPairCache.get(shapes)
  if (!byKey) {
    byKey = new Map()
    doubleTrackPairCache.set(shapes, byKey)
  } else if (byKey.has(cacheKey)) {
    return byKey.get(cacheKey) ?? null
  }

  const goEncoded = goShapeId ? shapes[goShapeId] : undefined
  if (!goEncoded) {
    byKey.set(cacheKey, null)
    return null
  }
  const rawGo = decodePolyline(goEncoded)
  if (rawGo.length < 2) {
    byKey.set(cacheKey, null)
    return null
  }

  const retEncoded = retShapeId ? shapes[retShapeId] : undefined
  const rawRet = retEncoded ? decodePolyline(retEncoded) : undefined

  const usesSharedCenterline =
    !rawRet || rawRet.length < 2 || arePolylinesReverselyCoincident(rawGo, rawRet)

  if (usesSharedCenterline) {
    const ref = rawGo[0]!
    const localRaw = geoToLocalPoints(rawGo, ref)
    const centerlineLocal = restoreVerticesOnLine(
      filletCurves
        ? smoothMetroCenterlinePoints(localRaw)
        : removeMetroStationPinArtifacts(localRaw),
      localRaw,
    )
    const goLocal = offsetLocalPolyline(centerlineLocal, -halfSpacing)
    const returnLocalForward = offsetLocalPolyline(centerlineLocal, +halfSpacing)

    const result: MetroDoubleTrackPair = {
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
    byKey.set(cacheKey, result)
    return result
  }

  // Distinct physical GTFS geometries for GO and RETURN: preserve real alignments & clean Z-shapes
  const goClean = cleanMetroGeoCenterline(rawGo, { filletCurves })
  const retClean = cleanMetroGeoCenterline(rawRet, { filletCurves })
  const result: MetroDoubleTrackPair = {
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
  byKey.set(cacheKey, result)
  return result
}

function buildCosineCrossoverLocal(params: {
  origin: LocalTrackPoint
  tangent: LocalTrackPoint
  rightNormal: LocalTrackPoint
  fromOffset: number
  toOffset: number
  crossoverStart: number
  crossoverLength: number
  tailLength: number
  curveSteps?: number
}): { outLocal: LocalTrackPoint[]; inLocal: LocalTrackPoint[] } {
  const {
    origin,
    tangent,
    rightNormal,
    fromOffset,
    toOffset,
    crossoverStart,
    crossoverLength,
    tailLength,
    curveSteps = 16,
  } = params
  const crossLen = Math.max(12, Math.min(tailLength - crossoverStart, crossoverLength))
  const outLocal: LocalTrackPoint[] = [
    { x: origin.x + rightNormal.x * fromOffset, y: origin.y + rightNormal.y * fromOffset },
  ]

  // Cosine S-curve: zero slope at both ends ensures C1 tangent continuity with both main tracks.
  for (let i = 0; i <= curveSteps; i++) {
    const u = i / curveSteps
    const s = crossoverStart + u * crossLen
    const blend = 0.5 * (1 - Math.cos(Math.PI * u))
    const lat = fromOffset + (toOffset - fromOffset) * blend
    outLocal.push({
      x: origin.x + tangent.x * s + rightNormal.x * lat,
      y: origin.y + tangent.y * s + rightNormal.y * lat,
    })
  }
  if (tailLength > crossoverStart + crossLen + 0.5) {
    outLocal.push({
      x: origin.x + tangent.x * tailLength + rightNormal.x * toOffset,
      y: origin.y + tangent.y * tailLength + rightNormal.y * toOffset,
    })
  }

  const inLocal: LocalTrackPoint[] = [
    {
      x: origin.x + tangent.x * tailLength + rightNormal.x * toOffset,
      y: origin.y + tangent.y * tailLength + rightNormal.y * toOffset,
    },
    {
      x: origin.x + rightNormal.x * toOffset,
      y: origin.y + rightNormal.y * toOffset,
    },
  ]
  return { outLocal, inLocal }
}

function buildSingleTerminalLayout(params: {
  lineId: string
  end: MetroTerminalEnd
  stationId: string
  pair: MetroDoubleTrackPair
  spec?: MetroTerminalInfraSpec
  halfSpacing: number
}): MetroTerminalTrackLayout {
  const { lineId, end, stationId, pair, spec, halfSpacing } = params
  const center = pair.centerlineCoords
  const ref = center[0]!
  const localCenter = geoToLocalPoints(center, ref)
  const n = localCenter.length

  const tailLengthMeters = Math.max(
    72,
    spec?.tailLengthMeters ?? METRO_TERMINAL_TAIL_LENGTH_METERS,
  )
  const crossoverLengthMeters = Math.max(
    28,
    Math.min(
      tailLengthMeters - METRO_TERMINAL_CROSSOVER_START_METERS,
      spec?.crossoverLengthMeters ?? METRO_TERMINAL_CROSSOVER_LENGTH_METERS,
    ),
  )
  const bufferClearanceMeters = METRO_TERMINAL_BUFFER_CLEARANCE_METERS

  // Outward unit tangent pointing beyond the terminal station into the reversing tail.
  let p0: LocalTrackPoint
  let pNeighbor: LocalTrackPoint
  if (end === 'end') {
    p0 = localCenter[n - 1]!
    pNeighbor = localCenter[Math.max(0, n - 2)]!
  } else {
    p0 = localCenter[0]!
    pNeighbor = localCenter[Math.min(n - 1, 1)]!
  }
  const dx = p0.x - pNeighbor.x
  const dy = p0.y - pNeighbor.y
  const len = Math.hypot(dx, dy) || 1
  const tx = dx / len
  const ty = dy / len
  // Right-hand normal relative to outward tangent (matches offsetLocalPolyline convention: ny=-dx, nx=dy).
  const nx = ty
  const ny = -tx

  // Relative to outward tangent:
  // - At 'end' terminal (outward = +GO): GO track is left (-halfSpacing), RETURN track is right (+halfSpacing).
  // - At 'start' terminal (outward = -GO): RETURN track is left (-halfSpacing), GO track is right (+halfSpacing).
  const incomingDirection: MetroTrackDirection = end === 'end' ? '0' : '1'
  const outgoingDirection: MetroTrackDirection = end === 'end' ? '1' : '0'
  const incomingOffsetMeters = end === 'end' ? -halfSpacing : +halfSpacing
  const outgoingOffsetMeters = end === 'end' ? +halfSpacing : -halfSpacing

  const tailTotal = tailLengthMeters + bufferClearanceMeters
  const centerlineTailLocal: LocalTrackPoint[] = [
    { x: p0.x, y: p0.y },
    { x: p0.x + tx * tailTotal, y: p0.y + ty * tailTotal },
  ]
  const centerlineTailCoords = localPointsToGeo(centerlineTailLocal, ref)

  const primaryLocal = buildCosineCrossoverLocal({
    origin: p0,
    tangent: { x: tx, y: ty },
    rightNormal: { x: nx, y: ny },
    fromOffset: -halfSpacing,
    toOffset: +halfSpacing,
    crossoverStart: METRO_TERMINAL_CROSSOVER_START_METERS,
    crossoverLength: crossoverLengthMeters,
    tailLength: tailLengthMeters,
  })
  const opposingLocal = buildCosineCrossoverLocal({
    origin: p0,
    tangent: { x: tx, y: ty },
    rightNormal: { x: nx, y: ny },
    fromOffset: +halfSpacing,
    toOffset: -halfSpacing,
    crossoverStart: METRO_TERMINAL_CROSSOVER_START_METERS,
    crossoverLength: crossoverLengthMeters,
    tailLength: tailLengthMeters,
  })

  const explicitOut =
    end === 'end' ? spec?.goToReturnCrossoverCoords : spec?.returnToGoCrossoverCoords
  const hasExplicit = Boolean(explicitOut && explicitOut.length >= 2)

  // Snap primary endpoints directly to the exact canonical directional track vertices
  // so there is zero gap or misalignment at the rail switch junction.
  const incomingTrackEnd: [number, number] =
    end === 'end'
      ? pair.goTrack.coords[pair.goTrack.coords.length - 1]!
      : pair.returnTrack.coords[pair.returnTrack.coords.length - 1]!
  const outgoingTrackStart: [number, number] =
    end === 'end' ? pair.returnTrack.coords[0]! : pair.goTrack.coords[0]!

  let primaryOutCoords = hasExplicit
    ? explicitOut!.map((c) => [c[0], c[1]] as [number, number])
    : localPointsToGeo(primaryLocal.outLocal, ref)
  let primaryInCoords = localPointsToGeo(primaryLocal.inLocal, ref)
  if (!hasExplicit && pair.usesSharedCenterline) {
    primaryOutCoords[0] = [incomingTrackEnd[0], incomingTrackEnd[1]]
    primaryInCoords[primaryInCoords.length - 1] = [outgoingTrackStart[0], outgoingTrackStart[1]]
  } else if (hasExplicit && primaryOutCoords.length >= 2) {
    const apex = primaryOutCoords[primaryOutCoords.length - 1]!
    primaryInCoords = [
      [apex[0], apex[1]],
      [outgoingTrackStart[0], outgoingTrackStart[1]],
    ]
  }

  return {
    lineId,
    end,
    stationId,
    layoutType: hasExplicit
      ? (spec?.layoutType ?? 'explicit_crossover')
      : (spec?.layoutType ?? 'scissors_crossover_tail'),
    geometrySource: hasExplicit ? 'infrastructure' : 'fallback_tangent',
    incomingDirection,
    outgoingDirection,
    incomingTrackId: incomingDirection === '0' ? pair.goTrack.id : pair.returnTrack.id,
    outgoingTrackId: outgoingDirection === '0' ? pair.goTrack.id : pair.returnTrack.id,
    incomingOffsetMeters,
    outgoingOffsetMeters,
    tailLengthMeters,
    crossoverLengthMeters,
    bufferClearanceMeters,
    centerlineTailCoords,
    primaryCrossover: {
      id: `${lineId}-${end}-primary-xover`,
      fromDirection: incomingDirection,
      toDirection: outgoingDirection,
      outCoords: primaryOutCoords,
      inCoords: primaryInCoords,
    },
    opposingCrossover: {
      id: `${lineId}-${end}-opposing-xover`,
      fromDirection: outgoingDirection,
      toDirection: incomingDirection,
      outCoords: localPointsToGeo(opposingLocal.outLocal, ref),
      inCoords: localPointsToGeo(opposingLocal.inLocal, ref),
    },
    platformDwellSec: spec?.platformDwellSec,
    reversingPauseSec: spec?.reversingPauseSec,
  }
}

/**
 * Builds canonical terminal reversal layouts (scissors crossover + reversing tail pocket)
 * for both operational terminals ('start' and 'end') of a Metro line, reusing
 * `buildLineDoubleTrackPair` directly. Uses explicit specs from `corridorProfile.terminals`
 * when available and falls back to tangent-extended cosine S-curve geometry otherwise.
 */
export function buildLineTerminalLayouts(
  line: Pick<MetroLine, 'id' | 'directions' | 'shapeIds' | 'stationIds'>,
  shapes: MetroShapesMap,
  options?: {
    pair?: MetroDoubleTrackPair
    corridorProfile?: MetroCorridorProfile
    filletCurves?: boolean
    halfSpacingMeters?: number
  },
): MetroLineTerminalLayouts | null {
  const halfSpacing = options?.halfSpacingMeters ?? METRO_TRACK_HALF_SPACING_METERS
  const pair =
    options?.pair ??
    buildLineDoubleTrackPair(line, shapes, {
      filletCurves: options?.filletCurves ?? true,
      halfSpacingMeters: halfSpacing,
    })
  if (!pair || pair.centerlineCoords.length < 2) return null

  const dir0Stations =
    line.directions.find((d) => d.direction === '0')?.stationIds ?? line.stationIds
  const startStationId = dir0Stations[0] ?? line.stationIds[0] ?? `${line.id}-start`
  const endStationId =
    dir0Stations[dir0Stations.length - 1] ?? line.stationIds.at(-1) ?? `${line.id}-end`

  const startSpec = options?.corridorProfile?.terminals?.find((t) => t.stationId === startStationId)
  const endSpec = options?.corridorProfile?.terminals?.find((t) => t.stationId === endStationId)

  return {
    lineId: line.id,
    start: buildSingleTerminalLayout({
      lineId: line.id,
      end: 'start',
      stationId: startStationId,
      pair,
      spec: startSpec,
      halfSpacing,
    }),
    end: buildSingleTerminalLayout({
      lineId: line.id,
      end: 'end',
      stationId: endStationId,
      pair,
      spec: endSpec,
      halfSpacing,
    }),
  }
}
