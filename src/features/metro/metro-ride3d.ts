import * as THREE from 'three'
import { MercatorCoordinate, type CustomLayerInterface } from 'maplibre-gl'
import {
  createMapLibreThreeRenderer,
  createThreeResourceTracker,
} from '../../core/ride3d-utils.ts'
import type { RideCamera, RideLightingMode } from '../../core/tracking.ts'
import type { MetroLegTrackGeometry } from './metro-tracking.ts'
import {
  createContactShadowTexture,
  createDestinationLedTexture,
  createGroundBeamTexture,
  createHeadlightHaloTexture,
  createMetroConsist,
} from './metro-train-model.ts'
import type { MetroLine } from './metro.types.ts'

export type MetroRideRenderCar = {
  lat: number
  lon: number
  bearing: number
  lineId: string
}

export type MetroRideRenderState = {
  camera: RideCamera
  cars: MetroRideRenderCar[]
  activeLineId?: string
  activeLegIndex: number
  lighting?: RideLightingMode
  destinationLabel?: string
}

export type CreateRideMetroLayerOptions = {
  tracks: MetroLegTrackGeometry[]
  linesById: Map<string, MetroLine>
  isDark: boolean
  getRideState: () => MetroRideRenderState | undefined
  onInitError?: (error: unknown) => void
}

type LocalPoint = { x: number; y: number }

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

function sampleLocalPointsAlongTrack(
  points: readonly LocalPoint[],
  cumDist: readonly number[],
  stepMeters: number,
): { x: number; y: number; angle: number }[] {
  const total = cumDist[cumDist.length - 1] ?? 0
  if (points.length < 2 || total <= 0) return []
  const samples: { x: number; y: number; angle: number }[] = []
  let seg = 0
  for (let d = stepMeters * 0.5; d < total; d += stepMeters) {
    while (seg < cumDist.length - 2 && cumDist[seg + 1]! < d) seg++
    const d0 = cumDist[seg]!
    const d1 = cumDist[seg + 1]!
    const len = d1 - d0
    const t = len > 0 ? Math.max(0, Math.min(1, (d - d0) / len)) : 0
    const a = points[seg]!
    const b = points[seg + 1]!
    const x = a.x + (b.x - a.x) * t
    const y = a.y + (b.y - a.y) * t
    const angle = Math.atan2(b.y - a.y, b.x - a.x) - Math.PI / 2
    samples.push({ x, y, angle })
  }
  return samples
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
    parapet: number
    platform: number
    canopy: number
    pillar: number
    windowColor: number
    windowEmissive: number
    windowEmissiveIntensity: number
    headlightIntensity: number
    taillightIntensity: number
    destLedIntensity: number
    platformLampIntensity: number
    haloOpacity: number
    groundBeamOpacity: number
    beamOpacity: number
    shadowOpacity: number
  }
> = {
  day: {
    hemiSky: 0xeef6ff,
    hemiGround: 0x4b5c52,
    hemiIntensity: 2.2,
    sunColor: 0xffffff,
    sunIntensity: 2.35,
    sunPos: [-35, -40, 68],
    ballast: 0x7b8489,
    sleeper: 0x5c554c,
    rail: 0x525e6b,
    thirdRail: 0x9aa4ae,
    viaduct: 0xc9cfd4,
    parapet: 0xdce1e6,
    platform: 0xe3e7ea,
    canopy: 0xf2f5f7,
    pillar: 0x9aa6b2,
    windowColor: 0x152938,
    windowEmissive: 0x000000,
    windowEmissiveIntensity: 0,
    headlightIntensity: 0.75,
    taillightIntensity: 0.75,
    destLedIntensity: 0.85,
    platformLampIntensity: 0.1,
    haloOpacity: 0,
    groundBeamOpacity: 0,
    beamOpacity: 0,
    shadowOpacity: 0.36,
  },
  sunset: {
    hemiSky: 0xffcda3,
    hemiGround: 0x40354a,
    hemiIntensity: 1.8,
    sunColor: 0xffab66,
    sunIntensity: 2.2,
    sunPos: [-65, -18, 26],
    ballast: 0x5d5a60,
    sleeper: 0x49403c,
    rail: 0x8e9aa6,
    thirdRail: 0xa29d9a,
    viaduct: 0x9ea0a8,
    parapet: 0xb7b3b8,
    platform: 0xb8b8c0,
    canopy: 0xd2ccd0,
    pillar: 0x7b7e8a,
    windowColor: 0x203547,
    windowEmissive: 0xffcb78,
    windowEmissiveIntensity: 0.34,
    headlightIntensity: 1.75,
    taillightIntensity: 1.35,
    destLedIntensity: 1.15,
    platformLampIntensity: 0.85,
    haloOpacity: 0.45,
    groundBeamOpacity: 0.15,
    beamOpacity: 0.04,
    shadowOpacity: 0.4,
  },
  night: {
    hemiSky: 0x6280ad,
    hemiGround: 0x18212b,
    hemiIntensity: 1.28,
    sunColor: 0x9bbdff,
    sunIntensity: 1.12,
    sunPos: [-25, -35, 55],
    ballast: 0x26313a,
    sleeper: 0x1d242b,
    rail: 0xb7c6d4,
    thirdRail: 0x8b98a6,
    viaduct: 0x36434f,
    parapet: 0x485866,
    platform: 0x283642,
    canopy: 0x1b2833,
    pillar: 0x3e4d5a,
    windowColor: 0x253b4d,
    windowEmissive: 0xffdda0,
    windowEmissiveIntensity: 0.78,
    headlightIntensity: 2.6,
    taillightIntensity: 1.8,
    destLedIntensity: 1.45,
    platformLampIntensity: 1.4,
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
  const { tracks, linesById, isDark, getRideState, onInitError } = options
  const scene = new THREE.Scene()
  const worldGroup = new THREE.Group()
  const trainRoot = new THREE.Group()
  scene.add(worldGroup)
  worldGroup.add(trainRoot)

  const tracker = createThreeResourceTracker()
  const { trackGeo, trackMat, trackTex, disposeAll } = tracker

  const initialMode: RideLightingMode = isDark ? 'night' : 'day'
  const preset0 = LIGHTING_PRESETS[initialMode]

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
  const viaductMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.viaduct, roughness: 0.86 }),
  )
  const parapetMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.parapet, roughness: 0.78 }),
  )
  const platformMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.platform, roughness: 0.82 }),
  )
  const canopyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: preset0.canopy,
      roughness: 0.68,
      transparent: true,
      opacity: 0.9,
    }),
  )
  const pillarMat = trackMat(
    new THREE.MeshStandardMaterial({ color: preset0.pillar, roughness: 0.7, metalness: 0.2 }),
  )
  const platformLampMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xfff3d4,
      emissive: 0xffd78a,
      emissiveIntensity: preset0.platformLampIntensity,
    }),
  )

  const platformGeo = trackGeo(new THREE.BoxGeometry(5.2, 54, 1.05))
  const canopyGeo = trackGeo(new THREE.BoxGeometry(5.8, 52, 0.24))
  const edgeStripGeo = trackGeo(new THREE.BoxGeometry(0.42, 54, 0.14))
  const lampStripGeo = trackGeo(new THREE.BoxGeometry(0.28, 46, 0.1))
  const sleeperGeo = trackGeo(new THREE.BoxGeometry(2.15, 0.26, 0.1))
  const pierGeo = trackGeo(new THREE.BoxGeometry(2.05, 2.05, 4.35))
  const canopyPostGeo = trackGeo(new THREE.BoxGeometry(0.28, 0.28, 3.0))

  const legEntries: LegSceneEntry[] = []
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
    // Extend track bed, rails, and sleepers 48m behind start & 24m past end along entry/exit tangents
    // so trailing cars extrapolated at departure always sit on solid 3D rails rather than bare ground.
    const startPt = rawLocalPoints[0]!
    const startNext = rawLocalPoints[Math.min(rawLocalPoints.length - 1, 1)]!
    const startDx = startNext.x - startPt.x
    const startDy = startNext.y - startPt.y
    const startLen = Math.hypot(startDx, startDy) || 1
    const entryLeadPt: LocalPoint = {
      x: startPt.x - (startDx / startLen) * 48,
      y: startPt.y - (startDy / startLen) * 48,
    }
    const endPt = rawLocalPoints[rawLocalPoints.length - 1]!
    const endPrev = rawLocalPoints[Math.max(0, rawLocalPoints.length - 2)]!
    const endDx = endPt.x - endPrev.x
    const endDy = endPt.y - endPrev.y
    const endLen = Math.hypot(endDx, endDy) || 1
    const exitTailPt: LocalPoint = {
      x: endPt.x + (endDx / endLen) * 24,
      y: endPt.y + (endDy / endLen) * 24,
    }
    const localPoints = [entryLeadPt, ...rawLocalPoints, exitTailPt]
    const extendedCumDist = [
      0,
      ...track.cumDistMeters.map((d) => d + 48),
      (track.cumDistMeters[track.cumDistMeters.length - 1] ?? 0) + 72,
    ]
    const isElevated = track.grade === 'elevated'
    const baseZ = isElevated ? 4.5 : 0.18

    const bedGeo = buildRibbonGeometry(localPoints, 1.68, 0, baseZ + 0.04)
    if (bedGeo) legGroup.add(new THREE.Mesh(trackGeo(bedGeo), ballastMat))

    const leftRail = buildRibbonGeometry(localPoints, 0.085, -0.72, baseZ + 0.18)
    if (leftRail) legGroup.add(new THREE.Mesh(trackGeo(leftRail), railMat))

    const rightRail = buildRibbonGeometry(localPoints, 0.085, 0.72, baseZ + 0.18)
    if (rightRail) legGroup.add(new THREE.Mesh(trackGeo(rightRail), railMat))

    // 750V DC third-rail power conductor along the track side
    const powerRail = buildRibbonGeometry(localPoints, 0.075, -1.16, baseZ + 0.25)
    if (powerRail) legGroup.add(new THREE.Mesh(trackGeo(powerRail), thirdRailMat))

    const sleeperSamples = sampleLocalPointsAlongTrack(localPoints, extendedCumDist, 1.9)
    if (sleeperSamples.length > 0) {
      const sleeperInst = new THREE.InstancedMesh(sleeperGeo, sleeperMat, sleeperSamples.length)
      for (let i = 0; i < sleeperSamples.length; i++) {
        const s = sleeperSamples[i]!
        dummy.position.set(s.x, s.y, baseZ + 0.09)
        dummy.rotation.set(0, 0, s.angle)
        dummy.updateMatrix()
        sleeperInst.setMatrixAt(i, dummy.matrix)
      }
      sleeperInst.instanceMatrix.needsUpdate = true
      sleeperInst.computeBoundingSphere()
      legGroup.add(sleeperInst)
    }

    if (isElevated) {
      const deckGeo = buildRibbonGeometry(localPoints, 2.25, 0, baseZ - 0.24)
      if (deckGeo) legGroup.add(new THREE.Mesh(trackGeo(deckGeo), viaductMat))

      const leftParapet = buildRibbonGeometry(localPoints, 0.16, -2.18, baseZ + 0.36)
      if (leftParapet) legGroup.add(new THREE.Mesh(trackGeo(leftParapet), parapetMat))

      const rightParapet = buildRibbonGeometry(localPoints, 0.16, 2.18, baseZ + 0.36)
      if (rightParapet) legGroup.add(new THREE.Mesh(trackGeo(rightParapet), parapetMat))

      const pierPositions: LocalPoint[] = []
      let nextPierDist = 36
      for (let i = 1; i < extendedCumDist.length; i++) {
        if (extendedCumDist[i]! >= nextPierDist) {
          pierPositions.push(localPoints[i]!)
          nextPierDist = extendedCumDist[i]! + 58
        }
      }
      if (pierPositions.length > 0) {
        const pierInst = new THREE.InstancedMesh(pierGeo, viaductMat, pierPositions.length)
        for (let i = 0; i < pierPositions.length; i++) {
          const p = pierPositions[i]!
          dummy.position.set(p.x, p.y, baseZ * 0.5)
          dummy.rotation.set(0, 0, 0)
          dummy.updateMatrix()
          pierInst.setMatrixAt(i, dummy.matrix)
        }
        pierInst.instanceMatrix.needsUpdate = true
        pierInst.computeBoundingSphere()
        legGroup.add(pierInst)
      }
    }

    const lineColor = resolveLineColor(track.lineId, linesById, track.color)
    const edgeMat = trackMat(new THREE.MeshStandardMaterial({ color: lineColor, roughness: 0.55 }))
    const canopyPosts: { x: number; y: number; z: number; angle: number }[] = []

    for (const st of track.stationCoords) {
      const pt = toLegLocal(st.lon, st.lat)
      const rad = -(st.bearing * Math.PI) / 180
      const stationGroup = new THREE.Group()
      stationGroup.position.set(pt.x, pt.y, baseZ)
      stationGroup.rotation.z = rad

      const platform = new THREE.Mesh(platformGeo, platformMat)
      platform.position.set(4.3, 0, 0.55)
      stationGroup.add(platform)

      const edge = new THREE.Mesh(edgeStripGeo, edgeMat)
      edge.position.set(1.9, 0, 1.08)
      stationGroup.add(edge)

      const canopy = new THREE.Mesh(canopyGeo, canopyMat)
      canopy.position.set(4.3, 0, 4.1)
      stationGroup.add(canopy)

      const lampStrip = new THREE.Mesh(lampStripGeo, platformLampMat)
      lampStrip.position.set(3.2, 0, 3.94)
      stationGroup.add(lampStrip)

      legGroup.add(stationGroup)

      const cos = Math.cos(rad)
      const sin = Math.sin(rad)
      for (const localY of [-18, 0, 18]) {
        const lx = 5.2
        canopyPosts.push({
          x: pt.x + lx * cos - localY * sin,
          y: pt.y + lx * sin + localY * cos,
          z: baseZ + 2.55,
          angle: rad,
        })
      }
    }

    if (canopyPosts.length > 0) {
      const postInst = new THREE.InstancedMesh(canopyPostGeo, pillarMat, canopyPosts.length)
      for (let i = 0; i < canopyPosts.length; i++) {
        const c = canopyPosts[i]!
        dummy.position.set(c.x, c.y, c.z)
        dummy.rotation.set(0, 0, c.angle)
        dummy.updateMatrix()
        postInst.setMatrixAt(i, dummy.matrix)
      }
      postInst.instanceMatrix.needsUpdate = true
      postInst.computeBoundingSphere()
      legGroup.add(postInst)
    }

    worldGroup.add(legGroup)
    legEntries.push({ group: legGroup, anchor: legAnchor, metres: legMetres })
  }

  // 3-car articulated Namma Metro train consist
  const initialLineColor = resolveLineColor(tracks[0]?.lineId, linesById, tracks[0]?.color)
  const destLedTexture = trackTex(createDestinationLedTexture('NAMMA METRO'))
  const contactShadowTexture = trackTex(createContactShadowTexture())
  const groundBeamTexture = trackTex(createGroundBeamTexture())
  const haloTexture = trackTex(createHeadlightHaloTexture())

  const stripeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: initialLineColor,
      roughness: 0.42,
      metalness: 0.14,
      vertexColors: true,
      side: THREE.DoubleSide,
    }),
  )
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

  const consist = createMetroConsist(tracker, trainMaterials, destLedTexture)
  for (const group of consist.carGroups) trainRoot.add(group)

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
    parapetMat.color.setHex(p.parapet)
    platformMat.color.setHex(p.platform)
    canopyMat.color.setHex(p.canopy)
    pillarMat.color.setHex(p.pillar)
    glassMat.color.setHex(p.windowColor)
    glassMat.emissive.setHex(p.windowEmissive)
    glassMat.emissiveIntensity = p.windowEmissiveIntensity
    headlightMat.emissiveIntensity = p.headlightIntensity
    taillightMat.emissiveIntensity = p.taillightIntensity
    destLedMat.emissiveIntensity = p.destLedIntensity
    platformLampMat.emissiveIntensity = p.platformLampIntensity
    shadowMat.opacity = p.shadowOpacity
    beamConeMat.opacity = p.beamOpacity
    groundBeamMat.opacity = p.groundBeamOpacity
    haloMat.opacity = p.haloOpacity

    consist.headlightBeam.visible = p.beamOpacity > 0
    consist.groundBeam.visible = p.groundBeamOpacity > 0
    for (const halo of consist.haloPlanes) halo.visible = p.haloOpacity > 0
  }

  applyLightingMode(initialMode)

  const camera = new THREE.Camera()
  const translate = new THREE.Matrix4()
  const scale = new THREE.Matrix4()
  let renderer: THREE.WebGLRenderer | undefined
  let lastLineId = tracks[0]?.lineId ?? ''
  let lastLightingMode: RideLightingMode = initialMode
  let smoothedBaseZ = tracks[0]?.grade === 'elevated' ? 4.68 : 0.36

  return {
    id: 'metro-ride-3d',
    type: 'custom',
    renderingMode: '3d',
    onAdd(map, gl) {
      try {
        renderer = createMapLibreThreeRenderer(map, gl)
      } catch (error) {
        console.warn('The 3D Metro environment could not be initialized:', error)
        onInitError?.(error)
      }
    },
    render(_gl, args) {
      if (!renderer) return
      const state = getRideState()
      if (!state || state.cars.length === 0) return

      const lightingMode = state.lighting ?? (isDark ? 'night' : 'day')
      if (lightingMode !== lastLightingMode) {
        lastLightingMode = lightingMode
        applyLightingMode(lightingMode)
      }

      const activeLineId = state.activeLineId ?? state.cars[0]?.lineId
      if (activeLineId && activeLineId !== lastLineId) {
        lastLineId = activeLineId
        stripeMat.color.set(resolveLineColor(activeLineId, linesById))
      }

      if (state.destinationLabel) {
        consist.updateDestinationText(state.destinationLabel)
      }

      const activeTrack = tracks[state.activeLegIndex]
      const targetBaseZ = activeTrack?.grade === 'elevated' ? 4.68 : 0.36
      smoothedBaseZ += (targetBaseZ - smoothedBaseZ) * 0.14

      // Use lead car as floating Mercator origin so train + camera stay near (0,0,0)
      // with full float32 precision and zero drift across long corridors.
      const leadCar = state.cars[0]!
      const frameOrigin = MercatorCoordinate.fromLngLat([leadCar.lon, leadCar.lat])
      const frameMetres = frameOrigin.meterInMercatorCoordinateUnits()

      for (const leg of legEntries) {
        leg.group.position.set(
          (leg.anchor.x - frameOrigin.x) / frameMetres,
          (frameOrigin.y - leg.anchor.y) / frameMetres,
          0,
        )
        leg.group.scale.setScalar(leg.metres / frameMetres)
      }

      if (state.camera === 'map') {
        trainRoot.visible = false
      } else {
        trainRoot.visible = true
        for (let i = 0; i < consist.carGroups.length; i++) {
          const carPose = state.cars[i] ?? state.cars[state.cars.length - 1]!
          const carMerc = MercatorCoordinate.fromLngLat([carPose.lon, carPose.lat])
          const carMetres = carMerc.meterInMercatorCoordinateUnits()
          const carScale = carMetres / frameMetres
          const carMesh = consist.carGroups[i]!
          carMesh.position.set(
            (carMerc.x - frameOrigin.x) / frameMetres,
            (frameOrigin.y - carMerc.y) / frameMetres,
            smoothedBaseZ * carScale,
          )
          carMesh.scale.setScalar(carScale)
          carMesh.rotation.z = -(carPose.bearing * Math.PI) / 180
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
      disposeAll()
      renderer?.dispose()
      renderer = undefined
    },
  }
}
