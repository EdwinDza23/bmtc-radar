import * as THREE from 'three'
import { MercatorCoordinate, type CustomLayerInterface, type Map as MapInstance } from 'maplibre-gl'
import {
  createMapLibreThreeRenderer,
  createThreeResourceTracker,
} from '../../core/ride3d-utils.ts'
import type { RideCamera, RideLightingMode } from '../../core/tracking.ts'
import {
  buildCurvedBandGeometry,
  buildTrackFrameSampler,
  chooseClearPlatformSide,
  createMetroUrbanEnvironment,
  createStationSignTexture,
  smoothMetroTrackPoints,
  type LocalPoint,
  type TrackFrameSample,
} from './metro-environment3d.ts'
import type { MetroLegTrackGeometry } from './metro-tracking.ts'
import {
  createContactShadowTexture,
  createDestinationLedTexture,
  createGroundBeamTexture,
  createHeadlightHaloTexture,
  createMetroConsistFactory,
  type BuiltMetroConsist,
} from './metro-train-model.ts'
import type { MetroLine, MetroStation } from './metro.types.ts'

export type MetroRideRenderCar = {
  lat: number
  lon: number
  bearing: number
  lineId: string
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
}

export type CreateRideMetroLayerOptions = {
  tracks: MetroLegTrackGeometry[]
  linesById: Map<string, MetroLine>
  stationsById?: Map<string, MetroStation>
  map?: MapInstance
  isDark: boolean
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

function buildRibbonGeometry(
  points: readonly LocalPoint[],
  halfWidth: number,
  lateralOffset: number,
  z: number,
): THREE.BufferGeometry | null {
  if (points.length < 2) return null

  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []

  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)]!
    const next = points[Math.min(points.length - 1, i + 1)]!
    const dx = next.x - prev.x
    const dy = next.y - prev.y
    const len = Math.hypot(dx, dy) || 1
    const nx = dy / len
    const ny = -dx / len

    const cx = points[i]!.x + nx * lateralOffset
    const cy = points[i]!.y + ny * lateralOffset

    positions.push(cx - nx * halfWidth, cy - ny * halfWidth, z)
    positions.push(cx + nx * halfWidth, cy + ny * halfWidth, z)
    normals.push(0, 0, 1, 0, 0, 1)

    if (i > 0) {
      const base = (i - 1) * 2
      indices.push(base, base + 1, base + 2)
      indices.push(base + 1, base + 3, base + 2)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geometry.setIndex(indices)
  geometry.computeBoundingSphere()
  return geometry
}

/**
 * Builds a tapered concrete box-girder spine underneath an elevated viaduct deck.
 */
function buildBoxGirderSpine(
  points: readonly LocalPoint[],
  topHalfW: number,
  botHalfW: number,
  zTop: number,
  zBot: number,
): THREE.BufferGeometry | null {
  if (points.length < 2) return null
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []

  const pushQuad = (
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

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i]!
    const p1 = points[i + 1]!
    const prev = points[Math.max(0, i - 1)]!
    const next = points[Math.min(points.length - 1, i + 2)]!
    const dx0 = p1.x - prev.x
    const dy0 = p1.y - prev.y
    const len0 = Math.hypot(dx0, dy0) || 1
    const nx0 = dy0 / len0
    const ny0 = -dx0 / len0

    const dx1 = next.x - p0.x
    const dy1 = next.y - p0.y
    const len1 = Math.hypot(dx1, dy1) || 1
    const nx1 = dy1 / len1
    const ny1 = -dx1 / len1

    const t0L: [number, number, number] = [p0.x - nx0 * topHalfW, p0.y - ny0 * topHalfW, zTop]
    const t0R: [number, number, number] = [p0.x + nx0 * topHalfW, p0.y + ny0 * topHalfW, zTop]
    const t1L: [number, number, number] = [p1.x - nx1 * topHalfW, p1.y - ny1 * topHalfW, zTop]
    const t1R: [number, number, number] = [p1.x + nx1 * topHalfW, p1.y + ny1 * topHalfW, zTop]

    const b0L: [number, number, number] = [p0.x - nx0 * botHalfW, p0.y - ny0 * botHalfW, zBot]
    const b0R: [number, number, number] = [p0.x + nx0 * botHalfW, p0.y + ny0 * botHalfW, zBot]
    const b1L: [number, number, number] = [p1.x - nx1 * botHalfW, p1.y - ny1 * botHalfW, zBot]
    const b1R: [number, number, number] = [p1.x + nx1 * botHalfW, p1.y + ny1 * botHalfW, zBot]

    // Left sloped girder wall
    pushQuad(b0L, t0L, t1L, b1L, -nx0 * 0.85, -ny0 * 0.85, -0.52)
    // Right sloped girder wall
    pushQuad(t0R, b0R, b1R, t1R, nx0 * 0.85, ny0 * 0.85, -0.52)
    // Bottom soffit
    pushQuad(b0R, b0L, b1L, b1R, 0, 0, -1)
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setIndex(indices)
  geo.computeBoundingSphere()
  return geo
}

const LIGHTING_PRESETS: Record<
  RideLightingMode,
  {
    hemiSky: number
    hemiGround: number
    hemiIntensity: number
    sunColor: number
    sunIntensity: number
    sunPos: [number, number, number]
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
    hemiSky: 0xf1f7ff,
    hemiGround: 0x576659,
    hemiIntensity: 2.25,
    sunColor: 0xfffaf2,
    sunIntensity: 2.4,
    sunPos: [-35, -40, 68],
    ballast: 0x7c8589,
    sleeper: 0x5d564d,
    rail: 0x55616e,
    thirdRail: 0x9aa4ae,
    viaduct: 0xcfd5da,
    girder: 0xb7bec4,
    parapet: 0xe1e6ea,
    platform: 0xe6e9ec,
    tactile: 0xf4bd34,
    canopy: 0xf2f5f7,
    pillar: 0x9ba7b3,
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
    hemiSky: 0xffe2c6,
    hemiGround: 0x4c4054,
    hemiIntensity: 1.95,
    sunColor: 0xffc691,
    sunIntensity: 2.25,
    sunPos: [-65, -18, 26],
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
    hemiSky: 0x6e8cb8,
    hemiGround: 0x1a2430,
    hemiIntensity: 1.38,
    sunColor: 0xa4c3ff,
    sunIntensity: 1.2,
    sunPos: [-25, -35, 55],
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

type LegSceneEntry = {
  group: THREE.Group
  anchor: MercatorCoordinate
  metres: number
}

export function createRideMetroLayer(options: CreateRideMetroLayerOptions): CustomLayerInterface {
  const { tracks, linesById, stationsById, map, isDark, getRideState, onInitError } = options
  const scene = new THREE.Scene()
  const worldGroup = new THREE.Group()
  const trainRoot = new THREE.Group()
  scene.add(worldGroup)
  worldGroup.add(trainRoot)

  const tracker = createThreeResourceTracker()
  const { trackGeo, trackMat, trackTex, disposeAll } = tracker

  const initialMode: RideLightingMode = isDark ? 'night' : 'day'
  const preset0 = LIGHTING_PRESETS[initialMode]
  const compact =
    typeof window !== 'undefined' &&
    (window.innerWidth <= 720 || (navigator.hardwareConcurrency ?? 4) <= 2)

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

  const sleeperGeo = trackGeo(new THREE.BoxGeometry(2.15, 0.26, 0.1))
  const bracketGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.16, 0.14))
  const pierColGeo = trackGeo(new THREE.CylinderGeometry(0.88, 1.02, 3.4, 12))
  pierColGeo.rotateX(Math.PI / 2)
  const pierCapGeo = trackGeo(new THREE.BoxGeometry(4.55, 1.35, 0.72))
  const pierPlinthGeo = trackGeo(new THREE.BoxGeometry(2.55, 2.2, 0.42))
  const canopyPostGeo = trackGeo(new THREE.BoxGeometry(0.26, 0.26, 3.1))
  const stationPortalPierGeo = trackGeo(new THREE.BoxGeometry(0.95, 1.15, 4.3))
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

  const legEntries: LegSceneEntry[] = []
  const gradeByLineId = new Map<string, number>()
  const dummy = new THREE.Object3D()

  // Build each corridor leg in its own leg-local Mercator anchor to avoid coordinate drift
  // and float32 precision loss across long Metro lines.
  for (const track of tracks) {
    if (track.coords.length < 2) continue
    const midCoord = track.coords[Math.floor(track.coords.length / 2)] ?? track.coords[0]!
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
    const rawLocalPoints = track.coords.map(([lon, lat]) => toLegLocal(lon, lat))
    const smoothedCore = smoothMetroTrackPoints(rawLocalPoints)

    // Extend smoothed track bed 48m behind start & 24m past end along entry/exit tangents
    const startPt = smoothedCore[0]!
    const startNext = smoothedCore[Math.min(smoothedCore.length - 1, 1)]!
    const startDx = startNext.x - startPt.x
    const startDy = startNext.y - startPt.y
    const startLen = Math.hypot(startDx, startDy) || 1
    const entryLeadPt: LocalPoint = {
      x: startPt.x - (startDx / startLen) * 48,
      y: startPt.y - (startDy / startLen) * 48,
    }
    const endPt = smoothedCore[smoothedCore.length - 1]!
    const endPrev = smoothedCore[Math.max(0, smoothedCore.length - 2)]!
    const endDx = endPt.x - endPrev.x
    const endDy = endPt.y - endPrev.y
    const endLen = Math.hypot(endDx, endDy) || 1
    const exitTailPt: LocalPoint = {
      x: endPt.x + (endDx / endLen) * 24,
      y: endPt.y + (endDy / endLen) * 24,
    }

    const localPoints = [entryLeadPt, ...smoothedCore, exitTailPt]
    const sampler = buildTrackFrameSampler(localPoints)
    const totalLen = sampler.totalLength

    const isElevated = track.grade === 'elevated'
    const baseZ = isElevated ? 4.5 : 0.18
    if (!gradeByLineId.has(track.lineId) || isElevated) {
      gradeByLineId.set(track.lineId, isElevated ? 4.68 : 0.36)
    }

    const bedGeo = buildRibbonGeometry(localPoints, 1.68, 0, baseZ + 0.04)
    if (bedGeo) legGroup.add(new THREE.Mesh(trackGeo(bedGeo), ballastMat))

    const leftRail = buildRibbonGeometry(localPoints, 0.085, -0.72, baseZ + 0.18)
    if (leftRail) legGroup.add(new THREE.Mesh(trackGeo(leftRail), railMat))

    const rightRail = buildRibbonGeometry(localPoints, 0.085, 0.72, baseZ + 0.18)
    if (rightRail) legGroup.add(new THREE.Mesh(trackGeo(rightRail), railMat))

    // 750V DC third-rail power conductor along the track side
    const powerRail = buildRibbonGeometry(localPoints, 0.075, -1.16, baseZ + 0.25)
    if (powerRail) legGroup.add(new THREE.Mesh(trackGeo(powerRail), thirdRailMat))

    const sleeperSamples: TrackFrameSample[] = []
    for (let d = 1.0; d < totalLen; d += 1.9) {
      sleeperSamples.push(sampler.sampleAt(d))
    }
    if (sleeperSamples.length > 0) {
      const sleeperInst = new THREE.InstancedMesh(sleeperGeo, sleeperMat, sleeperSamples.length)
      for (let i = 0; i < sleeperSamples.length; i++) {
        const s = sleeperSamples[i]!
        dummy.position.set(s.x, s.y, baseZ + 0.09)
        dummy.rotation.set(0, 0, s.angle)
        dummy.scale.setScalar(1)
        dummy.updateMatrix()
        sleeperInst.setMatrixAt(i, dummy.matrix)
      }
      sleeperInst.instanceMatrix.needsUpdate = true
      sleeperInst.computeBoundingSphere()
      legGroup.add(sleeperInst)
    }

    // Third-rail insulator brackets every 6m
    const bracketSamples: TrackFrameSample[] = []
    for (let d = 3; d < totalLen; d += 6) {
      bracketSamples.push(sampler.sampleAt(d))
    }
    if (bracketSamples.length > 0) {
      const bracketInst = new THREE.InstancedMesh(bracketGeo, bracketMat, bracketSamples.length)
      for (let i = 0; i < bracketSamples.length; i++) {
        const s = bracketSamples[i]!
        dummy.position.set(s.x - s.nx * 1.16, s.y - s.ny * 1.16, baseZ + 0.17)
        dummy.rotation.set(0, 0, s.angle)
        dummy.scale.setScalar(1)
        dummy.updateMatrix()
        bracketInst.setMatrixAt(i, dummy.matrix)
      }
      bracketInst.instanceMatrix.needsUpdate = true
      bracketInst.computeBoundingSphere()
      legGroup.add(bracketInst)
    }

    // Project stations onto smoothed track & choose non-overlapping side
    const stationInfos: {
      stationId: string
      name: string
      kannadaName?: string
      centerDist: number
      side: 1 | -1
    }[] = []
    for (const st of track.stationCoords) {
      const pt = toLegLocal(st.lon, st.lat)
      const proj = sampler.projectPoint(pt.x, pt.y)
      const side = chooseClearPlatformSide(sampler, proj.distMeters, 28)
      stationInfos.push({
        stationId: st.stationId,
        name: st.name,
        kannadaName: stationsById?.get(st.stationId)?.translations?.kn,
        centerDist: proj.distMeters,
        side,
      })
    }

    const nearAnyStation = (d: number, pad: number): boolean =>
      stationInfos.some((st) => Math.abs(d - st.centerDist) < pad)

    if (isElevated) {
      const deckGeo = buildRibbonGeometry(localPoints, 2.35, 0, baseZ - 0.14)
      if (deckGeo) legGroup.add(new THREE.Mesh(trackGeo(deckGeo), viaductMat))

      const girderGeo = buildBoxGirderSpine(localPoints, 2.15, 1.12, baseZ - 0.15, baseZ - 1.38)
      if (girderGeo) legGroup.add(new THREE.Mesh(trackGeo(girderGeo), girderMat))

      const leftParapet = buildRibbonGeometry(localPoints, 0.18, -2.22, baseZ + 0.42)
      if (leftParapet) legGroup.add(new THREE.Mesh(trackGeo(leftParapet), parapetMat))

      const rightParapet = buildRibbonGeometry(localPoints, 0.18, 2.22, baseZ + 0.42)
      if (rightParapet) legGroup.add(new THREE.Mesh(trackGeo(rightParapet), parapetMat))

      const leftRailBar = buildRibbonGeometry(localPoints, 0.06, -2.22, baseZ + 0.78)
      if (leftRailBar) legGroup.add(new THREE.Mesh(trackGeo(leftRailBar), railMat))

      const rightRailBar = buildRibbonGeometry(localPoints, 0.06, 2.22, baseZ + 0.78)
      if (rightRailBar) legGroup.add(new THREE.Mesh(trackGeo(rightRailBar), railMat))

      // Uniformly spaced concrete piers + hammerhead pier caps + plinths every ~28m (skipping station boxes)
      const pierSamples: TrackFrameSample[] = []
      for (let d = 16; d < totalLen - 12; d += 28) {
        if (nearAnyStation(d, 29)) continue
        pierSamples.push(sampler.sampleAt(d))
      }
      if (pierSamples.length > 0) {
        const colInst = new THREE.InstancedMesh(pierColGeo, viaductMat, pierSamples.length)
        const capInst = new THREE.InstancedMesh(pierCapGeo, girderMat, pierSamples.length)
        const plinthInst = new THREE.InstancedMesh(pierPlinthGeo, girderMat, pierSamples.length)
        for (let i = 0; i < pierSamples.length; i++) {
          const s = pierSamples[i]!
          dummy.rotation.set(0, 0, s.angle)
          dummy.scale.setScalar(1)

          dummy.position.set(s.x, s.y, 1.7)
          dummy.updateMatrix()
          colInst.setMatrixAt(i, dummy.matrix)

          dummy.position.set(s.x, s.y, baseZ - 1.56)
          dummy.updateMatrix()
          capInst.setMatrixAt(i, dummy.matrix)

          dummy.position.set(s.x, s.y, 0.21)
          dummy.updateMatrix()
          plinthInst.setMatrixAt(i, dummy.matrix)
        }
        colInst.instanceMatrix.needsUpdate = true
        capInst.instanceMatrix.needsUpdate = true
        plinthInst.instanceMatrix.needsUpdate = true
        colInst.computeBoundingSphere()
        capInst.computeBoundingSphere()
        plinthInst.computeBoundingSphere()
        legGroup.add(plinthInst, colInst, capInst)
      }
    } else {
      // Neutral corridor: clean concrete cable-trough trackside shoulders
      const leftShoulder = buildRibbonGeometry(localPoints, 0.22, -1.9, baseZ + 0.08)
      if (leftShoulder) legGroup.add(new THREE.Mesh(trackGeo(leftShoulder), parapetMat))
      const rightShoulder = buildRibbonGeometry(localPoints, 0.22, 1.9, baseZ + 0.08)
      if (rightShoulder) legGroup.add(new THREE.Mesh(trackGeo(rightShoulder), parapetMat))
    }

    // Track-aware subdivided stations + English/Kannada signage + concourse portal transitions
    const lineColor = resolveLineColor(track.lineId, linesById, track.color)
    const edgeMat = trackMat(new THREE.MeshStandardMaterial({ color: lineColor, roughness: 0.5 }))
    const canopyPosts: { x: number; y: number; z: number; angle: number }[] = []
    const stationPortalPiers: { x: number; y: number; z: number; angle: number }[] = []
    const signalSites: { x: number; y: number; z: number; angle: number }[] = []

    for (const st of stationInfos) {
      const halfLen = 28
      const dStart = Math.max(2, st.centerDist - halfLen)
      const dEnd = Math.min(totalLen - 2, st.centerDist + halfLen)
      if (dEnd - dStart < 12) continue

      const stepCount = Math.max(6, Math.round((dEnd - dStart) / 4))
      const samples: TrackFrameSample[] = []
      for (let i = 0; i <= stepCount; i++) {
        const d = dStart + ((dEnd - dStart) * i) / stepCount
        samples.push(sampler.sampleAt(d))
      }

      const platGeo = buildCurvedBandGeometry(samples, 2.08, 6.55, baseZ, baseZ + 1.06, st.side)
      if (platGeo) legGroup.add(new THREE.Mesh(trackGeo(platGeo), platformMat))

      const edgeGeo = buildCurvedBandGeometry(
        samples,
        2.05,
        2.32,
        baseZ + 1.04,
        baseZ + 1.1,
        st.side,
      )
      if (edgeGeo) legGroup.add(new THREE.Mesh(trackGeo(edgeGeo), edgeMat))

      const tactileGeo = buildCurvedBandGeometry(
        samples,
        2.36,
        2.64,
        baseZ + 1.05,
        baseZ + 1.09,
        st.side,
      )
      if (tactileGeo) legGroup.add(new THREE.Mesh(trackGeo(tactileGeo), tactileMat))

      const canopyGeo = buildCurvedBandGeometry(
        samples,
        2.22,
        6.78,
        baseZ + 4.18,
        baseZ + 4.44,
        st.side,
      )
      if (canopyGeo) legGroup.add(new THREE.Mesh(trackGeo(canopyGeo), canopyMat))

      const fasciaGeo = buildCurvedBandGeometry(
        samples,
        6.58,
        6.78,
        baseZ + 4.12,
        baseZ + 4.46,
        st.side,
      )
      if (fasciaGeo) legGroup.add(new THREE.Mesh(trackGeo(fasciaGeo), edgeMat))

      const lampStripGeo = buildCurvedBandGeometry(
        samples.slice(1, -1),
        3.4,
        3.68,
        baseZ + 4.11,
        baseZ + 4.17,
        st.side,
      )
      if (lampStripGeo) legGroup.add(new THREE.Mesh(trackGeo(lampStripGeo), platformLampMat))

      // Station-to-viaduct transition: widened concourse deck & ground portal piers
      if (isElevated) {
        const concourseGeo = buildCurvedBandGeometry(
          samples,
          -2.35,
          6.55 * st.side > 0 ? 6.55 : -6.55,
          baseZ - 0.36,
          baseZ,
          st.side,
        )
        if (concourseGeo) legGroup.add(new THREE.Mesh(trackGeo(concourseGeo), girderMat))
      }

      for (const off of [-20, 0, 20]) {
        const s = sampler.sampleAt(Math.max(dStart + 2, Math.min(dEnd - 2, st.centerDist + off)))
        canopyPosts.push({
          x: s.x + s.nx * st.side * 5.25,
          y: s.y + s.ny * st.side * 5.25,
          z: baseZ + 2.6,
          angle: s.angle,
        })
        if (isElevated) {
          stationPortalPiers.push({
            x: s.x + s.nx * st.side * 4.2,
            y: s.y + s.ny * st.side * 4.2,
            z: baseZ * 0.5 - 0.15,
            angle: s.angle,
          })
          stationPortalPiers.push({
            x: s.x - s.nx * st.side * 1.4,
            y: s.y - s.ny * st.side * 1.4,
            z: baseZ * 0.5 - 0.15,
            angle: s.angle,
          })
        }
      }

      // English + Kannada station nameboards: trackside platform boards + back-to-back canopy fascia sign
      const signTex = trackTex(createStationSignTexture(st.name, st.kannadaName, lineColor))
      const signMatFront = trackMat(
        new THREE.MeshBasicMaterial({ map: signTex, side: THREE.FrontSide }),
      )
      const signBackMat = trackMat(
        new THREE.MeshStandardMaterial({ color: 0x16222d, roughness: 0.7 }),
      )
      for (const signOff of [-14, 14]) {
        const s = sampler.sampleAt(
          Math.max(dStart + 4, Math.min(dEnd - 4, st.centerDist + signOff)),
        )
        const sx = s.x + s.nx * st.side * 2.65
        const sy = s.y + s.ny * st.side * 2.65
        // Facing toward the track/train
        const boardIn = new THREE.Mesh(signPlaneGeo, signMatFront)
        boardIn.position.set(sx - s.nx * st.side * 0.03, sy - s.ny * st.side * 0.03, baseZ + 2.65)
        boardIn.rotation.order = 'ZXY'
        boardIn.rotation.z = s.angle + (st.side > 0 ? -Math.PI / 2 : Math.PI / 2)
        boardIn.rotation.x = Math.PI / 2
        legGroup.add(boardIn)

        // Facing toward the platform concourse
        const boardOut = new THREE.Mesh(signPlaneGeo, signMatFront)
        boardOut.position.set(sx + s.nx * st.side * 0.03, sy + s.ny * st.side * 0.03, baseZ + 2.65)
        boardOut.rotation.order = 'ZXY'
        boardOut.rotation.z = s.angle + (st.side > 0 ? Math.PI / 2 : -Math.PI / 2)
        boardOut.rotation.x = Math.PI / 2
        legGroup.add(boardOut)

        const mount = new THREE.Mesh(signMountGeo, pillarMat)
        mount.position.set(sx, sy, baseZ + 3.55)
        mount.rotation.z = s.angle
        legGroup.add(mount)
      }
      // Roof-mounted back-to-back English + Kannada station signboard visible from Chase/Orbit cameras
      const midSample = sampler.sampleAt(st.centerDist)
      const rx = midSample.x + midSample.nx * st.side * 6.86
      const ry = midSample.y + midSample.ny * st.side * 6.86
      const roofSignOut = new THREE.Mesh(roofSignGeo, signMatFront)
      roofSignOut.position.set(
        rx + midSample.nx * st.side * 0.04,
        ry + midSample.ny * st.side * 0.04,
        baseZ + 5.15,
      )
      roofSignOut.rotation.order = 'ZXY'
      roofSignOut.rotation.z = midSample.angle + (st.side > 0 ? Math.PI / 2 : -Math.PI / 2)
      roofSignOut.rotation.x = Math.PI / 2
      legGroup.add(roofSignOut)

      const roofSignIn = new THREE.Mesh(roofSignGeo, signMatFront)
      roofSignIn.position.set(
        rx - midSample.nx * st.side * 0.04,
        ry - midSample.ny * st.side * 0.04,
        baseZ + 5.15,
      )
      roofSignIn.rotation.order = 'ZXY'
      roofSignIn.rotation.z = midSample.angle + (st.side > 0 ? -Math.PI / 2 : Math.PI / 2)
      roofSignIn.rotation.x = Math.PI / 2
      legGroup.add(roofSignIn)

      const roofSignCore = new THREE.Mesh(roofSignCoreGeo, signBackMat)
      roofSignCore.position.set(rx, ry, baseZ + 5.15)
      roofSignCore.rotation.z = midSample.angle
      legGroup.add(roofSignCore)

      // Approach trackside signal ~36m ahead of station entry
      if (st.centerDist > 42) {
        const sigSample = sampler.sampleAt(st.centerDist - 36)
        signalSites.push({
          x: sigSample.x + sigSample.nx * 1.92,
          y: sigSample.y + sigSample.ny * 1.92,
          z: baseZ,
          angle: sigSample.angle,
        })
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
        dummy.scale.setScalar(1)
        dummy.updateMatrix()
        portalInst.setMatrixAt(i, dummy.matrix)
      }
      portalInst.instanceMatrix.needsUpdate = true
      portalInst.computeBoundingSphere()
      legGroup.add(portalInst)
    }

    // Trackside lighting poles & infrastructure signboards (batched InstancedMesh)
    const poleSites: { x: number; y: number; side: number; angle: number }[] = []
    const signboardSites: { x: number; y: number; angle: number }[] = []

    const poleStep = compact ? 64 : 46
    for (let d = 22; d < totalLen - 20; d += poleStep) {
      if (nearAnyStation(d, 34)) continue
      const s = sampler.sampleAt(d)
      const side = Math.round(d / poleStep) % 2 === 0 ? 1 : -1
      const latOff = (isElevated ? 2.15 : 1.98) * side
      poleSites.push({
        x: s.x + s.nx * latOff,
        y: s.y + s.ny * latOff,
        side,
        angle: s.angle,
      })
    }

    for (let d = 90; d < totalLen - 60; d += 180) {
      if (nearAnyStation(d, 38)) continue
      const s = sampler.sampleAt(d)
      signboardSites.push({
        x: s.x - s.nx * 1.92,
        y: s.y - s.ny * 1.92,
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

        dummy.position.set(p.x, p.y, baseZ + 2.4)
        dummy.updateMatrix()
        mastInst.setMatrixAt(i, dummy.matrix)

        const cosA = Math.cos(p.angle)
        dummy.position.set(
          p.x - p.side * 0.45 * cosA,
          p.y - p.side * 0.45 * Math.sin(p.angle),
          baseZ + 4.75,
        )
        dummy.updateMatrix()
        armInst.setMatrixAt(i, dummy.matrix)

        dummy.position.set(
          p.x - p.side * 0.85 * cosA,
          p.y - p.side * 0.85 * Math.sin(p.angle),
          baseZ + 4.68,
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

        dummy.position.set(sb.x, sb.y, baseZ + 0.68)
        dummy.updateMatrix()
        sbPostInst.setMatrixAt(i, dummy.matrix)

        dummy.position.set(sb.x, sb.y, baseZ + 1.25)
        dummy.updateMatrix()
        sbFaceInst.setMatrixAt(i, dummy.matrix)
      }
      sbPostInst.instanceMatrix.needsUpdate = true
      sbFaceInst.instanceMatrix.needsUpdate = true
      sbPostInst.computeBoundingSphere()
      sbFaceInst.computeBoundingSphere()
      legGroup.add(sbPostInst, sbFaceInst)
    }

    worldGroup.add(legGroup)
    legEntries.push({ group: legGroup, anchor: legAnchor, metres: legMetres })
  }

  // Bengaluru Urban Environment (buildings with illuminated windows + park trees)
  const urbanEnv = createMetroUrbanEnvironment({
    map,
    tracks,
    tracker,
    isDark,
    compact,
  })
  worldGroup.add(urbanEnv.group)

  // 3-car articulated Namma Metro consist pool (shared geometries & per-line stripe materials)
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
  const MAX_POOLED_TRAINS = 48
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
      for (const group of created.carGroups) trainRoot.add(group)
      consistPool.push(created)
    }
    return consistPool[index]!
  }
  acquireConsist(0)

  const hemiLight = new THREE.HemisphereLight(
    preset0.hemiSky,
    preset0.hemiGround,
    preset0.hemiIntensity,
  )
  scene.add(hemiLight)
  const sunLight = new THREE.DirectionalLight(preset0.sunColor, preset0.sunIntensity)
  sunLight.position.set(...preset0.sunPos)
  scene.add(sunLight)

  const applyLightingMode = (mode: RideLightingMode) => {
    const p = LIGHTING_PRESETS[mode]
    hemiLight.color.setHex(p.hemiSky)
    hemiLight.groundColor.setHex(p.hemiGround)
    hemiLight.intensity = p.hemiIntensity
    sunLight.color.setHex(p.sunColor)
    sunLight.intensity = p.sunIntensity
    sunLight.position.set(...p.sunPos)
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
  const translate = new THREE.Matrix4()
  const scale = new THREE.Matrix4()
  let renderer: THREE.WebGLRenderer | undefined
  let lastLightingMode: RideLightingMode = initialMode
  let smoothedBaseZ = tracks[0]?.grade === 'elevated' ? 4.68 : 0.36

  const fallbackTrainList: MetroRideTrainInstance[] = [
    { id: '__primary__', lineId: tracks[0]?.lineId ?? '', cars: [], isSelected: false },
  ]

  return {
    id: 'metro-ride-3d',
    type: 'custom',
    renderingMode: '3d',
    onAdd(mapInstance, gl) {
      try {
        renderer = createMapLibreThreeRenderer(mapInstance, gl)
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
      const targetBaseZ =
        activeTrack?.grade !== undefined && !hasTrainList
          ? activeTrack.grade === 'elevated'
            ? 4.68
            : 0.36
          : (gradeByLineId.get(focusLineId ?? '') ?? 0.36)
      smoothedBaseZ += (targetBaseZ - smoothedBaseZ) * 0.14

      // Use focused train as floating Mercator origin so train + camera stay near (0,0,0)
      // with full float32 precision and zero drift across long corridors.
      const frameOrigin = MercatorCoordinate.fromLngLat([anchorGeo.lon, anchorGeo.lat])
      const frameMetres = frameOrigin.meterInMercatorCoordinateUnits()

      for (const leg of legEntries) {
        leg.group.position.set(
          (leg.anchor.x - frameOrigin.x) / frameMetres,
          (frameOrigin.y - leg.anchor.y) / frameMetres,
          0,
        )
        leg.group.scale.setScalar(leg.metres / frameMetres)
      }

      urbanEnv.update(frameOrigin, frameMetres, anchorGeo.lon, anchorGeo.lat, lightingMode)

      if (state.camera === 'map') {
        trainRoot.visible = false
      } else {
        trainRoot.visible = true

        // Place selected/focused train first in slot 0 so it receives the dynamic LED texture & beams.
        let orderedTrains: MetroRideTrainInstance[]
        if (selectedTrain && trainsToRender.length > 1 && trainsToRender[0] !== selectedTrain) {
          orderedTrains = [selectedTrain, ...trainsToRender.filter((t) => t !== selectedTrain)]
        } else {
          orderedTrains = [...trainsToRender]
        }

        const renderCount = Math.min(MAX_POOLED_TRAINS, orderedTrains.length)
        for (let idx = 0; idx < renderCount; idx++) {
          const train = orderedTrains[idx]!
          if (train.cars.length === 0) continue

          const consist = acquireConsist(idx)
          const lineId = train.lineId || train.cars[0]?.lineId || ''
          consist.setStripeMaterial(getLineStripeMaterial(lineId))
          consist.setSelected(Boolean(train.isSelected))
          consist.setVisible(true)

          if (idx === 0) {
            const label = train.destinationLabel ?? state.destinationLabel
            if (label) consist.updateDestinationText(label)
            consist.setHeadlightsVisible(
              preset.beamOpacity > 0,
              preset.groundBeamOpacity > 0,
              preset.haloOpacity > 0,
            )
          } else {
            consist.setHeadlightsVisible(false, false, preset.haloOpacity > 0)
          }

          const trainBaseZ =
            !hasTrainList && activeTrack
              ? smoothedBaseZ
              : (gradeByLineId.get(lineId) ?? 0.36)

          for (let i = 0; i < consist.carGroups.length; i++) {
            const carPose = train.cars[i] ?? train.cars[train.cars.length - 1]!
            const carMerc = MercatorCoordinate.fromLngLat([carPose.lon, carPose.lat])
            const carMetres = carMerc.meterInMercatorCoordinateUnits()
            const carScale = carMetres / frameMetres
            const carMesh = consist.carGroups[i]!
            carMesh.position.set(
              (carMerc.x - frameOrigin.x) / frameMetres,
              (frameOrigin.y - carMerc.y) / frameMetres,
              trainBaseZ * carScale,
            )
            carMesh.scale.setScalar(carScale)
            carMesh.rotation.z = -(carPose.bearing * Math.PI) / 180
          }
        }

        for (let idx = renderCount; idx < consistPool.length; idx++) {
          consistPool[idx]!.setVisible(false)
        }
      }

      translate.makeTranslation(frameOrigin.x, frameOrigin.y, frameOrigin.z)
      scale.makeScale(frameMetres, -frameMetres, frameMetres)
      camera.projectionMatrix
        .fromArray(args.defaultProjectionData.mainMatrix)
        .multiply(translate)
        .multiply(scale)

      renderer.resetState()
      renderer.clearDepth()
      renderer.render(scene, camera)
    },
    onRemove() {
      for (const c of consistPool) {
        c.setVisible(false)
        for (const group of c.carGroups) trainRoot.remove(group)
      }
      consistPool.length = 0
      stripeMaterialsByLine.clear()
      urbanEnv.dispose()
      disposeAll()
      renderer?.dispose()
      renderer = undefined
    },
  }
}
