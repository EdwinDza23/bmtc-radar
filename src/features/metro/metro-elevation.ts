import { geoDistanceMeters } from '../../core/tracking.ts'
import type {
  CorridorStructureType,
  MetroCorridorProfile,
  MetroStationInfraSpec,
  TunnelProfileSpec,
} from './metro-infrastructure.types.ts'
import type { MetroStation } from './metro.types.ts'

export type ElevationSample = {
  metroZ: number
  roadFlyoverZ?: number
  pitchRad: number
  structure: CorridorStructureType
  roadWidthMeters: number
  viaductWidthMeters: number
  pillarSpacingMeters: number
}

export type ResolvedElevationKnot = {
  distMeters: number
  metroZ: number
  roadFlyoverZ?: number
  structure: CorridorStructureType
  roadWidthMeters: number
  viaductWidthMeters: number
  pillarSpacingMeters: number
}

export type TrackElevationSampler = {
  lineId: string
  totalLengthMeters: number
  knots: ResolvedElevationKnot[]
  hasDoubleDecker: boolean
  hasElevated: boolean
  hasUnderground: boolean
  tunnelProfile?: TunnelProfileSpec
  stationSpecsById?: Map<string, MetroStationInfraSpec>
  sampleAt: (distMeters: number) => ElevationSample
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

function smoothstepSlopeFactor(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return 6 * c * (1 - c)
}

function projectPointToTrack(
  coords: readonly [number, number][],
  cumDistMeters: readonly number[],
  lon: number,
  lat: number,
): { distMeters: number; perpMeters: number } {
  const cosLat = Math.cos((lat * Math.PI) / 180)
  const mLat = 111_320
  const mLon = mLat * cosLat
  let bestSq = Infinity
  let bestDist = 0

  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]!
    const b = coords[i + 1]!
    const ax = (a[0] - lon) * mLon
    const ay = (a[1] - lat) * mLat
    const bx = (b[0] - lon) * mLon
    const by = (b[1] - lat) * mLat
    const dx = bx - ax
    const dy = by - ay
    const lenSq = dx * dx + dy * dy
    const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq)) : 0
    const px = ax + dx * t
    const py = ay + dy * t
    const dSq = px * px + py * py
    if (dSq < bestSq) {
      bestSq = dSq
      const d0 = cumDistMeters[i] ?? 0
      const d1 = cumDistMeters[i + 1] ?? d0
      bestDist = d0 + (d1 - d0) * t
    }
  }

  return { distMeters: bestDist, perpMeters: Math.sqrt(bestSq) }
}

function buildCoreSampler(params: {
  lineId: string
  coords: readonly [number, number][]
  cumDistMeters: readonly number[]
  stationsById: Map<string, MetroStation>
  profile: MetroCorridorProfile
}): TrackElevationSampler {
  const { lineId, coords, cumDistMeters, stationsById, profile } = params
  const totalLengthMeters = cumDistMeters[cumDistMeters.length - 1] ?? 0

  const firstTrackCoord = coords[0]!
  const lastTrackCoord = coords[coords.length - 1]!
  const startGeo = { lat: firstTrackCoord[1], lon: firstTrackCoord[0] }
  const endGeo = { lat: lastTrackCoord[1], lon: lastTrackCoord[0] }

  const firstProfileStation = stationsById.get(profile.anchors[0]!.stationId)
  const lastProfileStation = stationsById.get(profile.anchors[profile.anchors.length - 1]!.stationId)
  let isReverse = false
  if (firstProfileStation && lastProfileStation) {
    const forwardScore =
      geoDistanceMeters(startGeo, firstProfileStation) +
      geoDistanceMeters(endGeo, lastProfileStation)
    const reverseScore =
      geoDistanceMeters(startGeo, lastProfileStation) +
      geoDistanceMeters(endGeo, firstProfileStation)
    isReverse = reverseScore < forwardScore
  }

  const orderedAnchors = isReverse ? [...profile.anchors].reverse() : profile.anchors
  const dirSign = isReverse ? -1 : 1

  const rawKnots: ResolvedElevationKnot[] = []
  for (const anchor of orderedAnchors) {
    const st = stationsById.get(anchor.stationId)
    if (!st) continue
    const proj = projectPointToTrack(coords, cumDistMeters, st.lon, st.lat)
    if (proj.perpMeters > 260) continue
    rawKnots.push({
      distMeters: proj.distMeters + (anchor.offsetMeters ?? 0) * dirSign,
      metroZ: anchor.metroZ,
      roadFlyoverZ: anchor.roadFlyoverZ,
      structure: anchor.structure,
      roadWidthMeters: anchor.roadWidthMeters ?? 17.6,
      viaductWidthMeters: anchor.viaductWidthMeters ?? profile.defaultViaductWidthMeters,
      pillarSpacingMeters: anchor.pillarSpacingMeters ?? profile.defaultPillarSpacingMeters,
    })
  }

  rawKnots.sort((a, b) => a.distMeters - b.distMeters)
  const knots: ResolvedElevationKnot[] = []
  for (const k of rawKnots) {
    if (knots.length > 0 && Math.abs(k.distMeters - knots[knots.length - 1]!.distMeters) < 5) {
      knots[knots.length - 1] = k
    } else {
      knots.push(k)
    }
  }

  const stationSpecsById =
    profile.stations && profile.stations.length > 0
      ? new Map(profile.stations.map((s) => [s.stationId, s]))
      : undefined

  if (knots.length === 0) {
    const defaultElevated = profile.defaultMetroZ > 2.0
    const defaultUnderground = profile.defaultMetroZ < -1.0
    const defaultStruct: CorridorStructureType = defaultElevated
      ? 'elevated_standard'
      : defaultUnderground
        ? 'underground'
        : 'at_grade'
    return {
      lineId,
      totalLengthMeters,
      knots: [],
      hasDoubleDecker: false,
      hasElevated: defaultElevated,
      hasUnderground: defaultUnderground,
      tunnelProfile: profile.tunnelProfile,
      stationSpecsById,
      sampleAt: () => ({
        metroZ: profile.defaultMetroZ,
        roadFlyoverZ: undefined,
        pitchRad: 0,
        structure: defaultStruct,
        roadWidthMeters: 17.6,
        viaductWidthMeters: profile.defaultViaductWidthMeters,
        pillarSpacingMeters: profile.defaultPillarSpacingMeters,
      }),
    }
  }

  const hasDoubleDecker = knots.some(
    (k) =>
      k.structure === 'double_decker' ||
      (k.roadFlyoverZ !== undefined && k.roadFlyoverZ > 2.0),
  )
  const hasElevated = knots.some((k) => k.metroZ > 2.0)
  const hasUnderground = knots.some((k) => k.structure === 'underground' || k.metroZ < -1.0)

  const sampleAt = (distMeters: number): ElevationSample => {
    // Half a six-car train reaches past each end of a leg
    const d = Math.max(-80, Math.min(totalLengthMeters + 80, distMeters))
    if (d <= knots[0]!.distMeters) {
      const k = knots[0]!
      return {
        metroZ: k.metroZ,
        roadFlyoverZ: k.roadFlyoverZ,
        pitchRad: 0,
        structure: k.structure,
        roadWidthMeters: k.roadWidthMeters,
        viaductWidthMeters: k.viaductWidthMeters,
        pillarSpacingMeters: k.pillarSpacingMeters,
      }
    }
    const last = knots[knots.length - 1]!
    if (d >= last.distMeters) {
      return {
        metroZ: last.metroZ,
        roadFlyoverZ: last.roadFlyoverZ,
        pitchRad: 0,
        structure: last.structure,
        roadWidthMeters: last.roadWidthMeters,
        viaductWidthMeters: last.viaductWidthMeters,
        pillarSpacingMeters: last.pillarSpacingMeters,
      }
    }

    let lo = 0
    let hi = knots.length - 2
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (knots[mid]!.distMeters <= d) lo = mid
      else hi = mid - 1
    }

    const k0 = knots[lo]!
    const k1 = knots[lo + 1]!
    const span = Math.max(1e-3, k1.distMeters - k0.distMeters)
    const u = Math.max(0, Math.min(1, (d - k0.distMeters) / span))
    const s = smoothstep(u)
    const dsdu = smoothstepSlopeFactor(u)

    const metroZ = k0.metroZ + (k1.metroZ - k0.metroZ) * s
    const dzds = ((k1.metroZ - k0.metroZ) * dsdu) / span
    const pitchRad = Math.atan(dzds)

    let roadFlyoverZ: number | undefined
    if (k0.roadFlyoverZ !== undefined && k1.roadFlyoverZ !== undefined) {
      roadFlyoverZ = k0.roadFlyoverZ + (k1.roadFlyoverZ - k0.roadFlyoverZ) * s
    } else if (k0.roadFlyoverZ !== undefined && k0.roadFlyoverZ > 0.25) {
      roadFlyoverZ = k0.roadFlyoverZ * (1 - s)
    } else if (k1.roadFlyoverZ !== undefined && k1.roadFlyoverZ > 0.25) {
      roadFlyoverZ = k1.roadFlyoverZ * s
    }

    const structure: CorridorStructureType =
      roadFlyoverZ !== undefined && roadFlyoverZ > 2.0
        ? k0.structure === 'interchange_hub' || k1.structure === 'interchange_hub'
          ? 'interchange_hub'
          : 'double_decker'
        : u < 0.5
          ? k0.structure
          : k1.structure

    return {
      metroZ,
      roadFlyoverZ,
      pitchRad,
      structure,
      roadWidthMeters: k0.roadWidthMeters + (k1.roadWidthMeters - k0.roadWidthMeters) * u,
      viaductWidthMeters:
        k0.viaductWidthMeters + (k1.viaductWidthMeters - k0.viaductWidthMeters) * u,
      pillarSpacingMeters: u < 0.5 ? k0.pillarSpacingMeters : k1.pillarSpacingMeters,
    }
  }

  return {
    lineId,
    totalLengthMeters,
    knots,
    hasDoubleDecker,
    hasElevated,
    hasUnderground,
    tunnelProfile: profile.tunnelProfile,
    stationSpecsById,
    sampleAt,
  }
}

/**
 * Resolves a corridor profile onto any forward, reverse, or sub-leg track polyline.
 * When `fullLineCoords` is provided, anchors are resolved against the full corridor first
 * so short sub-legs (e.g. Ragigudda -> BTM Layout or Indiranagar -> Halasuru) inherit
 * exact global corridor elevations and smooth ramp slopes.
 */
export function buildTrackElevationSampler(params: {
  lineId: string
  coords: readonly [number, number][]
  cumDistMeters: readonly number[]
  stationsById: Map<string, MetroStation>
  profile?: MetroCorridorProfile
  fallbackGrade?: 'elevated' | 'underground' | 'neutral'
  fullLineCoords?: readonly [number, number][]
  fullLineCumDistMeters?: readonly number[]
}): TrackElevationSampler {
  const {
    lineId,
    coords,
    cumDistMeters,
    stationsById,
    profile,
    fallbackGrade = 'neutral',
    fullLineCoords,
    fullLineCumDistMeters,
  } = params
  const totalLengthMeters = cumDistMeters[cumDistMeters.length - 1] ?? 0

  if (!profile || profile.anchors.length === 0 || coords.length < 2) {
    const fixedZ =
      fallbackGrade === 'elevated' ? 10.0 : fallbackGrade === 'underground' ? -8.5 : 0.18
    const fixedStructure: CorridorStructureType =
      fallbackGrade === 'elevated'
        ? 'elevated_standard'
        : fallbackGrade === 'underground'
          ? 'underground'
          : 'neutral'
    return {
      lineId,
      totalLengthMeters,
      knots: [],
      hasDoubleDecker: false,
      hasElevated: fallbackGrade === 'elevated',
      hasUnderground: fallbackGrade === 'underground',
      sampleAt: () => ({
        metroZ: fixedZ,
        roadFlyoverZ: undefined,
        pitchRad: 0,
        structure: fixedStructure,
        roadWidthMeters: 16.0,
        viaductWidthMeters: 4.8,
        pillarSpacingMeters: 28,
      }),
    }
  }

  if (
    fullLineCoords &&
    fullLineCumDistMeters &&
    fullLineCoords.length >= 2 &&
    fullLineCumDistMeters.length === fullLineCoords.length
  ) {
    const fullSampler = buildCoreSampler({
      lineId,
      coords: fullLineCoords,
      cumDistMeters: fullLineCumDistMeters,
      stationsById,
      profile,
    })
    const startProj = projectPointToTrack(
      fullLineCoords,
      fullLineCumDistMeters,
      coords[0]![0],
      coords[0]![1],
    )
    const endProj = projectPointToTrack(
      fullLineCoords,
      fullLineCumDistMeters,
      coords[coords.length - 1]![0],
      coords[coords.length - 1]![1],
    )

    if (startProj.perpMeters < 260 && endProj.perpMeters < 260) {
      const spanFull = Math.abs(endProj.distMeters - startProj.distMeters)
      const ratio = totalLengthMeters > 1 ? spanFull / totalLengthMeters : 1
      const sign = endProj.distMeters >= startProj.distMeters ? 1 : -1

      const mappedKnots: ResolvedElevationKnot[] = fullSampler.knots
        .map((k) => ({
          ...k,
          distMeters: ((k.distMeters - startProj.distMeters) * sign) / (ratio || 1),
        }))
        .sort((a, b) => a.distMeters - b.distMeters)

      const legSampleAt = (distMeters: number): ElevationSample => {
        const mappedDist = startProj.distMeters + sign * distMeters * ratio
        const raw = fullSampler.sampleAt(mappedDist)
        return {
          ...raw,
          pitchRad: raw.pitchRad * sign,
        }
      }

      // Evaluate over [0, totalLengthMeters] to check visible leg span properties
      let hasDoubleDecker = false
      let hasElevated = false
      let hasUnderground = false
      const checkStep = Math.max(40, totalLengthMeters / 24)
      for (let d = 0; d <= totalLengthMeters; d += checkStep) {
        const s = legSampleAt(d)
        if (s.roadFlyoverZ !== undefined && s.roadFlyoverZ > 2.0) hasDoubleDecker = true
        if (s.metroZ > 2.0) hasElevated = true
        if (s.structure === 'underground' || s.metroZ < -1.0) hasUnderground = true
      }

      return {
        lineId,
        totalLengthMeters,
        knots: mappedKnots,
        hasDoubleDecker,
        hasElevated,
        hasUnderground,
        tunnelProfile: fullSampler.tunnelProfile,
        stationSpecsById: fullSampler.stationSpecsById,
        sampleAt: legSampleAt,
      }
    }
  }

  return buildCoreSampler({
    lineId,
    coords,
    cumDistMeters,
    stationsById,
    profile,
  })
}

/**
 * Samples the continuous corridor elevation at an arbitrary (lon, lat) position
 * along a track polyline, returning the projected centerline distance as well so
 * callers can query directional tangent/bearing without re-projecting.
 */
export function sampleTrackElevationAtGeo(
  coords: readonly [number, number][],
  cumDistMeters: readonly number[],
  elevSampler: TrackElevationSampler | undefined,
  lon: number,
  lat: number,
): (ElevationSample & { distMeters: number }) | undefined {
  if (!elevSampler || coords.length < 2) return undefined
  const proj = projectPointToTrack(coords, cumDistMeters, lon, lat)
  return { ...elevSampler.sampleAt(proj.distMeters), distMeters: proj.distMeters }
}
