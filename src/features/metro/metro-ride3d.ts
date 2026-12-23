import * as THREE from 'three'
import { MercatorCoordinate, type CustomLayerInterface } from 'maplibre-gl'
import type { RideCamera, RideLightingMode } from '../../core/tracking'
import type { MetroLegTrackGeometry } from './metro-tracking'
import type { MetroLine } from './metro.types'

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
}

export type CreateRideMetroLayerOptions = {
  tracks: MetroLegTrackGeometry[]
  linesById: Map<string, MetroLine>
  isDark: boolean
  getRideState: () => MetroRideRenderState | undefined
  onInitError?: (error: unknown) => void
}

type LocalPoint = { x: number; y: number }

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
    // Unit right-hand perpendicular in XY plane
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

type SharedTrainGeometries = {
  bogie: THREE.BoxGeometry
  body: THREE.BoxGeometry
  roof: THREE.BoxGeometry
  hvac: THREE.BoxGeometry
  stripe: THREE.BoxGeometry
  windows: THREE.BoxGeometry
  noseCowling: THREE.BoxGeometry
  windshield: THREE.BoxGeometry
  destSign: THREE.BoxGeometry
  lamp: THREE.BoxGeometry
  gangway: THREE.BoxGeometry
  shadow: THREE.PlaneGeometry
  beam: THREE.ConeGeometry
}

function createSharedTrainGeometries(
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
): SharedTrainGeometries {
  return {
    bogie: trackGeo(new THREE.BoxGeometry(2.38, 14.5, 0.44)),
    body: trackGeo(new THREE.BoxGeometry(2.86, 15.5, 2.72)),
    roof: trackGeo(new THREE.BoxGeometry(2.5, 15.0, 0.22)),
    hvac: trackGeo(new THREE.BoxGeometry(1.46, 2.35, 0.22)),
    stripe: trackGeo(new THREE.BoxGeometry(2.91, 15.1, 0.34)),
    windows: trackGeo(new THREE.BoxGeometry(2.9, 13.7, 0.9)),
    noseCowling: trackGeo(new THREE.BoxGeometry(2.62, 0.56, 2.15)),
    windshield: trackGeo(new THREE.BoxGeometry(2.28, 0.14, 1.08)),
    destSign: trackGeo(new THREE.BoxGeometry(1.45, 0.1, 0.22)),
    lamp: trackGeo(new THREE.BoxGeometry(0.46, 0.1, 0.16)),
    gangway: trackGeo(new THREE.BoxGeometry(2.15, 1.15, 2.35)),
    shadow: trackGeo(new THREE.PlaneGeometry(3.8, 16.4)),
    beam: trackGeo(new THREE.ConeGeometry(4.2, 22, 14, 1, true)),
  }
}

function createMetroCarMesh(
  isLead: boolean,
  isTail: boolean,
  hasRearGangway: boolean,
  geos: SharedTrainGeometries,
  materials: {
    body: THREE.Material
    roof: THREE.Material
    dark: THREE.Material
    glass: THREE.Material
    stripe: THREE.Material
    headlight: THREE.Material
    taillight: THREE.Material
    destLed: THREE.Material
    shadow: THREE.Material
    beam: THREE.Material
  },
): { group: THREE.Group; beam?: THREE.Mesh } {
  const car = new THREE.Group()
  const place = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
  ) => {
    const mesh = new THREE.Mesh(geo, mat)
    mesh.position.set(x, y, z)
    car.add(mesh)
    return mesh
  }

  // Soft contact shadow grounded right above the track bed
  const shadow = place(geos.shadow, materials.shadow, 0, 0, 0.04)
  shadow.renderOrder = 1

  // Undercarriage, body, roof fairing, HVAC pods, livery stripe, and passenger windows
  place(geos.bogie, materials.dark, 0, 0, 0.34)
  place(geos.body, materials.body, 0, 0, 1.92)
  place(geos.roof, materials.roof, 0, 0, 3.39)
  place(geos.hvac, materials.dark, 0, 3.2, 3.57)
  place(geos.hvac, materials.dark, 0, -3.2, 3.57)
  place(geos.stripe, materials.stripe, 0, 0, 1.24)
  place(geos.windows, materials.glass, 0, 0, 2.34)

  if (hasRearGangway) {
    place(geos.gangway, materials.dark, 0, -8.25, 1.88)
  }

  let beam: THREE.Mesh | undefined
  if (isLead) {
    const cowling = place(geos.noseCowling, materials.body, 0, 7.82, 1.72)
    cowling.rotation.x = -0.09
    const windshield = place(geos.windshield, materials.glass, 0, 8.06, 2.34)
    windshield.rotation.x = -0.14
    place(geos.destSign, materials.destLed, 0, 8.02, 3.02)
    place(geos.lamp, materials.headlight, -0.82, 8.08, 1.08)
    place(geos.lamp, materials.headlight, 0.82, 8.08, 1.08)

    beam = new THREE.Mesh(geos.beam, materials.beam)
    // ConeGeometry points +Y (tip) to -Y (base); rotate 180deg around Z so tip starts at headlights and flares forward (+Y)
    beam.rotation.z = Math.PI
    beam.scale.set(0.9, 1, 0.18)
    beam.position.set(0, 19.0, 0.72)
    beam.visible = false
    car.add(beam)
  }

  if (isTail) {
    const cowling = place(geos.noseCowling, materials.body, 0, -7.82, 1.72)
    cowling.rotation.x = 0.09
    const windshield = place(geos.windshield, materials.glass, 0, -8.06, 2.34)
    windshield.rotation.x = 0.14
    place(geos.lamp, materials.taillight, -0.82, -8.08, 1.08)
    place(geos.lamp, materials.taillight, 0.82, -8.08, 1.08)
  }

  return { group: car, beam }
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
    viaduct: number
    parapet: number
    platform: number
    canopy: number
    pillar: number
    windowEmissive: number
    windowEmissiveIntensity: number
    headlightIntensity: number
    taillightIntensity: number
    platformLampIntensity: number
    beamOpacity: number
    shadowOpacity: number
  }
> = {
  day: {
    hemiSky: 0xeef6ff,
    hemiGround: 0x4b5c52,
    hemiIntensity: 2.15,
    sunColor: 0xffffff,
    sunIntensity: 2.25,
    sunPos: [-35, -40, 68],
    ballast: 0x7b8489,
    sleeper: 0x5c554c,
    rail: 0x4a5560,
    viaduct: 0xc9cfd4,
    parapet: 0xdce1e6,
    platform: 0xe3e7ea,
    canopy: 0xf2f5f7,
    pillar: 0x9aa6b2,
    windowEmissive: 0x000000,
    windowEmissiveIntensity: 0,
    headlightIntensity: 0.9,
    taillightIntensity: 0.7,
    platformLampIntensity: 0.1,
    beamOpacity: 0,
    shadowOpacity: 0.34,
  },
  sunset: {
    hemiSky: 0xffcda3,
    hemiGround: 0x40354a,
    hemiIntensity: 1.75,
    sunColor: 0xffab66,
    sunIntensity: 2.15,
    sunPos: [-65, -18, 26],
    ballast: 0x5d5a60,
    sleeper: 0x49403c,
    rail: 0x8e9aa6,
    viaduct: 0x9ea0a8,
    parapet: 0xb7b3b8,
    platform: 0xb8b8c0,
    canopy: 0xd2ccd0,
    pillar: 0x7b7e8a,
    windowEmissive: 0xffcf87,
    windowEmissiveIntensity: 0.28,
    headlightIntensity: 1.5,
    taillightIntensity: 1.25,
    platformLampIntensity: 0.85,
    beamOpacity: 0.05,
    shadowOpacity: 0.38,
  },
  night: {
    hemiSky: 0x6280ad,
    hemiGround: 0x18212b,
    hemiIntensity: 1.25,
    sunColor: 0x9bbdff,
    sunIntensity: 1.1,
    sunPos: [-25, -35, 55],
    ballast: 0x26313a,
    sleeper: 0x1d242b,
    rail: 0xb7c6d4,
    viaduct: 0x36434f,
    parapet: 0x485866,
    platform: 0x283642,
    canopy: 0x1b2833,
    pillar: 0x3e4d5a,
    windowEmissive: 0xffe2a8,
    windowEmissiveIntensity: 0.55,
    headlightIntensity: 2.3,
    taillightIntensity: 1.7,
    platformLampIntensity: 1.4,
    beamOpacity: 0.11,
    shadowOpacity: 0.45,
  },
}

export function createRideMetroLayer(options: CreateRideMetroLayerOptions): CustomLayerInterface {
  const { tracks, linesById, isDark, getRideState, onInitError } = options
  const scene = new THREE.Scene()
  const worldGroup = new THREE.Group()
  const trainRoot = new THREE.Group()
  scene.add(worldGroup)
  worldGroup.add(trainRoot)

  const geometries: THREE.BufferGeometry[] = []
  const materials: THREE.Material[] = []
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g)
    return g
  }
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m)
    return m
  }

  const firstCoord = tracks.find((t) => t.coords.length > 0)?.coords[0] ?? [77.5946, 12.9716]
  const anchorMercator = MercatorCoordinate.fromLngLat(firstCoord)
  const anchorMetres = anchorMercator.meterInMercatorCoordinateUnits()

  const toLocal = (lon: number, lat: number): LocalPoint => {
    const m = MercatorCoordinate.fromLngLat([lon, lat])
    return {
      x: (m.x - anchorMercator.x) / anchorMetres,
      y: (anchorMercator.y - m.y) / anchorMetres,
    }
  }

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

  const sleeperTransforms: { x: number; y: number; z: number; angle: number }[] = []
  const pierTransforms: { x: number; y: number; z: number }[] = []
  const canopyPostTransforms: { x: number; y: number; z: number; angle: number }[] = []

  for (const track of tracks) {
    if (track.coords.length < 2) continue
    const localPoints = track.coords.map(([lon, lat]) => toLocal(lon, lat))
    const isElevated = track.grade === 'elevated'
    const baseZ = isElevated ? 4.5 : 0.18

    const bedGeo = buildRibbonGeometry(localPoints, 1.68, 0, baseZ + 0.04)
    if (bedGeo) worldGroup.add(new THREE.Mesh(trackGeo(bedGeo), ballastMat))

    const leftRail = buildRibbonGeometry(localPoints, 0.085, -0.72, baseZ + 0.18)
    if (leftRail) worldGroup.add(new THREE.Mesh(trackGeo(leftRail), railMat))

    const rightRail = buildRibbonGeometry(localPoints, 0.085, 0.72, baseZ + 0.18)
    if (rightRail) worldGroup.add(new THREE.Mesh(trackGeo(rightRail), railMat))

    // Collect sleeper positions for single InstancedMesh draw call
    const sleeperSamples = sampleLocalPointsAlongTrack(localPoints, track.cumDistMeters, 1.9)
    for (const s of sleeperSamples) {
      sleeperTransforms.push({ x: s.x, y: s.y, z: baseZ + 0.09, angle: s.angle })
    }

    if (isElevated) {
      const deckGeo = buildRibbonGeometry(localPoints, 2.25, 0, baseZ - 0.24)
      if (deckGeo) worldGroup.add(new THREE.Mesh(trackGeo(deckGeo), viaductMat))

      const leftParapet = buildRibbonGeometry(localPoints, 0.16, -2.18, baseZ + 0.36)
      if (leftParapet) worldGroup.add(new THREE.Mesh(trackGeo(leftParapet), parapetMat))

      const rightParapet = buildRibbonGeometry(localPoints, 0.16, 2.18, baseZ + 0.36)
      if (rightParapet) worldGroup.add(new THREE.Mesh(trackGeo(rightParapet), parapetMat))

      let nextPierDist = 36
      for (let i = 1; i < track.cumDistMeters.length; i++) {
        if (track.cumDistMeters[i]! >= nextPierDist) {
          const pt = localPoints[i]!
          pierTransforms.push({ x: pt.x, y: pt.y, z: baseZ * 0.5 })
          nextPierDist = track.cumDistMeters[i]! + 58
        }
      }
    }

    const lineColor = linesById.get(track.lineId)?.color ?? track.color ?? '#168567'
    const edgeMat = trackMat(new THREE.MeshStandardMaterial({ color: lineColor, roughness: 0.55 }))

    for (const st of track.stationCoords) {
      const pt = toLocal(st.lon, st.lat)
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

      worldGroup.add(stationGroup)

      const cos = Math.cos(rad)
      const sin = Math.sin(rad)
      for (const localY of [-18, 0, 18]) {
        const lx = 5.2
        canopyPostTransforms.push({
          x: pt.x + lx * cos - localY * sin,
          y: pt.y + lx * sin + localY * cos,
          z: baseZ + 2.55,
          angle: rad,
        })
      }
    }
  }

  const dummy = new THREE.Object3D()
  if (sleeperTransforms.length > 0) {
    const sleeperInst = new THREE.InstancedMesh(sleeperGeo, sleeperMat, sleeperTransforms.length)
    for (let i = 0; i < sleeperTransforms.length; i++) {
      const s = sleeperTransforms[i]!
      dummy.position.set(s.x, s.y, s.z)
      dummy.rotation.set(0, 0, s.angle)
      dummy.updateMatrix()
      sleeperInst.setMatrixAt(i, dummy.matrix)
    }
    sleeperInst.instanceMatrix.needsUpdate = true
    sleeperInst.computeBoundingSphere()
    worldGroup.add(sleeperInst)
  }

  if (pierTransforms.length > 0) {
    const pierInst = new THREE.InstancedMesh(pierGeo, viaductMat, pierTransforms.length)
    for (let i = 0; i < pierTransforms.length; i++) {
      const p = pierTransforms[i]!
      dummy.position.set(p.x, p.y, p.z)
      dummy.rotation.set(0, 0, 0)
      dummy.updateMatrix()
      pierInst.setMatrixAt(i, dummy.matrix)
    }
    pierInst.instanceMatrix.needsUpdate = true
    pierInst.computeBoundingSphere()
    worldGroup.add(pierInst)
  }

  if (canopyPostTransforms.length > 0) {
    const postInst = new THREE.InstancedMesh(
      canopyPostGeo,
      pillarMat,
      canopyPostTransforms.length,
    )
    for (let i = 0; i < canopyPostTransforms.length; i++) {
      const c = canopyPostTransforms[i]!
      dummy.position.set(c.x, c.y, c.z)
      dummy.rotation.set(0, 0, c.angle)
      dummy.updateMatrix()
      postInst.setMatrixAt(i, dummy.matrix)
    }
    postInst.instanceMatrix.needsUpdate = true
    postInst.computeBoundingSphere()
    worldGroup.add(postInst)
  }

  // 3-car articulated Namma Metro train consist
  const initialLineColor =
    linesById.get(tracks[0]?.lineId ?? '')?.color ?? tracks[0]?.color ?? '#168567'
  const stripeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: initialLineColor,
      roughness: 0.44,
      metalness: 0.16,
    }),
  )
  const glassMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#1b313e',
      roughness: 0.16,
      metalness: 0.38,
      emissive: preset0.windowEmissive,
      emissiveIntensity: preset0.windowEmissiveIntensity,
    }),
  )
  const headlightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#fff8db',
      emissive: '#ffe082',
      emissiveIntensity: preset0.headlightIntensity,
    }),
  )
  const taillightMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#ff5252',
      emissive: '#d62828',
      emissiveIntensity: preset0.taillightIntensity,
    }),
  )
  const destLedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#ffa726',
      emissive: '#ff9100',
      emissiveIntensity: 0.9,
    }),
  )
  const shadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: '#071018',
      transparent: true,
      opacity: preset0.shadowOpacity,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  )
  const beamMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: '#fff1b8',
      transparent: true,
      opacity: preset0.beamOpacity,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  )

  const trainMaterials = {
    body: trackMat(
      new THREE.MeshStandardMaterial({ color: '#e9eef3', roughness: 0.32, metalness: 0.48 }),
    ),
    roof: trackMat(
      new THREE.MeshStandardMaterial({ color: '#ccd5de', roughness: 0.5, metalness: 0.28 }),
    ),
    dark: trackMat(new THREE.MeshStandardMaterial({ color: '#1b2730', roughness: 0.78 })),
    glass: glassMat,
    stripe: stripeMat,
    headlight: headlightMat,
    taillight: taillightMat,
    destLed: destLedMat,
    shadow: shadowMat,
    beam: beamMat,
  }

  const sharedGeos = createSharedTrainGeometries(trackGeo)
  const builtCars = [
    createMetroCarMesh(true, false, true, sharedGeos, trainMaterials),
    createMetroCarMesh(false, false, true, sharedGeos, trainMaterials),
    createMetroCarMesh(false, true, false, sharedGeos, trainMaterials),
  ]
  const carGroups = builtCars.map((c) => {
    trainRoot.add(c.group)
    return c.group
  })
  const headlightBeam = builtCars[0]?.beam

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
    viaductMat.color.setHex(p.viaduct)
    parapetMat.color.setHex(p.parapet)
    platformMat.color.setHex(p.platform)
    canopyMat.color.setHex(p.canopy)
    pillarMat.color.setHex(p.pillar)
    glassMat.emissive.setHex(p.windowEmissive)
    glassMat.emissiveIntensity = p.windowEmissiveIntensity
    headlightMat.emissiveIntensity = p.headlightIntensity
    taillightMat.emissiveIntensity = p.taillightIntensity
    platformLampMat.emissiveIntensity = p.platformLampIntensity
    shadowMat.opacity = p.shadowOpacity
    beamMat.opacity = p.beamOpacity
    if (headlightBeam) headlightBeam.visible = p.beamOpacity > 0
  }

  const camera = new THREE.Camera()
  const translate = new THREE.Matrix4().makeTranslation(
    anchorMercator.x,
    anchorMercator.y,
    anchorMercator.z,
  )
  const scale = new THREE.Matrix4().makeScale(anchorMetres, -anchorMetres, anchorMetres)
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
        const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL)
        const alpha = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
        renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl })
        renderer.autoClear = false
        renderer.outputColorSpace = THREE.SRGBColorSpace
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, alpha)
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

      if (state.activeLineId && state.activeLineId !== lastLineId) {
        lastLineId = state.activeLineId
        const nextColor = linesById.get(state.activeLineId)?.color
        if (nextColor) stripeMat.color.set(nextColor)
      }

      const activeTrack = tracks[state.activeLegIndex]
      const targetBaseZ = activeTrack?.grade === 'elevated' ? 4.68 : 0.36
      smoothedBaseZ += (targetBaseZ - smoothedBaseZ) * 0.14

      if (state.camera === 'map') {
        trainRoot.visible = false
      } else {
        trainRoot.visible = true
        for (let i = 0; i < carGroups.length; i++) {
          const carPose = state.cars[i] ?? state.cars[state.cars.length - 1]!
          const carMesh = carGroups[i]!
          const pt = toLocal(carPose.lon, carPose.lat)
          carMesh.position.set(pt.x, pt.y, smoothedBaseZ)
          carMesh.rotation.z = -(carPose.bearing * Math.PI) / 180
        }
      }

      camera.projectionMatrix
        .fromArray(args.defaultProjectionData.mainMatrix)
        .multiply(translate)
        .multiply(scale)
      renderer.resetState()
      renderer.clearDepth()
      renderer.render(scene, camera)
    },
    onRemove() {
      for (const geometry of geometries) geometry.dispose()
      for (const material of materials) material.dispose()
      renderer?.dispose()
      renderer = undefined
    },
  }
}
