import * as THREE from 'three'
import { MercatorCoordinate, type CustomLayerInterface, type Map as MapInstance } from 'maplibre-gl'
import {
  createMapLibreThreeRenderer,
  createMeshBatcher,
  createSightlineClip,
  createThreeResourceTracker,
  poseCameraFromViewProjection,
} from '../../core/ride3d-utils.ts'
import { createShaderGate } from '../../core/shader-gate.ts'
import { dampScalar, type RideCamera, type RideLightingMode } from '../../core/tracking.ts'
import {
  buildCurvedBandGeometry,
  buildTrackFrameSampler,
  createStationSignTexture,
  buildLocalCumDist,
  smoothMetroTrackPoints,
  type LocalPoint,
  type TrackFrameSample,
  type TrackFrameSampler,
} from './metro-environment3d.ts'
import {
  METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS,
  METRO_PLATFORM_INNER_OFFSET_METERS,
  METRO_PLATFORM_OUTER_OFFSET_METERS,
  METRO_RAIL_HALF_GAUGE_METERS,
  METRO_TERMINAL_BUFFER_CLEARANCE_METERS,
  METRO_TERMINAL_CROSSOVER_LENGTH_METERS,
  METRO_TERMINAL_CROSSOVER_START_METERS,
  METRO_TERMINAL_TAIL_LENGTH_METERS,
  METRO_THIRD_RAIL_OFFSET_METERS,
  METRO_TRACK_HALF_SPACING_METERS,
} from './metro-track-geometry.ts'
import {
  buildTrackElevationSampler,
  type TrackElevationSampler,
} from './metro-elevation.ts'
import {
  buildCorridorInfrastructure,
  buildStandaloneRoadDeck,
  buildVariableZRibbon,
  createInfrastructureMaterials,
  createSharedPierGeometries,
  sampleInfrastructureFrames,
} from './metro-infrastructure3d.ts'
import { createLinesideCulling } from './metro-lineside3d.ts'
import {
  buildCorridorTunnels,
  buildUndergroundStationBox,
  createTunnelMaterials,
  createTunnelSharedGeometries,
} from './metro-tunnel3d.ts'
import { getMetroConsistSpec } from './metro-line-profiles.ts'
import { RIDE_LIGHTS } from '../city/city-atmosphere3d.ts'
import { createCityEnvironment } from '../city/city-environment3d.ts'
import { createLiveBusScene, toLiveVehicle, type LiveBus } from '../bmtc/bus-fleet3d.ts'
import { createDeckTraffic } from './metro-traffic3d.ts'
import type { ChristmasRideScene } from '../christmas/christmas-ride-scene.ts'
import type { TrackSnowTrainCarInput } from '../christmas/christmas-track-snow.ts'
import {
  buildCumulativeDistances,
  nearestCoordIndexRange,
  sliceGeoPolyline,
  type MetroLegTrackGeometry,
} from './metro-tracking.ts'
import {
  createContactShadowTexture,
  createDestinationLedTexture,
  createGroundBeamTexture,
  createHeadlightHaloTexture,
  createMetroConsistFactory,
  TRAIN_SHADOW_CASTER,
  type BuiltMetroConsist,
} from './metro-train-model.ts'
import type { MetroLine, MetroStation } from './metro.types.ts'

export type MetroRideRenderCar = {
  lat: number
  lon: number
  bearing: number
  lineId: string
  zMeters?: number
  pitchRad?: number
}

export type MetroRideTrainInstance = {
  id: string
  lineId: string
  cars: MetroRideRenderCar[]
  isSelected?: boolean
  destinationLabel?: string
}

export type MetroRideRenderState = {
  camera: RideCamera
  cars: MetroRideRenderCar[]
  activeLineId?: string
  activeLegIndex: number
  lighting?: RideLightingMode
  destinationLabel?: string
  trains?: MetroRideTrainInstance[]
  focusOrigin?: { lat: number; lon: number }
  christmasMode?: boolean
  /** Metres the camera was raised to stay above sea level; the scene is raised to match. */
  sceneLiftMeters?: number
  /** Real BMTC buses on the streets nearby. */
  buses?: readonly LiveBus[]
}

const NO_BUSES: readonly LiveBus[] = []

export type CreateRideMetroLayerOptions = {
  tracks: MetroLegTrackGeometry[]
  contextTracks?: MetroLegTrackGeometry[]
  linesById: Map<string, MetroLine>
  stationsById?: Map<string, MetroStation>
  map?: MapInstance
  isDark: boolean
  christmasMode?: boolean
  /** XYZ template of the satellite imagery shown on the ground, so that roofs match it. */
  imagery?: string
  getRideState: () => MetroRideRenderState | undefined
  onInitError?: (error: unknown) => void
}

const BMRCL_LINE_COLORS: Record<string, string> = {
  purple: '#92278E',
  green: '#4CAF47',
  yellow: '#E2B100',
  pink: '#E4317F',
}

function resolveLineColor(
  lineId: string | undefined,
  linesById: Map<string, MetroLine>,
  fallback?: string,
): string {
  if (lineId) {
    const fromMap = linesById.get(lineId)?.color
    if (fromMap) return fromMap
    const canonical = BMRCL_LINE_COLORS[lineId]
    if (canonical) return canonical
  }
  return fallback ?? '#168567'
}

const LIGHTING_PRESETS: Record<
  RideLightingMode,
  {
    ballast: number
    sleeper: number
    rail: number
    thirdRail: number
    viaduct: number
    girder: number
    parapet: number
    platform: number
    tactile: number
    canopy: number
    pillar: number
    pole: number
    windowColor: number
    windowEmissive: number
    windowEmissiveIntensity: number
    headlightIntensity: number
    taillightIntensity: number
    destLedIntensity: number
    platformLampIntensity: number
    trackLampIntensity: number
    signalGlowIntensity: number
    haloOpacity: number
    groundBeamOpacity: number
    beamOpacity: number
    shadowOpacity: number
  }
> = {
  day: {
    ballast: 0x8e897f,
    sleeper: 0x5d564d,
    rail: 0x55616e,
    thirdRail: 0x9aa4ae,
    viaduct: 0xc3beb2,
    girder: 0xb3aea2,
    parapet: 0xc9c4b8,
    platform: 0xd6d2c8,
    tactile: 0xf4bd34,
    canopy: 0xdcdcd8,
    pillar: 0xa29e94,
    pole: 0x5b6773,
    windowColor: 0x152938,
    windowEmissive: 0x000000,
    windowEmissiveIntensity: 0,
    headlightIntensity: 0.75,
    taillightIntensity: 0.75,
    destLedIntensity: 0.85,
    platformLampIntensity: 0.14,
    trackLampIntensity: 0.08,
    signalGlowIntensity: 1.1,
    haloOpacity: 0,
    groundBeamOpacity: 0,
    beamOpacity: 0,
    shadowOpacity: 0.36,
  },
  sunset: {
    ballast: 0x6a666b,
    sleeper: 0x4f4641,
    rail: 0x8e9aa6,
    thirdRail: 0xa29d9a,
    viaduct: 0xbcb8be,
    girder: 0xa19da6,
    parapet: 0xcfc8ce,
    platform: 0xd1ced4,
    tactile: 0xefb432,
    canopy: 0xe2dce0,
    pillar: 0x8d8e9a,
    pole: 0x525762,
    windowColor: 0x203547,
    windowEmissive: 0xffcb78,
    windowEmissiveIntensity: 0.34,
    headlightIntensity: 1.75,
    taillightIntensity: 1.35,
    destLedIntensity: 1.15,
    platformLampIntensity: 0.95,
    trackLampIntensity: 1.15,
    signalGlowIntensity: 1.5,
    haloOpacity: 0.45,
    groundBeamOpacity: 0.15,
    beamOpacity: 0.04,
    shadowOpacity: 0.4,
  },
  night: {
    ballast: 0x2b3640,
    sleeper: 0x1f272e,
    rail: 0xbccad8,
    thirdRail: 0x8e9ba8,
    viaduct: 0x42515f,
    girder: 0x33404c,
    parapet: 0x546574,
    platform: 0x2e3d4b,
    tactile: 0xc69628,
    canopy: 0x1f2d3a,
    pillar: 0x475766,
    pole: 0x2a3540,
    windowColor: 0x253b4d,
    windowEmissive: 0xffdda0,
    windowEmissiveIntensity: 0.78,
    headlightIntensity: 2.6,
    taillightIntensity: 1.8,
    destLedIntensity: 1.45,
    platformLampIntensity: 1.55,
    trackLampIntensity: 1.9,
    signalGlowIntensity: 1.85,
    haloOpacity: 0.92,
    groundBeamOpacity: 0.42,
    beamOpacity: 0.09,
    shadowOpacity: 0.52,
  },
}

/** Focus-train depth at which chase/orbit open the ground to look down into the tunnel. */
const SURFACE_CUTAWAY_DEPTH_M = -1.5
/** Focus-train depth at which every camera is enclosed and the surface city can be skipped. */
const FULLY_UNDERGROUND_DEPTH_M = -6
const TUNNEL_AMBIENT_SKY = new THREE.Color(0xf4f8fc)
const TUNNEL_AMBIENT_GROUND = new THREE.Color(0xb4bcc4)

/** Distance past a journey leg's end station at which the rest of the line takes over. */
const LEG_JOIN_METERS = 48

type LegRenderTrack = MetroLegTrackGeometry & { joinedStart?: boolean; joinedEnd?: boolean }

type StationSceneEntry = {
  group: THREE.Group
  detailGroup: THREE.Group
  centerX: number
  centerY: number
}

type LegSceneEntry = {
  group: THREE.Group
  anchor: MercatorCoordinate
  metres: number
  lineId: string
  minX: number
  maxX: number
  minY: number
  maxY: number
  stations: StationSceneEntry[]
  stationCenters: number[]
  detailChunks: THREE.InstancedMesh[]
  lineside: ReturnType<typeof createLinesideCulling>
  frameSampler?: TrackFrameSampler
  elevSampler?: TrackElevationSampler
}

export function createRideMetroLayer(options: CreateRideMetroLayerOptions): CustomLayerInterface {
  const {
    tracks,
    contextTracks = [],
    linesById,
    stationsById,
    map,
    isDark,
    imagery,
    getRideState,
    onInitError,
  } = options
  const scene = new THREE.Scene()
  const worldGroup = new THREE.Group()
  const trainRoot = new THREE.Group()
  scene.add(worldGroup)
  worldGroup.add(trainRoot)

  const tracker = createThreeResourceTracker()
  const { trackGeo, trackMat, trackTex, disposeAll } = tracker

  const initialMode: RideLightingMode = isDark ? 'night' : 'day'
  const preset0 = LIGHTING_PRESETS[initialMode]
  const deviceMemory =
    typeof navigator !== 'undefined'
      ? (navigator as { deviceMemory?: number }).deviceMemory
      : undefined
  const compact =
    typeof window !== 'undefined' &&
    (window.innerWidth <= 720 ||
      (navigator.hardwareConcurrency ?? 4) <= 2 ||
      (deviceMemory !== undefined && deviceMemory <= 4))

  const MAX_LEG_VISIBLE_RADIUS_M = compact ? 1100 : 1500
  const MAX_STATION_VISIBLE_RADIUS_M = compact ? 900 : 1250
  const MAX_STATION_SIGN_RADIUS_M = compact ? 260 : 380
  const MAX_TRAIN_VISIBLE_RADIUS_M = compact ? 950 : 1300
  const TRAIN_LOD1_RADIUS_M = compact ? 210 : 280
  const TRACK_DETAIL_RADIUS_M = compact ? 300 : 450
  const TRACK_DETAIL_CHUNK_SIZE = 240

  const { materials: infraMats, applyLighting: applyInfraLighting } = createInfrastructureMaterials(
    tracker,
    initialMode,
  )
  const pierGeos = createSharedPierGeometries(tracker)
  const tunnelCtrl = createTunnelMaterials(tracker, initialMode)
  const tunnelSharedGeos = createTunnelSharedGeometries(tracker)

  const ballastMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.ballast, roughness: 0.92 }),
  )
  const sleeperMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.sleeper, roughness: 0.9 }),
  )
  const railMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.rail, metalness: 0.78, roughness: 0.28 }),
  )
  const thirdRailMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: preset0.thirdRail,
      metalness: 0.55,
      roughness: 0.42,
    }),
  )
  const bracketMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xe29b24, roughness: 0.55 }),
  )
  const bufferStopMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xc92a2a, roughness: 0.55, metalness: 0.35 }),
  )
  const bufferStopGeo = trackGeo(new THREE.BoxGeometry(1.9, 0.55, 0.92))
  const viaductMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.viaduct, roughness: 0.85 }),
  )
  const girderMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.girder, roughness: 0.88 }),
  )
  const parapetMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.parapet, roughness: 0.76 }),
  )
  const platformMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.platform, roughness: 0.82 }),
  )
  const tactileMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.tactile, roughness: 0.65 }),
  )
  const canopyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: preset0.canopy,
      roughness: 0.68,
      transparent: true,
      opacity: 0.92,
    }),
  )
  const pillarMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.pillar, roughness: 0.7, metalness: 0.2 }),
  )
  const poleMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.pole, roughness: 0.55, metalness: 0.45 }),
  )
  const platformLampMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xfff3d4,
      emissive: 0xffd78a,
      emissiveIntensity: preset0.platformLampIntensity,
    }),
  )
  const trackLampGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xfff0cc,
      emissive: 0xffd27a,
      emissiveIntensity: preset0.trackLampIntensity,
    }),
  )
  const signalGreenMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x4df28a,
      emissive: 0x1ee66c,
      emissiveIntensity: preset0.signalGlowIntensity,
    }),
  )
  const signPostMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xf0eee6, roughness: 0.7 }),
  )
  const signBandMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x1c2732, roughness: 0.65 }),
  )
  const sharedSignBackMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x16222d, roughness: 0.7 }),
  )
  const lineEdgeMaterialsByLine = new Map<string, THREE.MeshStandardMaterial>()
  const getLineEdgeMaterial = (lineId: string, colorHex: string): THREE.MeshStandardMaterial => {
    const existing = lineEdgeMaterialsByLine.get(lineId)
    if (existing) return existing
    const mat = trackMat(new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.5 }))
    lineEdgeMaterialsByLine.set(lineId, mat)
    return mat
  }

  const sleeperGeo = trackGeo(new THREE.BoxGeometry(2.15, 0.26, 0.1))
  const bracketGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.16, 0.14))
  const canopyPostGeo = trackGeo(new THREE.BoxGeometry(0.26, 0.26, 3.1))
  const stationPortalPierGeo = trackGeo(new THREE.BoxGeometry(0.95, 1.15, 1.0))
  const stationCrossbeamGeo = trackGeo(new THREE.BoxGeometry(1.0, 1.25, 0.92))
  const poleMastGeo = trackGeo(new THREE.CylinderGeometry(0.08, 0.13, 4.8, 8))
  poleMastGeo.rotateX(Math.PI / 2)
  const poleArmGeo = trackGeo(new THREE.BoxGeometry(1.1, 0.1, 0.1))
  const poleHeadGeo = trackGeo(new THREE.BoxGeometry(0.44, 0.22, 0.1))
  const signalMastGeo = trackGeo(new THREE.CylinderGeometry(0.07, 0.09, 2.9, 8))
  signalMastGeo.rotateX(Math.PI / 2)
  const signalHeadGeo = trackGeo(new THREE.BoxGeometry(0.38, 0.28, 0.72))
  const signalLensGeo = trackGeo(new THREE.SphereGeometry(0.11, 8, 8))
  const signPostGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.14, 1.35))
  const signBoardGeo = trackGeo(new THREE.BoxGeometry(0.44, 0.08, 0.36))
  const signMountGeo = trackGeo(new THREE.BoxGeometry(0.08, 0.08, 0.9))
  const signPlaneGeo = trackGeo(new THREE.PlaneGeometry(3.6, 1.35))
  const roofSignGeo = trackGeo(new THREE.PlaneGeometry(5.6, 2.1))
  const roofSignCoreGeo = trackGeo(new THREE.BoxGeometry(0.05, 5.64, 2.14))

  const deckTraffic = createDeckTraffic({ compact })
  const motionQuery =
    typeof window !== 'undefined'
      ? window.matchMedia?.('(prefers-reduced-motion: reduce)')
      : undefined
  const reducedMotion = motionQuery?.matches === true

  const legEntries: LegSceneEntry[] = []
  const gradeByLineId = new Map<string, number>()
  const dummy = new THREE.Object3D()
  const builtRoadDecks = new Set<string>()
  const activeLineIds = new Set(tracks.map((t) => t.lineId))

  const sliceContextTrackOutsideActive = (
    ct: MetroLegTrackGeometry,
    activeLegs: readonly MetroLegTrackGeometry[],
  ): LegRenderTrack[] => {
    const ctCenter = ct.centerlineCoords ?? ct.coords
    const ctCenterCum = ct.centerlineCumDistMeters ?? ct.cumDistMeters
    if (ctCenter.length < 4 || activeLegs.length === 0) return []
    const activeStationIds = new Set<string>()
    const blocked: [number, number][] = []
    for (const leg of activeLegs) {
      for (const st of leg.stationCoords) activeStationIds.add(st.stationId)
      const legCenter = leg.centerlineCoords ?? leg.coords
      if (legCenter.length < 2) continue
      const a = nearestCoordIndexRange(ctCenter, legCenter[0]!, 0)
      const b = nearestCoordIndexRange(ctCenter, legCenter[legCenter.length - 1]!, 0)
      // The leg itself is drawn LEG_JOIN_METERS past both end stations
      blocked.push([
        (ctCenterCum[Math.min(a, b)] ?? 0) - LEG_JOIN_METERS,
        (ctCenterCum[Math.max(a, b)] ?? ct.totalLengthMeters) + LEG_JOIN_METERS,
      ])
    }
    blocked.sort((x, y) => x[0] - y[0])
    const ranges: [number, number][] = []
    let cursor = 0
    for (const [lo, hi] of blocked) {
      if (lo - cursor > 20) ranges.push([cursor, lo])
      cursor = Math.max(cursor, hi)
    }
    const lineEnd = ctCenterCum[ctCenter.length - 1] ?? ct.totalLengthMeters
    if (lineEnd - cursor > 20) ranges.push([cursor, lineEnd])

    return ranges.map(([baseDist, endDist], idx) => {
      const sliceCoords = sliceGeoPolyline(ctCenter, ctCenterCum, baseDist, endDist)
      const sliceCum = buildCumulativeDistances(sliceCoords)
      const sliceStations = ct.stationCoords
        .filter(
          (st) =>
            !activeStationIds.has(st.stationId) &&
            st.distMeters >= baseDist - 10 &&
            st.distMeters <= endDist + 10,
        )
        .map((st) => ({ ...st, distMeters: Math.max(0, st.distMeters - baseDist) }))
      return {
        ...ct,
        legIndex: 100 + idx,
        joinedStart: baseDist > 0,
        joinedEnd: endDist < lineEnd,
        coords: sliceCoords,
        centerlineCoords: sliceCoords,
        cumDistMeters: sliceCum,
        centerlineCumDistMeters: sliceCum,
        totalLengthMeters: sliceCum[sliceCum.length - 1] ?? 0,
        stationCoords: sliceStations,
        elevationSampler: buildTrackElevationSampler({
          lineId: ct.lineId,
          coords: sliceCoords,
          cumDistMeters: sliceCum,
          stationsById: stationsById ?? new Map<string, MetroStation>(),
          profile: ct.corridorProfile,
          fallbackGrade: ct.grade,
          fullLineCoords: ctCenter,
          fullLineCumDistMeters: ctCenterCum,
        }),
      }
    })
  }

  /** Real line geometry just beyond a journey leg's end, ordered away from the leg. */
  const lineBeyondLegEnd = (track: MetroLegTrackGeometry, atStart: boolean): [number, number][] => {
    const line = tracks.includes(track) && contextTracks.find((ct) => ct.lineId === track.lineId)
    if (!line) return []
    const leg = track.centerlineCoords ?? track.coords
    const center = line.centerlineCoords ?? line.coords
    const cum = line.centerlineCumDistMeters ?? line.cumDistMeters
    const end = cum[nearestCoordIndexRange(center, atStart ? leg[0]! : leg.at(-1)!, 0)]!
    const other = cum[nearestCoordIndexRange(center, atStart ? leg.at(-1)! : leg[0]!, 0)]!
    const beyond = end > other ? end + LEG_JOIN_METERS : end - LEG_JOIN_METERS
    if (beyond < 0 || beyond > cum.at(-1)!) return []
    const points = sliceGeoPolyline(center, cum, Math.min(end, beyond), Math.max(end, beyond))
    return (end > other ? points : points.reverse()).slice(1)
  }

  const allRenderTracks: LegRenderTrack[] = [
    ...tracks,
    ...contextTracks.flatMap((ct) =>
      activeLineIds.has(ct.lineId)
        ? sliceContextTrackOutsideActive(
            ct,
            tracks.filter((t) => t.lineId === ct.lineId),
          )
        : [ct],
    ),
  ]

  // Build each corridor leg in its own leg-local Mercator anchor using the cleaned canonical
  // centerline so both directional tracks (GO at -2.1m, RETURN at +2.1m), viaduct, piers, and
  // dual side platforms stay symmetrically aligned regardless of travel direction.
  for (const track of allRenderTracks) {
    const corridorCoords = track.centerlineCoords ?? track.coords
    const corridorCumDist = track.centerlineCumDistMeters ?? track.cumDistMeters
    if (corridorCoords.length < 2) continue
    const midCoord = corridorCoords[Math.floor(corridorCoords.length / 2)] ?? corridorCoords[0]!
    const legAnchor = MercatorCoordinate.fromLngLat(midCoord)
    const legMetres = legAnchor.meterInMercatorCoordinateUnits()
    const toLegLocal = (lon: number, lat: number): LocalPoint => {
      const m = MercatorCoordinate.fromLngLat([lon, lat])
      return {
        x: (m.x - legAnchor.x) / legMetres,
        y: (legAnchor.y - m.y) / legMetres,
      }
    }

    const legGroup = new THREE.Group()
    const rawLocalPoints = corridorCoords.map(([lon, lat]) => toLegLocal(lon, lat))
    const smoothedCore = smoothMetroTrackPoints(rawLocalPoints)

    // Extend smoothed track bed along entry/exit tangents. Operational terminal ends receive the
    // full reversing pocket + buffer clearance so trains stay on elevated viaduct rails throughout reversal.
    const lineMeta = linesById.get(track.lineId)
    const dir0First = lineMeta?.directions[0]?.stationIds[0] ?? lineMeta?.stationIds[0]
    const dir0Last = lineMeta?.directions[0]?.stationIds.at(-1) ?? lineMeta?.stationIds.at(-1)
    const firstStId = track.stationCoords[0]?.stationId
    const lastStId = track.stationCoords.at(-1)?.stationId
    const isStartTerminal = Boolean(
      !track.joinedStart && firstStId && dir0First && dir0Last && (firstStId === dir0First || firstStId === dir0Last),
    )
    const isEndTerminal = Boolean(
      !track.joinedEnd && lastStId && dir0First && dir0Last && (lastStId === dir0First || lastStId === dir0Last),
    )
    const fullTailExt =
      METRO_TERMINAL_TAIL_LENGTH_METERS + METRO_TERMINAL_BUFFER_CLEARANCE_METERS
    // A leg cut out of a longer line continues along that line, so neighbouring legs meet once
    // instead of overlapping; only real track ends run on straight.
    const toLocal = ([lon, lat]: [number, number]): LocalPoint => toLegLocal(lon, lat)
    const startPt = smoothedCore[0]!
    const endPt = smoothedCore[smoothedCore.length - 1]!
    const startLead = isStartTerminal ? [] : lineBeyondLegEnd(track, true).map(toLocal).reverse()
    const endTail = isEndTerminal ? [] : lineBeyondLegEnd(track, false).map(toLocal)
    const startExtMeters = isStartTerminal
      ? fullTailExt
      : track.joinedStart
        ? 0
        : startLead.length > 0
          ? buildLocalCumDist([...startLead, startPt]).at(-1)!
          : 48
    const endExtMeters = isEndTerminal
      ? fullTailExt
      : track.joinedEnd
        ? 0
        : endTail.length > 0
          ? buildLocalCumDist([endPt, ...endTail]).at(-1)!
          : 24

    const startNext = smoothedCore[Math.min(smoothedCore.length - 1, 1)]!
    const startDx = startNext.x - startPt.x
    const startDy = startNext.y - startPt.y
    const startLen = Math.hypot(startDx, startDy) || 1
    const entryLeadPt: LocalPoint = {
      x: startPt.x - (startDx / startLen) * startExtMeters,
      y: startPt.y - (startDy / startLen) * startExtMeters,
    }
    const endPrev = smoothedCore[Math.max(0, smoothedCore.length - 2)]!
    const endDx = endPt.x - endPrev.x
    const endDy = endPt.y - endPrev.y
    const endLen = Math.hypot(endDx, endDy) || 1
    const exitTailPt: LocalPoint = {
      x: endPt.x + (endDx / endLen) * endExtMeters,
      y: endPt.y + (endDy / endLen) * endExtMeters,
    }

    if (startLead.length === 0 && startExtMeters > 0) startLead.push(entryLeadPt)
    if (endTail.length === 0 && endExtMeters > 0) endTail.push(exitTailPt)
    const localPoints = [...startLead, ...smoothedCore, ...endTail]
    const sampler = buildTrackFrameSampler(localPoints)
    const totalLen = sampler.totalLength

    const rawElevSampler =
      track.elevationSampler ??
      buildTrackElevationSampler({
        lineId: track.lineId,
        coords: corridorCoords,
        cumDistMeters: corridorCumDist,
        stationsById: stationsById ?? new Map<string, MetroStation>(),
        profile: track.corridorProfile,
        fallbackGrade: track.grade,
      })

    // Map smoothed distance proportionally onto rawElevSampler so rails & platforms match track elevation
    const coreSmoothedLen = Math.max(1, totalLen - startExtMeters - endExtMeters)
    const distScale =
      rawElevSampler.totalLengthMeters > 1 ? rawElevSampler.totalLengthMeters / coreSmoothedLen : 1
    const legElevSampler: TrackElevationSampler = {
      lineId: rawElevSampler.lineId,
      totalLengthMeters: totalLen,
      knots: rawElevSampler.knots.map((k) => ({
        ...k,
        distMeters: k.distMeters / distScale + startExtMeters,
      })),
      hasDoubleDecker: rawElevSampler.hasDoubleDecker,
      hasElevated: rawElevSampler.hasElevated,
      hasUnderground: rawElevSampler.hasUnderground,
      tunnelProfile: rawElevSampler.tunnelProfile,
      stationSpecsById: rawElevSampler.stationSpecsById,
      sampleAt: (d: number) => rawElevSampler.sampleAt((d - startExtMeters) * distScale),
    }

    const midElev = legElevSampler.sampleAt(totalLen * 0.5).metroZ + 0.18
    if (!gradeByLineId.has(track.lineId) || rawElevSampler.hasElevated) {
      gradeByLineId.set(track.lineId, midElev)
    }

    const trackSamples = sampleInfrastructureFrames(sampler, legElevSampler, compact ? 12 : 9)
    const trackOffsets: readonly (-1 | 1)[] = [-1, 1]
    const sleeperSamples: { frame: TrackFrameSample; z: number; pitch: number; offset: number }[] = []
    const bracketSamples: { frame: TrackFrameSample; z: number; pitch: number; offset: number }[] = []
    const sleeperStep = compact ? 2.8 : 2.1

    // Central plinth / cable-trough divider between GO (-2.1m) and RETURN (+2.1m) tracks
    const dividerGeo = buildVariableZRibbon(
      trackSamples.map((s) => ({ frame: s.frame, z: s.elev.metroZ + 0.14 })),
      -0.36,
      0.36,
    )
    if (dividerGeo) legGroup.add(new THREE.Mesh(trackGeo(dividerGeo), parapetMat))

    const trackBatch = createMeshBatcher(legGroup, tracker)
    const addTrackRibbon = (zOff: number, left: number, right: number, mat: THREE.Material) =>
      trackBatch.add(
        buildVariableZRibbon(
          trackSamples.map((s) => ({ frame: s.frame, z: s.elev.metroZ + zOff })),
          left,
          right,
        ),
        mat,
      )
    for (const side of trackOffsets) {
      const centerOff = side * METRO_TRACK_HALF_SPACING_METERS
      addTrackRibbon(0.04, centerOff - 1.66, centerOff + 1.66, ballastMat)
      for (const rail of [-1, 1]) {
        const railOff = centerOff + rail * METRO_RAIL_HALF_GAUGE_METERS
        addTrackRibbon(0.18, railOff - 0.085, railOff + 0.085, railMat)
      }
      // 750V DC third-rail power conductor mounted along each track's outer edge
      const thirdRailCenter = centerOff + side * METRO_THIRD_RAIL_OFFSET_METERS
      addTrackRibbon(0.25, thirdRailCenter - 0.075, thirdRailCenter + 0.075, thirdRailMat)
    }
    trackBatch.flush()

    // Along-track order (not per side) keeps each instanced chunk spatially compact
    for (let d = 1.0; d < totalLen; d += sleeperStep) {
      const e = legElevSampler.sampleAt(d)
      const frame = sampler.sampleAt(d)
      for (const side of trackOffsets) {
        sleeperSamples.push({
          frame,
          z: e.metroZ + 0.09,
          pitch: e.pitchRad,
          offset: side * METRO_TRACK_HALF_SPACING_METERS,
        })
      }
    }
    for (let d = 3; d < totalLen; d += 6) {
      const e = legElevSampler.sampleAt(d)
      const frame = sampler.sampleAt(d)
      for (const side of trackOffsets) {
        bracketSamples.push({
          frame,
          z: e.metroZ + 0.17,
          pitch: e.pitchRad,
          offset: side * (METRO_TRACK_HALF_SPACING_METERS + METRO_THIRD_RAIL_OFFSET_METERS),
        })
      }
    }

    // Track detail is only legible nearby, so it is chunked to cull by distance and frustum
    // instead of drawing every sleeper of a 40 km line each frame.
    const legDetailChunks: THREE.InstancedMesh[] = []
    const addDetailChunks = (
      sites: typeof sleeperSamples,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
    ) => {
      for (let start = 0; start < sites.length; start += TRACK_DETAIL_CHUNK_SIZE) {
        const count = Math.min(TRACK_DETAIL_CHUNK_SIZE, sites.length - start)
        const inst = new THREE.InstancedMesh(geo, mat, count)
        for (let i = 0; i < count; i++) {
          const s = sites[start + i]!
          dummy.position.set(
            s.frame.x + s.frame.nx * s.offset,
            s.frame.y + s.frame.ny * s.offset,
            s.z,
          )
          dummy.rotation.order = 'ZXY'
          dummy.rotation.set(s.pitch, 0, s.frame.angle)
          dummy.scale.setScalar(1)
          dummy.updateMatrix()
          inst.setMatrixAt(i, dummy.matrix)
        }
        inst.instanceMatrix.needsUpdate = true
        inst.computeBoundingSphere()
        legGroup.add(inst)
        legDetailChunks.push(inst)
      }
    }
    addDetailChunks(sleeperSamples, sleeperGeo, sleeperMat)
    addDetailChunks(bracketSamples, bracketGeo, bracketMat)

    // 3D Double-track scissors crossover steel rails & end-of-track buffer stops at operational terminals
    const buildTerminalScissorsCrossover = (
      platformDist: number,
      outwardSign: 1 | -1,
    ) => {
      const xoverStart = METRO_TERMINAL_CROSSOVER_START_METERS
      const xoverLen = METRO_TERMINAL_CROSSOVER_LENGTH_METERS
      const tailLen = METRO_TERMINAL_TAIL_LENGTH_METERS
      const steps = 16

      for (const fromSign of [-1, 1] as const) {
        const fromOff = fromSign * METRO_TRACK_HALF_SPACING_METERS
        const toOff = -fromOff
        const xoverSamples: { frame: TrackFrameSample; z: number }[] = []
        for (let sIdx = 0; sIdx <= steps; sIdx++) {
          const u = sIdx / steps
          const d = Math.max(0, Math.min(totalLen, platformDist + outwardSign * (xoverStart + u * xoverLen)))
          const blend = 0.5 * (1 - Math.cos(Math.PI * u))
          const lat = fromOff + (toOff - fromOff) * blend
          const base = sampler.sampleAt(d)
          const z = legElevSampler.sampleAt(d).metroZ + 0.19
          xoverSamples.push({
            frame: {
              ...base,
              x: base.x + base.nx * lat,
              y: base.y + base.ny * lat,
            },
            z,
          })
        }
        const leftRail = buildVariableZRibbon(
          xoverSamples,
          -METRO_RAIL_HALF_GAUGE_METERS - 0.08,
          -METRO_RAIL_HALF_GAUGE_METERS + 0.08,
        )
        if (leftRail) legGroup.add(new THREE.Mesh(trackGeo(leftRail), railMat))
        const rightRail = buildVariableZRibbon(
          xoverSamples,
          METRO_RAIL_HALF_GAUGE_METERS - 0.08,
          METRO_RAIL_HALF_GAUGE_METERS + 0.08,
        )
        if (rightRail) legGroup.add(new THREE.Mesh(trackGeo(rightRail), railMat))
      }

      // Red end-of-track buffer stops on both tracks just beyond the reversing pocket apex
      const bufDist = Math.max(1, Math.min(totalLen - 1, platformDist + outwardSign * (tailLen + 10)))
      const bufFrame = sampler.sampleAt(bufDist)
      const bufZ = legElevSampler.sampleAt(bufDist).metroZ + 0.62
      for (const side of [-1, 1] as const) {
        const stopMesh = new THREE.Mesh(bufferStopGeo, bufferStopMat)
        stopMesh.position.set(
          bufFrame.x + bufFrame.nx * side * METRO_TRACK_HALF_SPACING_METERS,
          bufFrame.y + bufFrame.ny * side * METRO_TRACK_HALF_SPACING_METERS,
          bufZ,
        )
        stopMesh.rotation.z = bufFrame.angle
        legGroup.add(stopMesh)
      }
    }

    if (isStartTerminal) {
      buildTerminalScissorsCrossover(startExtMeters, -1)
    }
    if (isEndTerminal) {
      buildTerminalScissorsCrossover(totalLen - endExtMeters, 1)
    }

    // Project stations onto smoothed corridor centerline (dual side platforms flank both tracks)
    const stationInfos: {
      stationId: string
      name: string
      kannadaName?: string
      centerDist: number
    }[] = []
    for (const st of track.stationCoords) {
      const pt = toLegLocal(st.lon, st.lat)
      const proj = sampler.projectPoint(pt.x, pt.y)
      stationInfos.push({
        stationId: st.stationId,
        name: st.name,
        kannadaName: stationsById?.get(st.stationId)?.translations?.kn,
        centerDist: proj.distMeters,
      })
    }

    const nearAnyStation = (d: number, pad: number): boolean =>
      stationInfos.some((st) => Math.abs(d - st.centerDist) < pad)

    // Multi-level civil infrastructure: ground arterial road, 8m road flyover, 16m metro viaduct & piers
    buildCorridorInfrastructure({
      group: legGroup,
      tracker,
      materials: infraMats,
      pierGeos,
      sampler,
      elevSampler: legElevSampler,
      nearAnyStation,
      compact,
    })

    // Underground infrastructure: retained embankments, sloped U-trough portals, headwalls, and twin-track tunnel shells
    if (legElevSampler.hasUnderground) {
      buildCorridorTunnels({
        group: legGroup,
        tracker,
        materials: tunnelCtrl.materials,
        sharedGeos: tunnelSharedGeos,
        sampler,
        elevSampler: legElevSampler,
        samples: trackSamples,
        nearAnyStation,
        compact,
      })
    }
    deckTraffic.addCorridor({
      anchor: legAnchor,
      metres: legMetres,
      sampler,
      elevSampler: legElevSampler,
    })

    // Standalone junction ramps & cross-arterials (e.g. Silk Board Ramps, Jayadeva Bannerghatta Rd)
    for (const rd of track.corridorProfile?.roadDecks ?? []) {
      if (builtRoadDecks.has(rd.id) || rd.coords.length < 2) continue
      builtRoadDecks.add(rd.id)
      const rdLocal = smoothMetroTrackPoints(rd.coords.map(([lon, lat]) => toLegLocal(lon, lat)))
      if (rdLocal.length < 2) continue
      const rdSampler = buildTrackFrameSampler(rdLocal)
      const zVals = rd.zProfileMeters
      const zAtDist = (dist: number) => {
        if (zVals.length === 0) return 0.04
        if (zVals.length === 1) return zVals[0]!
        const u = Math.max(0, Math.min(1, dist / Math.max(1, rdSampler.totalLength)))
        const scaled = u * (zVals.length - 1)
        const idx = Math.min(zVals.length - 2, Math.floor(scaled))
        const frac = scaled - idx
        const s = frac * frac * (3 - 2 * frac)
        return zVals[idx]! + (zVals[idx + 1]! - zVals[idx]!) * s
      }
      buildStandaloneRoadDeck({
        group: legGroup,
        tracker,
        materials: infraMats,
        pierGeos,
        sampler: rdSampler,
        zAtDist,
        widthMeters: rd.widthMeters,
        role: rd.role,
        hasCrashBarrier: rd.hasCrashBarrier,
        hasPiers: rd.hasPiers,
        pillarSpacingMeters: rd.pillarSpacingMeters,
        compact,
      })
      deckTraffic.addRoadDeck({
        anchor: legAnchor,
        metres: legMetres,
        sampler: rdSampler,
        zAtDist,
        widthMeters: rd.widthMeters,
        role: rd.role,
      })
    }

    // Track-aware subdivided stations + English/Kannada signage + straddle/portal transitions
    const lineColor = resolveLineColor(track.lineId, linesById, track.color)
    const edgeMat = getLineEdgeMaterial(track.lineId, lineColor)
    const legStations: StationSceneEntry[] = []
    const canopyPosts: { x: number; y: number; z: number; angle: number }[] = []
    const stationPortalPiers: { x: number; y: number; z: number; h: number; angle: number }[] = []
    const stationCrossbeams: { x: number; y: number; z: number; w: number; angle: number }[] = []
    const signalSites: { x: number; y: number; z: number; angle: number }[] = []

    for (const st of stationInfos) {
      const halfLen = METRO_TERMINAL_CROSSOVER_START_METERS
      const dStart = Math.max(2, st.centerDist - halfLen)
      const dEnd = Math.min(totalLen - 2, st.centerDist + halfLen)
      if (dEnd - dStart < 12) continue

      const stationGroup = new THREE.Group()
      const detailGroup = new THREE.Group()
      stationGroup.add(detailGroup)
      legGroup.add(stationGroup)

      const stElev = legElevSampler.sampleAt(st.centerDist)
      const stationZ = stElev.metroZ
      const stationRoadZ = stElev.roadFlyoverZ
      const stationSpec = legElevSampler.stationSpecsById?.get(st.stationId)
      const stationIsUnderground =
        stationSpec?.infrastructureType === 'underground' ||
        (stElev.structure === 'underground' && stationZ < -1.5)
      const stationIsElevated = !stationIsUnderground && stationZ >= 2.2
      const stationIsDoubleDecker =
        !stationIsUnderground && stationRoadZ !== undefined && stationRoadZ >= 2.4

      const stepCount = Math.max(6, Math.round((dEnd - dStart) / 4))
      const samples: TrackFrameSample[] = []
      for (let i = 0; i <= stepCount; i++) {
        const d = dStart + ((dEnd - dStart) * i) / stepCount
        samples.push(sampler.sampleAt(d))
      }

      const platInner = METRO_PLATFORM_INNER_OFFSET_METERS
      const platOuter = METRO_PLATFORM_OUTER_OFFSET_METERS
      const signTex = trackTex(createStationSignTexture(st.name, st.kannadaName, lineColor))
      const signMatFront = trackMat(
        new THREE.MeshBasicMaterial({ map: signTex, side: THREE.FrontSide }),
      )

      if (stationIsUnderground) {
        buildUndergroundStationBox({
          stationGroup,
          detailGroup,
          tracker,
          materials: tunnelCtrl.materials,
          sharedGeos: tunnelSharedGeos,
          samples,
          stationZ,
          stationSpec,
          platformMat,
          edgeMat,
          tactileMat,
          signMatFront,
          signPlaneGeo,
          pillarMat,
        })
      } else {
        // Dual outer side platforms serving GO (-1) and RETURN (+1) directional tracks
        const batch = createMeshBatcher(stationGroup, tracker)
        for (const side of [-1, 1] as const) {
        const band = (
          inner: number,
          outer: number,
          z0: number,
          z1: number,
          mat: THREE.Material,
          along = samples,
        ) =>
          batch.add(
            buildCurvedBandGeometry(along, inner, outer, stationZ + z0, stationZ + z1, side),
            mat,
          )
        band(platInner, platOuter, 0, 1.06, platformMat)
        band(platInner - 0.03, platInner + 0.24, 1.04, 1.1, edgeMat)
        band(platInner + 0.28, platInner + 0.56, 1.05, 1.09, tactileMat)
        band(platInner + 0.14, platOuter + 0.22, 4.18, 4.44, canopyMat)
        band(platOuter + 0.02, platOuter + 0.22, 4.12, 4.46, edgeMat)
        band(platInner + 1.32, platInner + 1.6, 4.11, 4.17, platformLampMat, samples.slice(1, -1))

        for (const off of [-60, -40, -20, 0, 20, 40, 60]) {
          const s = sampler.sampleAt(Math.max(dStart + 2, Math.min(dEnd - 2, st.centerDist + off)))
          canopyPosts.push({
            x: s.x + s.nx * side * (platOuter - 1.25),
            y: s.y + s.ny * side * (platOuter - 1.25),
            z: stationZ + 2.6,
            angle: s.angle,
          })
        }

        // English + Kannada station nameboards facing both track & platform concourse
        for (const signOff of [-45, -15, 15, 45]) {
          const s = sampler.sampleAt(
            Math.max(dStart + 4, Math.min(dEnd - 4, st.centerDist + signOff)),
          )
          const sx = s.x + s.nx * side * (platInner + 0.57)
          const sy = s.y + s.ny * side * (platInner + 0.57)
          const boardIn = new THREE.Mesh(signPlaneGeo, signMatFront)
          boardIn.position.set(sx - s.nx * side * 0.03, sy - s.ny * side * 0.03, stationZ + 2.65)
          boardIn.rotation.order = 'ZXY'
          boardIn.rotation.z = s.angle + (side > 0 ? -Math.PI / 2 : Math.PI / 2)
          boardIn.rotation.x = Math.PI / 2
          detailGroup.add(boardIn)

          const boardOut = new THREE.Mesh(signPlaneGeo, signMatFront)
          boardOut.position.set(sx + s.nx * side * 0.03, sy + s.ny * side * 0.03, stationZ + 2.65)
          boardOut.rotation.order = 'ZXY'
          boardOut.rotation.z = s.angle + (side > 0 ? Math.PI / 2 : -Math.PI / 2)
          boardOut.rotation.x = Math.PI / 2
          detailGroup.add(boardOut)

          const mount = new THREE.Mesh(signMountGeo, pillarMat)
          mount.position.set(sx, sy, stationZ + 3.55)
          mount.rotation.z = s.angle
          detailGroup.add(mount)
        }

        // Roof-mounted back-to-back English + Kannada station signboard visible from Chase/Orbit cameras
        const midSample = sampler.sampleAt(st.centerDist)
        const rx = midSample.x + midSample.nx * side * (platOuter + 0.3)
        const ry = midSample.y + midSample.ny * side * (platOuter + 0.3)
        const roofSignOut = new THREE.Mesh(roofSignGeo, signMatFront)
        roofSignOut.position.set(
          rx + midSample.nx * side * 0.04,
          ry + midSample.ny * side * 0.04,
          stationZ + 5.15,
        )
        roofSignOut.rotation.order = 'ZXY'
        roofSignOut.rotation.z = midSample.angle + (side > 0 ? Math.PI / 2 : -Math.PI / 2)
        roofSignOut.rotation.x = Math.PI / 2
        stationGroup.add(roofSignOut)

        const roofSignIn = new THREE.Mesh(roofSignGeo, signMatFront)
        roofSignIn.position.set(
          rx - midSample.nx * side * 0.04,
          ry - midSample.ny * side * 0.04,
          stationZ + 5.15,
        )
        roofSignIn.rotation.order = 'ZXY'
        roofSignIn.rotation.z = midSample.angle + (side > 0 ? -Math.PI / 2 : Math.PI / 2)
        roofSignIn.rotation.x = Math.PI / 2
        stationGroup.add(roofSignIn)

        const roofSignCore = new THREE.Mesh(roofSignCoreGeo, sharedSignBackMat)
        roofSignCore.position.set(rx, ry, stationZ + 5.15)
        roofSignCore.rotation.z = midSample.angle
        stationGroup.add(roofSignCore)
      }
        batch.flush()
      }

      // Station-to-viaduct transition: full-width concourse deck & clear-span portal bents
      if (stationIsElevated) {
        const concourseGeo = buildCurvedBandGeometry(
          samples,
          -platOuter,
          platOuter,
          stationZ - 0.38,
          stationZ,
          1,
        )
        if (concourseGeo) stationGroup.add(new THREE.Mesh(trackGeo(concourseGeo), girderMat))

        for (const off of [-60, -40, -20, 0, 20, 40, 60]) {
          const s = sampler.sampleAt(Math.max(dStart + 2, Math.min(dEnd - 2, st.centerDist + off)))
          if (stationIsDoubleDecker) {
            const outerLat = stElev.roadWidthMeters * 0.5 + 1.15
            const colH = Math.max(2.0, stationZ - 0.25)
            stationPortalPiers.push({
              x: s.x + s.nx * outerLat,
              y: s.y + s.ny * outerLat,
              z: colH * 0.5,
              h: colH,
              angle: s.angle,
            })
            stationPortalPiers.push({
              x: s.x - s.nx * outerLat,
              y: s.y - s.ny * outerLat,
              z: colH * 0.5,
              h: colH,
              angle: s.angle,
            })
            stationCrossbeams.push({
              x: s.x,
              y: s.y,
              z: stationZ - 0.62,
              w: outerLat * 2 + 1.0,
              angle: s.angle,
            })
          } else {
            const colH = Math.max(1.5, stationZ - 0.2)
            stationPortalPiers.push({
              x: s.x + s.nx * 5.6,
              y: s.y + s.ny * 5.6,
              z: colH * 0.5,
              h: colH,
              angle: s.angle,
            })
            stationPortalPiers.push({
              x: s.x - s.nx * 5.6,
              y: s.y - s.ny * 5.6,
              z: colH * 0.5,
              h: colH,
              angle: s.angle,
            })
          }
        }
      }

      const midSample = sampler.sampleAt(st.centerDist)
      legStations.push({
        group: stationGroup,
        detailGroup,
        centerX: midSample.x,
        centerY: midSample.y,
      })

      // Approach trackside signals flanking GO (-1) and RETURN (+1) directional tracks
      if (st.centerDist > 42) {
        const sigSample = sampler.sampleAt(st.centerDist - 36)
        const sigElev = legElevSampler.sampleAt(st.centerDist - 36)
        for (const side of [-1, 1] as const) {
          signalSites.push({
            x: sigSample.x + sigSample.nx * side * 3.72,
            y: sigSample.y + sigSample.ny * side * 3.72,
            z: sigElev.metroZ,
            angle: sigSample.angle,
          })
        }
      }
    }

    if (canopyPosts.length > 0) {
      const postInst = new THREE.InstancedMesh(canopyPostGeo, pillarMat, canopyPosts.length)
      for (let i = 0; i < canopyPosts.length; i++) {
        const c = canopyPosts[i]!
        dummy.position.set(c.x, c.y, c.z)
        dummy.rotation.set(0, 0, c.angle)
        dummy.scale.setScalar(1)
        dummy.updateMatrix()
        postInst.setMatrixAt(i, dummy.matrix)
      }
      postInst.instanceMatrix.needsUpdate = true
      postInst.computeBoundingSphere()
      legGroup.add(postInst)
    }

    if (stationPortalPiers.length > 0) {
      const portalInst = new THREE.InstancedMesh(
        stationPortalPierGeo,
        viaductMat,
        stationPortalPiers.length,
      )
      for (let i = 0; i < stationPortalPiers.length; i++) {
        const p = stationPortalPiers[i]!
        dummy.position.set(p.x, p.y, p.z)
        dummy.rotation.set(0, 0, p.angle)
        dummy.scale.set(1, 1, p.h)
        dummy.updateMatrix()
        portalInst.setMatrixAt(i, dummy.matrix)
      }
      portalInst.instanceMatrix.needsUpdate = true
      portalInst.computeBoundingSphere()
      legGroup.add(portalInst)
    }

    if (stationCrossbeams.length > 0) {
      const beamInst = new THREE.InstancedMesh(
        stationCrossbeamGeo,
        girderMat,
        stationCrossbeams.length,
      )
      for (let i = 0; i < stationCrossbeams.length; i++) {
        const b = stationCrossbeams[i]!
        dummy.position.set(b.x, b.y, b.z)
        dummy.rotation.set(0, 0, b.angle)
        dummy.scale.set(b.w, 1, 1)
        dummy.updateMatrix()
        beamInst.setMatrixAt(i, dummy.matrix)
      }
      beamInst.instanceMatrix.needsUpdate = true
      beamInst.computeBoundingSphere()
      legGroup.add(beamInst)
    }

    // Trackside lighting poles & infrastructure signboards (batched InstancedMesh)
    const poleSites: { x: number; y: number; z: number; side: number; angle: number }[] = []
    const signboardSites: { x: number; y: number; z: number; angle: number }[] = []

    const poleStep = compact ? 64 : 46
    for (let d = 22; d < totalLen - 20; d += poleStep) {
      if (nearAnyStation(d, 34)) continue
      const e = legElevSampler.sampleAt(d)
      if (e.metroZ < 1.2 || e.structure === 'underground') continue
      const s = sampler.sampleAt(d)
      const side = Math.round(d / poleStep) % 2 === 0 ? 1 : -1
      const latOff =
        (e.metroZ > 1.2
          ? Math.max(METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS, e.viaductWidthMeters * 0.5) - 0.25
          : METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS - 0.25) * side
      poleSites.push({
        x: s.x + s.nx * latOff,
        y: s.y + s.ny * latOff,
        z: e.metroZ,
        side,
        angle: s.angle,
      })
    }

    for (let d = 90; d < totalLen - 60; d += 180) {
      if (nearAnyStation(d, 38)) continue
      const e = legElevSampler.sampleAt(d)
      if (e.metroZ < 1.2 || e.structure === 'underground') continue
      const s = sampler.sampleAt(d)
      signboardSites.push({
        x: s.x - s.nx * 3.72,
        y: s.y - s.ny * 3.72,
        z: e.metroZ,
        angle: s.angle,
      })
    }

    if (poleSites.length > 0) {
      const mastInst = new THREE.InstancedMesh(poleMastGeo, poleMat, poleSites.length)
      const armInst = new THREE.InstancedMesh(poleArmGeo, poleMat, poleSites.length)
      const headInst = new THREE.InstancedMesh(poleHeadGeo, trackLampGlowMat, poleSites.length)
      for (let i = 0; i < poleSites.length; i++) {
        const p = poleSites[i]!
        dummy.rotation.set(0, 0, p.angle)
        dummy.scale.setScalar(1)

        dummy.position.set(p.x, p.y, p.z + 2.4)
        dummy.updateMatrix()
        mastInst.setMatrixAt(i, dummy.matrix)

        const cosA = Math.cos(p.angle)
        dummy.position.set(
          p.x - p.side * 0.45 * cosA,
          p.y - p.side * 0.45 * Math.sin(p.angle),
          p.z + 4.75,
        )
        dummy.updateMatrix()
        armInst.setMatrixAt(i, dummy.matrix)

        dummy.position.set(
          p.x - p.side * 0.85 * cosA,
          p.y - p.side * 0.85 * Math.sin(p.angle),
          p.z + 4.68,
        )
        dummy.updateMatrix()
        headInst.setMatrixAt(i, dummy.matrix)
      }
      mastInst.instanceMatrix.needsUpdate = true
      armInst.instanceMatrix.needsUpdate = true
      headInst.instanceMatrix.needsUpdate = true
      mastInst.computeBoundingSphere()
      armInst.computeBoundingSphere()
      headInst.computeBoundingSphere()
      legGroup.add(mastInst, armInst, headInst)
    }

    if (signalSites.length > 0) {
      const sigMastInst = new THREE.InstancedMesh(signalMastGeo, poleMat, signalSites.length)
      const sigHeadInst = new THREE.InstancedMesh(signalHeadGeo, signBandMat, signalSites.length)
      const sigLensInst = new THREE.InstancedMesh(signalLensGeo, signalGreenMat, signalSites.length)
      for (let i = 0; i < signalSites.length; i++) {
        const sig = signalSites[i]!
        dummy.rotation.set(0, 0, sig.angle)
        dummy.scale.setScalar(1)

        dummy.position.set(sig.x, sig.y, sig.z + 1.45)
        dummy.updateMatrix()
        sigMastInst.setMatrixAt(i, dummy.matrix)

        dummy.position.set(sig.x, sig.y, sig.z + 2.85)
        dummy.updateMatrix()
        sigHeadInst.setMatrixAt(i, dummy.matrix)

        const sinA = Math.sin(sig.angle)
        const cosA = Math.cos(sig.angle)
        dummy.position.set(sig.x + sinA * 0.14, sig.y - cosA * 0.14, sig.z + 2.95)
        dummy.updateMatrix()
        sigLensInst.setMatrixAt(i, dummy.matrix)
      }
      sigMastInst.instanceMatrix.needsUpdate = true
      sigHeadInst.instanceMatrix.needsUpdate = true
      sigLensInst.instanceMatrix.needsUpdate = true
      sigMastInst.computeBoundingSphere()
      sigHeadInst.computeBoundingSphere()
      sigLensInst.computeBoundingSphere()
      legGroup.add(sigMastInst, sigHeadInst, sigLensInst)
    }

    if (signboardSites.length > 0) {
      const sbPostInst = new THREE.InstancedMesh(signPostGeo, signPostMat, signboardSites.length)
      const sbFaceInst = new THREE.InstancedMesh(signBoardGeo, signBandMat, signboardSites.length)
      for (let i = 0; i < signboardSites.length; i++) {
        const sb = signboardSites[i]!
        dummy.rotation.set(0, 0, sb.angle)
        dummy.scale.setScalar(1)

        dummy.position.set(sb.x, sb.y, sb.z + 0.68)
        dummy.updateMatrix()
        sbPostInst.setMatrixAt(i, dummy.matrix)

        dummy.position.set(sb.x, sb.y, sb.z + 1.25)
        dummy.updateMatrix()
        sbFaceInst.setMatrixAt(i, dummy.matrix)
      }
      sbPostInst.instanceMatrix.needsUpdate = true
      sbFaceInst.instanceMatrix.needsUpdate = true
      sbPostInst.computeBoundingSphere()
      sbFaceInst.computeBoundingSphere()
      legGroup.add(sbPostInst, sbFaceInst)
    }

    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const p of localPoints) {
      if (p.x < minX) minX = p.x
      if (p.x > maxX) maxX = p.x
      if (p.y < minY) minY = p.y
      if (p.y > maxY) maxY = p.y
    }
    for (const rd of track.corridorProfile?.roadDecks ?? []) {
      for (const [lon, lat] of rd.coords) {
        const p = toLegLocal(lon, lat)
        if (p.x < minX) minX = p.x
        if (p.x > maxX) maxX = p.x
        if (p.y < minY) minY = p.y
        if (p.y > maxY) maxY = p.y
      }
    }
    // Include standalone road decks & station canopies in leg bounding box for exact culling
    const pad = 45
    // Everything inside a leg is static; only the leg itself is re-anchored each frame.
    for (const child of legGroup.children) {
      child.traverse((obj) => {
        obj.updateMatrix()
        obj.matrixAutoUpdate = false
      })
    }
    worldGroup.add(legGroup)
    legEntries.push({
      group: legGroup,
      anchor: legAnchor,
      metres: legMetres,
      lineId: track.lineId,
      minX: minX - pad,
      maxX: maxX + pad,
      minY: minY - pad,
      maxY: maxY + pad,
      stations: legStations,
      stationCenters: stationInfos.map((st) => st.centerDist),
      detailChunks: legDetailChunks,
      lineside: createLinesideCulling(legGroup, new Set(legDetailChunks)),
      frameSampler: sampler,
      elevSampler: legElevSampler,
    })
  }

  const sightline = createSightlineClip()
  const shaders = createShaderGate()
  const city = createCityEnvironment({
    scene,
    parent: worldGroup,
    tracker,
    compact,
    imagery,
    sightline,
    map,
    onChange: () => map?.triggerRepaint(),
  })
  const liveBuses = createLiveBusScene(city.group, tracker)
  // The city draws the real streets that run below the viaducts
  infraMats.roadGround.visible = false

  // The Metro shades itself and the streets below it; phones keep the painted-on shadows
  infraMats.underShadow.visible = compact
  if (!compact) {
    for (const leg of legEntries) {
      const small = new Set<THREE.Object3D>(leg.detailChunks)
      leg.group.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return
        object.receiveShadow = true
        object.castShadow =
          !small.has(object) &&
          object.material instanceof THREE.MeshStandardMaterial &&
          !object.material.transparent
      })
    }
  }

  // Namma Metro consist pool (shared geometries & per-line stripe materials)
  const initialLineColor = resolveLineColor(tracks[0]?.lineId, linesById, tracks[0]?.color)
  const destLedTexture = trackTex(createDestinationLedTexture('NAMMA METRO'))
  const defaultDestLedTexture = trackTex(createDestinationLedTexture('NAMMA METRO'))
  const contactShadowTexture = trackTex(createContactShadowTexture())
  const groundBeamTexture = trackTex(createGroundBeamTexture())
  const haloTexture = trackTex(createHeadlightHaloTexture())

  const stripeMaterialsByLine = new Map<string, THREE.MeshStandardMaterial>()
  const getLineStripeMaterial = (lineId: string | undefined): THREE.MeshStandardMaterial => {
    const key = lineId || '__default__'
    const existing = stripeMaterialsByLine.get(key)
    if (existing) return existing
    const mat = trackMat(
      new THREE.MeshStandardMaterial({
        color: resolveLineColor(lineId, linesById, initialLineColor),
        roughness: 0.42,
        metalness: 0.14,
        vertexColors: true,
        side: THREE.DoubleSide,
      }),
    )
    stripeMaterialsByLine.set(key, mat)
    return mat
  }

  const stripeMat = getLineStripeMaterial(tracks[0]?.lineId)
  const glassMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: preset0.windowColor,
      roughness: 0.15,
      metalness: 0.24,
      emissive: preset0.windowEmissive,
      emissiveIntensity: preset0.windowEmissiveIntensity,
      vertexColors: true,
      side: THREE.DoubleSide,
    }),
  )
  const headlightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#fff8db',
      emissive: '#ffe498',
      emissiveIntensity: preset0.headlightIntensity,
      side: THREE.DoubleSide,
    }),
  )
  const taillightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#ff4d4d',
      emissive: '#d92128',
      emissiveIntensity: preset0.taillightIntensity,
      side: THREE.DoubleSide,
    }),
  )
  const destLedMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: destLedTexture,
      emissiveMap: destLedTexture,
      color: '#ffffff',
      emissive: '#ffaa33',
      emissiveIntensity: preset0.destLedIntensity,
      roughness: 0.3,
      side: THREE.DoubleSide,
    }),
  )
  const defaultDestLedMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: defaultDestLedTexture,
      emissiveMap: defaultDestLedTexture,
      color: '#ffffff',
      emissive: '#ffaa33',
      emissiveIntensity: preset0.destLedIntensity,
      roughness: 0.3,
      side: THREE.DoubleSide,
    }),
  )
  const shadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: contactShadowTexture,
      transparent: true,
      opacity: preset0.shadowOpacity,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  )
  const beamConeMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: '#fff2be',
      transparent: true,
      opacity: preset0.beamOpacity,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  )
  const groundBeamMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: groundBeamTexture,
      color: '#ffe9b0',
      transparent: true,
      opacity: preset0.groundBeamOpacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  )
  const haloMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: haloTexture,
      transparent: true,
      opacity: preset0.haloOpacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  )

  const trainMaterials = {
    body: trackMat(
      new THREE.MeshStandardMaterial({
        color: '#f2f5f8',
        roughness: 0.34,
        metalness: 0.22,
        vertexColors: true,
        side: THREE.DoubleSide,
      }),
    ),
    roof: trackMat(
      new THREE.MeshStandardMaterial({
        color: '#dce3e9',
        roughness: 0.44,
        metalness: 0.26,
        vertexColors: true,
        side: THREE.DoubleSide,
      }),
    ),
    metal: trackMat(
      new THREE.MeshStandardMaterial({
        color: '#93a4b4',
        roughness: 0.38,
        metalness: 0.62,
        vertexColors: true,
        side: THREE.DoubleSide,
      }),
    ),
    dark: trackMat(
      new THREE.MeshStandardMaterial({
        color: '#19242e',
        roughness: 0.78,
        metalness: 0.14,
        vertexColors: true,
        side: THREE.DoubleSide,
      }),
    ),
    stripe: stripeMat,
    glass: glassMat,
    headlight: headlightMat,
    taillight: taillightMat,
    destLed: destLedMat,
    collector: trackMat(
      new THREE.MeshStandardMaterial({
        color: '#d88424',
        roughness: 0.48,
        metalness: 0.2,
        vertexColors: true,
        side: THREE.DoubleSide,
      }),
    ),
    shadow: shadowMat,
    beamCone: beamConeMat,
    groundBeam: groundBeamMat,
    halo: haloMat,
  }

  const consistFactory = createMetroConsistFactory(tracker, trainMaterials)
  const MAX_POOLED_TRAINS = 64
  const consistPool: BuiltMetroConsist[] = []
  const acquireConsist = (index: number): BuiltMetroConsist => {
    while (consistPool.length <= index) {
      const isPrimary = consistPool.length === 0
      const created = consistFactory.spawnConsist({
        stripeMat,
        destLedMat: isPrimary ? destLedMat : defaultDestLedMat,
        destTexture: isPrimary ? destLedTexture : undefined,
      })
      created.setVisible(false)
      for (const group of created.carGroups) {
        trainRoot.add(group)
        group.traverse((object) => {
          if (!(object instanceof THREE.Mesh)) return
          if (object.name === TRAIN_SHADOW_CASTER) {
            object.visible = !compact
            return
          }
          object.receiveShadow = true
          object.castShadow =
            object.material instanceof THREE.MeshStandardMaterial && !object.material.transparent
        })
      }
      consistPool.push(created)
    }
    return consistPool[index]!
  }
  acquireConsist(0)

  const { atmosphere, lights } = city

  const applyLightingMode = (mode: RideLightingMode) => {
    const p = LIGHTING_PRESETS[mode]
    ballastMat.color.setHex(p.ballast)
    sleeperMat.color.setHex(p.sleeper)
    railMat.color.setHex(p.rail)
    thirdRailMat.color.setHex(p.thirdRail)
    viaductMat.color.setHex(p.viaduct)
    girderMat.color.setHex(p.girder)
    parapetMat.color.setHex(p.parapet)
    platformMat.color.setHex(p.platform)
    tactileMat.color.setHex(p.tactile)
    canopyMat.color.setHex(p.canopy)
    pillarMat.color.setHex(p.pillar)
    poleMat.color.setHex(p.pole)
    glassMat.color.setHex(p.windowColor)
    glassMat.emissive.setHex(p.windowEmissive)
    glassMat.emissiveIntensity = p.windowEmissiveIntensity
    headlightMat.emissiveIntensity = p.headlightIntensity
    taillightMat.emissiveIntensity = p.taillightIntensity
    destLedMat.emissiveIntensity = p.destLedIntensity
    defaultDestLedMat.emissiveIntensity = p.destLedIntensity
    platformLampMat.emissiveIntensity = p.platformLampIntensity
    trackLampGlowMat.emissiveIntensity = p.trackLampIntensity
    signalGreenMat.emissiveIntensity = p.signalGlowIntensity
    shadowMat.opacity = p.shadowOpacity
    beamConeMat.opacity = p.beamOpacity
    groundBeamMat.opacity = p.groundBeamOpacity
    haloMat.opacity = p.haloOpacity
    applyInfraLighting(mode)
    tunnelCtrl.applyLighting(mode)

    for (let i = 0; i < consistPool.length; i++) {
      const c = consistPool[i]!
      const allowBeams = i === 0
      c.setHeadlightsVisible(
        allowBeams && p.beamOpacity > 0,
        allowBeams && p.groundBeamOpacity > 0,
        p.haloOpacity > 0,
      )
    }
  }

  applyLightingMode(initialMode)

  const camera = new THREE.Camera()
  const viewProjection = new THREE.Matrix4()
  const eye = new THREE.Vector3()
  const translate = new THREE.Matrix4()
  const scale = new THREE.Matrix4()
  let renderer: THREE.WebGLRenderer | undefined
  // Loaded on first use, so Christmas Mode costs nothing while it stays off
  let christmasModule: typeof import('../christmas/christmas-ride-scene.ts') | undefined
  let christmasRequested = false
  let christmas: ChristmasRideScene | undefined
  const loadChristmas = () => {
    if (christmasRequested) return
    christmasRequested = true
    import('../christmas/christmas-ride-scene.ts').then(
      (module) => {
        christmasModule = module
        map?.triggerRepaint()
      },
      (error: unknown) => console.warn('Christmas Mode could not be loaded in 3D:', error),
    )
  }
  const sightTrain = { front: new THREE.Vector3(), rear: new THREE.Vector3(), spread: 24 }
  const snowCarsBuf: TrackSnowTrainCarInput[] = []
  let lastLightingMode: RideLightingMode | undefined
  const resolveCarElevation = (
    carMerc: MercatorCoordinate,
    lineId: string,
    bearingDeg: number,
  ): { zMeters: number; pitchRad: number } => {
    let bestLeg: LegSceneEntry | undefined
    let bestDistSq = Infinity
    let bestTrackDist = 0
    for (const entry of legEntries) {
      if (entry.lineId !== lineId || !entry.frameSampler || !entry.elevSampler) continue
      const lx = (carMerc.x - entry.anchor.x) / entry.metres
      const ly = (entry.anchor.y - carMerc.y) / entry.metres
      const nearX = Math.max(entry.minX, Math.min(lx, entry.maxX))
      const nearY = Math.max(entry.minY, Math.min(ly, entry.maxY))
      if ((lx - nearX) ** 2 + (ly - nearY) ** 2 > 180 * 180) continue
      const proj = entry.frameSampler.projectPoint(lx, ly)
      if (proj.distSq < bestDistSq) {
        bestDistSq = proj.distSq
        bestLeg = entry
        bestTrackDist = proj.distMeters
      }
    }
    if (bestLeg?.elevSampler && bestLeg.frameSampler && bestDistSq < 180 * 180) {
      const e = bestLeg.elevSampler.sampleAt(bestTrackDist)
      const f = bestLeg.frameSampler.sampleAt(bestTrackDist)
      const rad = (bearingDeg * Math.PI) / 180
      const dot = Math.sin(rad) * f.dx + Math.cos(rad) * f.dy
      return {
        zMeters: e.metroZ + 0.18,
        pitchRad: dot >= 0 ? e.pitchRad : -e.pitchRad,
      }
    }
    return {
      zMeters: gradeByLineId.get(lineId) ?? 0.36,
      pitchRad: 0,
    }
  }

  let lastRenderNowMs = 0
  let surfaceHeight: number | undefined
  let lastTunnelLight = 0
  let smoothedBaseZ = tracks[0]?.elevationSampler
    ? tracks[0].elevationSampler.sampleAt(0).metroZ + 0.18
    : tracks[0]?.grade === 'elevated'
      ? 10.18
      : 0.36

  const fallbackTrainList: MetroRideTrainInstance[] = [
    { id: '__primary__', lineId: tracks[0]?.lineId ?? '', cars: [], isSelected: false },
  ]
  const orderedTrainsBuf: MetroRideTrainInstance[] = []
  const maxLegVisSq = MAX_LEG_VISIBLE_RADIUS_M * MAX_LEG_VISIBLE_RADIUS_M
  const maxStationVisSq = MAX_STATION_VISIBLE_RADIUS_M * MAX_STATION_VISIBLE_RADIUS_M
  const maxStationSignSq = MAX_STATION_SIGN_RADIUS_M * MAX_STATION_SIGN_RADIUS_M
  const maxTrainVisSq = MAX_TRAIN_VISIBLE_RADIUS_M * MAX_TRAIN_VISIBLE_RADIUS_M
  const trainLod1Sq = TRAIN_LOD1_RADIUS_M * TRAIN_LOD1_RADIUS_M

  return {
    id: 'metro-ride-3d',
    type: 'custom',
    renderingMode: '3d',
    onAdd(mapInstance, gl) {
      try {
        renderer = createMapLibreThreeRenderer(mapInstance, gl)
        renderer.shadowMap.enabled = !compact
      } catch (error) {
        console.warn('The 3D Metro environment could not be initialized:', error)
        onInitError?.(error)
      }
    },
    render(_gl, args) {
      if (!renderer) return
      const state = getRideState()
      if (!state) return

      const hasTrainList = Boolean(state.trains && state.trains.length > 0)
      if (!hasTrainList && state.cars.length === 0) return

      const lightingMode = state.lighting ?? (isDark ? 'night' : 'day')
      const lightingChanged = lightingMode !== lastLightingMode
      if (lightingChanged) {
        lastLightingMode = lightingMode
        applyLightingMode(lightingMode)
      }
      const preset = LIGHTING_PRESETS[lightingMode]

      let trainsToRender: readonly MetroRideTrainInstance[]
      if (hasTrainList) {
        trainsToRender = state.trains!
      } else {
        fallbackTrainList[0]!.lineId = state.activeLineId ?? state.cars[0]?.lineId ?? ''
        fallbackTrainList[0]!.cars = state.cars
        fallbackTrainList[0]!.isSelected = false
        fallbackTrainList[0]!.destinationLabel = state.destinationLabel
        trainsToRender = fallbackTrainList
      }

      const selectedTrain =
        trainsToRender.find((t) => t.isSelected && t.cars.length > 0) ??
        trainsToRender.find((t) => t.cars.length > 0)
      const anchorGeo =
        state.focusOrigin ??
        (selectedTrain?.cars[0]
          ? { lat: selectedTrain.cars[0].lat, lon: selectedTrain.cars[0].lon }
          : state.cars[0]
            ? { lat: state.cars[0].lat, lon: state.cars[0].lon }
            : undefined)
      if (!anchorGeo) return

      const activeTrack = tracks[state.activeLegIndex]
      const focusLineId = selectedTrain?.lineId || state.activeLineId || state.cars[0]?.lineId
      const leadCar0 = selectedTrain?.cars[0] ?? state.cars[0]
      const focusLeadMerc = leadCar0
        ? MercatorCoordinate.fromLngLat([leadCar0.lon, leadCar0.lat])
        : undefined
      const focusLeadElev =
        leadCar0 && focusLeadMerc && focusLineId
          ? leadCar0.zMeters !== undefined
            ? { zMeters: leadCar0.zMeters, pitchRad: leadCar0.pitchRad ?? 0 }
            : resolveCarElevation(focusLeadMerc, focusLineId, leadCar0.bearing)
          : undefined
      const targetBaseZ =
        focusLeadElev !== undefined
          ? focusLeadElev.zMeters
          : activeTrack?.grade === 'elevated'
            ? 10.18
            : (gradeByLineId.get(focusLineId ?? '') ?? 0.36)
      const renderNowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const frameSec = lastRenderNowMs > 0 ? (renderNowMs - lastRenderNowMs) / 1000 : 0
      const renderDtSec =
        lastRenderNowMs > 0
          ? Math.min(0.05, Math.max(0.001, (renderNowMs - lastRenderNowMs) / 1000))
          : 1 / 60
      lastRenderNowMs = renderNowMs
      smoothedBaseZ = dampScalar(smoothedBaseZ, targetBaseZ, 10, renderDtSec)

      // Use focused train as floating Mercator origin so train + camera stay near (0,0,0)
      // with full float32 precision and zero drift across long corridors.
      const frameOrigin = MercatorCoordinate.fromLngLat([anchorGeo.lon, anchorGeo.lat])
      const frameMetres = frameOrigin.meterInMercatorCoordinateUnits()

      for (const leg of legEntries) {
        const legScale = leg.metres / frameMetres
        const offX = (leg.anchor.x - frameOrigin.x) / frameMetres
        const offY = (frameOrigin.y - leg.anchor.y) / frameMetres
        const nearX = Math.max(offX + leg.minX * legScale, Math.min(0, offX + leg.maxX * legScale))
        const nearY = Math.max(offY + leg.minY * legScale, Math.min(0, offY + leg.maxY * legScale))
        const legVisible = nearX * nearX + nearY * nearY <= maxLegVisSq
        leg.group.visible = legVisible
        if (!legVisible) continue

        leg.group.position.set(offX, offY, 0)
        leg.group.scale.setScalar(legScale)
        leg.lineside.update(-offX / legScale, -offY / legScale)

        for (const st of leg.stations) {
          const sx = offX + st.centerX * legScale
          const sy = offY + st.centerY * legScale
          const stDistSq = sx * sx + sy * sy
          const stVisible = stDistSq <= maxStationVisSq
          st.group.visible = stVisible
          if (stVisible) {
            st.detailGroup.visible = stDistSq <= maxStationSignSq
          }
        }
        for (const chunk of leg.detailChunks) {
          const { center, radius } = chunk.boundingSphere!
          const reach = TRACK_DETAIL_RADIUS_M + radius
          const cx = offX + center.x * legScale
          const cy = offY + center.y * legScale
          chunk.visible = cx * cx + cy * cy <= reach * reach
        }
      }

      // Underground, chase/orbit look down into the tunnel: the city sinks away and the ground opens.
      const focusZ = focusLeadElev?.zMeters ?? targetBaseZ
      const insideCab = state.camera === 'front' || state.camera === 'window'
      const openGround = !insideCab && focusZ < SURFACE_CUTAWAY_DEPTH_M
      tunnelCtrl.materials.groundLid.visible = !openGround
      const surfaceTarget = openGround || focusZ < FULLY_UNDERGROUND_DEPTH_M ? 0 : 1
      surfaceHeight =
        surfaceHeight === undefined || reducedMotion
          ? surfaceTarget
          : dampScalar(surfaceHeight, surfaceTarget, 6, renderDtSec)
      const surfaceVisible = surfaceHeight > 0.02
      const buses = surfaceVisible ? (state.buses ?? NO_BUSES) : NO_BUSES
      const isFestive = (state.christmasMode ?? options.christmasMode) === true
      liveBuses.update(
        buses,
        {
          origin: frameOrigin,
          metres: frameMetres,
          dtSec: renderDtSec,
          reducedMotion,
          festive: isFestive,
          lighting: lightingMode,
          eye,
        },
        () => true,
      )
      city.update({
        renderer,
        frameOrigin,
        frameMetres,
        lighting: lightingMode,
        dtSec: renderDtSec,
        frameSec,
        eye,
        baseZ: smoothedBaseZ,
        rise: surfaceHeight,
        snowy: isFestive,
        still: reducedMotion,
        live: buses.map(toLiveVehicle),
        draw(fleet) {
          deckTraffic.draw(fleet.add, frameOrigin, frameMetres, reducedMotion ? 0 : renderNowMs / 1000)
          liveBuses.addShadows(fleet)
        },
      })
      infraMats.underShadow.visible = !city.hasShadows()

      // Tunnels are evenly lit whatever the time of day: fade daylight out, neutral ambient in.
      const tunnelLight = Math.max(0, Math.min(1, (-2 - smoothedBaseZ) / 4))
      if (tunnelLight !== lastTunnelLight || lightingChanged) {
        lastTunnelLight = tunnelLight
        const { hemi, sun } = lights
        const daylight = RIDE_LIGHTS[lightingMode]
        hemi.color.setHex(daylight.hemiSky).lerp(TUNNEL_AMBIENT_SKY, tunnelLight)
        hemi.groundColor.setHex(daylight.hemiGround).lerp(TUNNEL_AMBIENT_GROUND, tunnelLight)
        hemi.intensity = daylight.hemiIntensity + (2.4 - daylight.hemiIntensity) * tunnelLight
        sun.intensity = daylight.sunIntensity * (1 - 0.75 * tunnelLight)
        atmosphere.setDaylight(1 - 0.8 * tunnelLight)
      }

      if (!(state.christmasMode ?? options.christmasMode)) {
        christmas?.dispose()
        christmas = undefined
      } else if (!christmasModule) {
        loadChristmas()
      } else {
        christmas ??= christmasModule.createChristmasRideScene({
          renderer,
          scene,
          camera,
          worldGroup,
          legs: legEntries,
          cityGroup: city.blocks,
          lighting: lightingMode,
          reducedMotion: motionQuery?.matches === true,
          compact,
        })
      }

      // Smoothly boost train headlight illumination when inside underground tunnels even during day mode
      const inTunnel = focusLeadElev !== undefined ? focusLeadElev.zMeters < -0.5 : targetBaseZ < -0.5
      // The beam cone reads as fog outdoors but as a hard-edged box against tunnel walls
      const effectiveBeamOpacity = inTunnel ? 0 : preset.beamOpacity
      const effectiveGroundBeamOpacity = inTunnel
        ? Math.max(preset.groundBeamOpacity, 0.36)
        : preset.groundBeamOpacity
      const effectiveHaloOpacity = inTunnel ? Math.max(preset.haloOpacity, 0.78) : preset.haloOpacity
      const effectiveHeadlightIntensity = inTunnel
        ? Math.max(preset.headlightIntensity, 2.3)
        : preset.headlightIntensity
      if (beamConeMat.opacity !== effectiveBeamOpacity) beamConeMat.opacity = effectiveBeamOpacity
      if (groundBeamMat.opacity !== effectiveGroundBeamOpacity) {
        groundBeamMat.opacity = effectiveGroundBeamOpacity
      }
      if (haloMat.opacity !== effectiveHaloOpacity) haloMat.opacity = effectiveHaloOpacity
      if (headlightMat.emissiveIntensity !== effectiveHeadlightIntensity) {
        headlightMat.emissiveIntensity = effectiveHeadlightIntensity
      }

      snowCarsBuf.length = 0
      if (state.camera === 'map') {
        trainRoot.visible = false
      } else {
        trainRoot.visible = true

        // Reuse buffer to avoid per-frame array allocations; place selected train at slot 0.
        orderedTrainsBuf.length = 0
        if (selectedTrain) {
          orderedTrainsBuf.push(selectedTrain)
          for (let i = 0; i < trainsToRender.length; i++) {
            const t = trainsToRender[i]!
            if (t !== selectedTrain) orderedTrainsBuf.push(t)
          }
        } else {
          for (let i = 0; i < trainsToRender.length; i++) {
            orderedTrainsBuf.push(trainsToRender[i]!)
          }
        }

        const renderCount = Math.min(MAX_POOLED_TRAINS, orderedTrainsBuf.length)
        let poolIdx = 0
        for (let idx = 0; idx < renderCount; idx++) {
          const train = orderedTrainsBuf[idx]!
          if (train.cars.length === 0) continue

          const leadPose = train.cars[0]!
          const isPrimary = idx === 0
          const leadMerc =
            isPrimary && focusLeadMerc && leadPose === leadCar0
              ? focusLeadMerc
              : MercatorCoordinate.fromLngLat([leadPose.lon, leadPose.lat])
          const leadWx = (leadMerc.x - frameOrigin.x) / frameMetres
          const leadWy = (frameOrigin.y - leadMerc.y) / frameMetres
          const leadDistSq = leadWx * leadWx + leadWy * leadWy
          if (!isPrimary && !train.isSelected && leadDistSq > maxTrainVisSq) continue

          const consist = acquireConsist(poolIdx++)
          const lineId = train.lineId || leadPose.lineId || ''
          const useLowLod = !isPrimary && !train.isSelected && leadDistSq > trainLod1Sq
          consist.setLod(useLowLod ? 1 : 0)
          consist.setStripeMaterial(getLineStripeMaterial(lineId))
          consist.setVariant(getMetroConsistSpec(lineId).variant)
          // Hide the stretched mint-green selection ring under the active train in 3D view.
          consist.setSelected(false)
          consist.setVisible(true)

          if (isPrimary) {
            const label = train.destinationLabel ?? state.destinationLabel
            if (label) consist.updateDestinationText(label)
            consist.setHeadlightsVisible(
              effectiveBeamOpacity > 0,
              effectiveGroundBeamOpacity > 0,
              effectiveHaloOpacity > 0,
            )
          } else {
            const otherInTunnel =
              leadPose.zMeters !== undefined
                ? leadPose.zMeters < -0.5
                : (gradeByLineId.get(lineId) ?? 0) < -0.5
            consist.setHeadlightsVisible(
              false,
              false,
              !useLowLod && (preset.haloOpacity > 0 || otherInTunnel),
            )
          }

          const trainScale = leadMerc.meterInMercatorCoordinateUnits() / frameMetres
          if (isPrimary) {
            sightTrain.front = consist.carGroups[0]!.position
            sightTrain.rear = consist.carGroups[consist.carGroups.length - 1]!.position
          }
          for (let i = 0; i < consist.carGroups.length; i++) {
            const carPose = train.cars[i] ?? train.cars[train.cars.length - 1]!
            const carMerc =
              i === 0 ? leadMerc : MercatorCoordinate.fromLngLat([carPose.lon, carPose.lat])
            const carMesh = consist.carGroups[i]!
            const poseElev =
              i === 0 && isPrimary && focusLeadElev && carPose === leadCar0
                ? focusLeadElev
                : carPose.zMeters !== undefined
                  ? { zMeters: carPose.zMeters, pitchRad: carPose.pitchRad ?? 0 }
                  : resolveCarElevation(carMerc, lineId, carPose.bearing)
            const carX = i === 0 ? leadWx : (carMerc.x - frameOrigin.x) / frameMetres
            const carY = i === 0 ? leadWy : (frameOrigin.y - carMerc.y) / frameMetres
            carMesh.position.set(carX, carY, poseElev.zMeters * trainScale)
            carMesh.scale.setScalar(trainScale)
            carMesh.rotation.order = 'ZXY'
            carMesh.rotation.set(poseElev.pitchRad, 0, -(carPose.bearing * Math.PI) / 180)

            if (christmas) {
              snowCarsBuf.push({
                lat: carPose.lat,
                lon: carPose.lon,
                localX: carX,
                localY: carY,
                bearing: carPose.bearing,
                zMeters: poseElev.zMeters,
                carKey: `${train.id}:${i}`,
                isLead: i === 0,
              })
            }
          }
        }

        for (let idx = poolIdx; idx < consistPool.length; idx++) {
          consistPool[idx]!.setVisible(false)
        }
      }

      translate.makeTranslation(
        frameOrigin.x,
        frameOrigin.y,
        frameOrigin.z + (state.sceneLiftMeters ?? 0) * frameMetres,
      )
      scale.makeScale(frameMetres, -frameMetres, frameMetres)
      viewProjection
        .fromArray(args.defaultProjectionData.mainMatrix)
        .multiply(translate)
        .multiply(scale)
      poseCameraFromViewProjection(camera, viewProjection)
      // Buildings and trees between the camera and the train open up so the train stays in view
      sightline.aim(
        eye.setFromMatrixPosition(camera.matrixWorld),
        !insideCab && surfaceVisible,
        sightTrain,
      )

      christmas?.update({
        timeSec: renderNowMs / 1000,
        dtSec: renderDtSec,
        lighting: lightingMode,
        reducedMotion: motionQuery?.matches === true,
        frameOrigin,
        frameMetres,
        baseZMeters: smoothedBaseZ,
        cars: snowCarsBuf,
        projectLonLat: (lon, lat) => {
          const m = MercatorCoordinate.fromLngLat([lon, lat])
          return {
            x: (m.x - frameOrigin.x) / frameMetres,
            y: (frameOrigin.y - m.y) / frameMetres,
          }
        },
        focus:
          leadCar0 && focusLeadMerc
            ? {
                x: (focusLeadMerc.x - frameOrigin.x) / frameMetres,
                y: (frameOrigin.y - focusLeadMerc.y) / frameMetres,
                bearing: leadCar0.bearing,
              }
            : undefined,
        surfaceVisible,
        trainsVisible: trainRoot.visible,
        consists: consistPool,
        projection: viewProjection,
        viewportWidth: renderer.domElement.width,
        viewportHeight: renderer.domElement.height,
      })

      renderer.resetState()
      renderer.clearDepth()
      // Drawing the shadow map restores the renderer's own viewport, so keep that at the map's size
      const { width, height } = renderer.domElement
      renderer.setViewport(0, 0, width, height)
      shaders.render(renderer, scene, camera)
    },
    onRemove() {
      for (const c of consistPool) {
        c.setVisible(false)
        for (const group of c.carGroups) trainRoot.remove(group)
      }
      consistPool.length = 0
      stripeMaterialsByLine.clear()
      lineEdgeMaterialsByLine.clear()
      christmas?.dispose()
      christmas = undefined
      liveBuses.dispose()
      city.dispose()
      scene.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) obj.dispose()
      })
      disposeAll()
      renderer?.dispose()
      renderer = undefined
    },
  }
}
