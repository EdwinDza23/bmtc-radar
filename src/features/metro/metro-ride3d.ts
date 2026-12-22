import * as THREE from 'three'
import { MercatorCoordinate, type CustomLayerInterface } from 'maplibre-gl'
import type { RideCamera } from '../../core/tracking'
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
  return geometry
}

function createMetroCarMesh(
  isLead: boolean,
  isTail: boolean,
  materials: {
    body: THREE.Material
    roof: THREE.Material
    dark: THREE.Material
    glass: THREE.Material
    stripe: THREE.Material
    headlight: THREE.Material
    taillight: THREE.Material
  },
  trackGeo: (geo: THREE.BufferGeometry) => THREE.BufferGeometry,
): THREE.Group {
  const car = new THREE.Group()
  const addBox = (
    w: number,
    l: number,
    h: number,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
  ) => {
    const mesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w, l, h)), mat)
    mesh.position.set(x, y, z)
    car.add(mesh)
    return mesh
  }

  // Undercarriage & bogies
  addBox(2.45, 14.6, 0.45, materials.dark, 0, 0, 0.35)
  // Main brushed stainless body
  addBox(2.86, 15.6, 2.75, materials.body, 0, 0, 1.95)
  // Roof fairing + HVAC units
  addBox(2.54, 15.1, 0.24, materials.roof, 0, 0, 3.44)
  addBox(1.5, 2.4, 0.22, materials.dark, 0, 3.2, 3.62)
  addBox(1.5, 2.4, 0.22, materials.dark, 0, -3.2, 3.62)
  // Line-color livery stripe along both sides
  addBox(2.91, 15.2, 0.32, materials.stripe, 0, 0, 1.28)
  // Continuous passenger window band
  addBox(2.9, 13.8, 0.88, materials.glass, 0, 0, 2.38)

  if (isLead) {
    // Forward cab windshield & twin warm LED headlights (+Y is forward travel)
    addBox(2.35, 0.14, 1.12, materials.glass, 0, 7.82, 2.32)
    addBox(0.54, 0.1, 0.18, materials.headlight, -0.82, 7.84, 1.12)
    addBox(0.54, 0.1, 0.18, materials.headlight, 0.82, 7.84, 1.12)
  }
  if (isTail) {
    addBox(2.35, 0.14, 1.0, materials.glass, 0, -7.82, 2.32)
    addBox(0.46, 0.1, 0.16, materials.taillight, -0.82, -7.84, 1.12)
    addBox(0.46, 0.1, 0.16, materials.taillight, 0.82, -7.84, 1.12)
  }

  return car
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

  // Pick a stable anchor near the first track point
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

  const ballastMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: isDark ? '#2a353e' : '#7b8489',
      roughness: 0.92,
    }),
  )
  const railMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: isDark ? '#cad6e0' : '#4a5560',
      metalness: 0.65,
      roughness: 0.35,
    }),
  )
  const viaductMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: isDark ? '#3a4652' : '#c6ccd0',
      roughness: 0.88,
    }),
  )
  const platformMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: isDark ? '#25333d' : '#dfe4e7',
      roughness: 0.82,
    }),
  )
  const canopyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: isDark ? '#1a2630' : '#eff3f5',
      roughness: 0.7,
      transparent: true,
      opacity: 0.9,
    }),
  )

  const platformGeo = trackGeo(new THREE.BoxGeometry(5.2, 54, 1.05))
  const canopyGeo = trackGeo(new THREE.BoxGeometry(5.8, 52, 0.25))
  const edgeStripGeo = trackGeo(new THREE.BoxGeometry(0.45, 54, 0.14))
  const pierGeo = trackGeo(new THREE.BoxGeometry(2.1, 2.1, 4.3))

  for (const track of tracks) {
    if (track.coords.length < 2) continue
    const localPoints = track.coords.map(([lon, lat]) => toLocal(lon, lat))
    const isElevated = track.grade === 'elevated'
    const baseZ = isElevated ? 4.5 : 0.18

    const bedGeo = buildRibbonGeometry(localPoints, 1.65, 0, baseZ + 0.04)
    if (bedGeo) worldGroup.add(new THREE.Mesh(trackGeo(bedGeo), ballastMat))

    const leftRail = buildRibbonGeometry(localPoints, 0.09, -0.72, baseZ + 0.16)
    if (leftRail) worldGroup.add(new THREE.Mesh(trackGeo(leftRail), railMat))

    const rightRail = buildRibbonGeometry(localPoints, 0.09, 0.72, baseZ + 0.16)
    if (rightRail) worldGroup.add(new THREE.Mesh(trackGeo(rightRail), railMat))

    // Viaduct deck & piers strictly when verified as elevated
    if (isElevated) {
      const deckGeo = buildRibbonGeometry(localPoints, 2.15, 0, baseZ - 0.25)
      if (deckGeo) worldGroup.add(new THREE.Mesh(trackGeo(deckGeo), viaductMat))

      let nextPierDist = 40
      for (let i = 1; i < track.cumDistMeters.length; i++) {
        if (track.cumDistMeters[i]! >= nextPierDist) {
          const pt = localPoints[i]!
          const pier = new THREE.Mesh(pierGeo, viaductMat)
          pier.position.set(pt.x, pt.y, baseZ * 0.5)
          worldGroup.add(pier)
          nextPierDist = track.cumDistMeters[i]! + 65
        }
      }
    }

    const lineColor = linesById.get(track.lineId)?.color ?? track.color ?? '#168567'
    const edgeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: lineColor,
        roughness: 0.6,
      }),
    )

    // Station platforms aligned to track tangent
    for (const st of track.stationCoords) {
      const pt = toLocal(st.lon, st.lat)
      const stationGroup = new THREE.Group()
      stationGroup.position.set(pt.x, pt.y, baseZ)
      stationGroup.rotation.z = -(st.bearing * Math.PI) / 180

      const platform = new THREE.Mesh(platformGeo, platformMat)
      platform.position.set(4.3, 0, 0.55)
      stationGroup.add(platform)

      const edge = new THREE.Mesh(edgeStripGeo, edgeMat)
      edge.position.set(1.92, 0, 1.08)
      stationGroup.add(edge)

      const canopy = new THREE.Mesh(canopyGeo, canopyMat)
      canopy.position.set(4.3, 0, 4.1)
      stationGroup.add(canopy)

      worldGroup.add(stationGroup)
    }
  }

  // 3-car Namma Metro train consist
  const initialLineColor =
    linesById.get(tracks[0]?.lineId ?? '')?.color ?? tracks[0]?.color ?? '#168567'
  const stripeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: initialLineColor,
      roughness: 0.48,
      metalness: 0.12,
    }),
  )
  const trainMaterials = {
    body: trackMat(
      new THREE.MeshStandardMaterial({ color: '#e8edf2', roughness: 0.36, metalness: 0.42 }),
    ),
    roof: trackMat(
      new THREE.MeshStandardMaterial({ color: '#cfd7df', roughness: 0.52, metalness: 0.25 }),
    ),
    dark: trackMat(new THREE.MeshStandardMaterial({ color: '#1b2730', roughness: 0.8 })),
    glass: trackMat(
      new THREE.MeshStandardMaterial({ color: '#223b4a', roughness: 0.18, metalness: 0.35 }),
    ),
    stripe: stripeMat,
    headlight: trackMat(
      new THREE.MeshStandardMaterial({
        color: '#fff7cc',
        emissive: '#e5c158',
        emissiveIntensity: 1.1,
      }),
    ),
    taillight: trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ff5252',
        emissive: '#b82525',
        emissiveIntensity: 0.9,
      }),
    ),
  }

  const carGroups = [
    createMetroCarMesh(true, false, trainMaterials, trackGeo),
    createMetroCarMesh(false, false, trainMaterials, trackGeo),
    createMetroCarMesh(false, true, trainMaterials, trackGeo),
  ]
  for (const car of carGroups) trainRoot.add(car)

  scene.add(new THREE.HemisphereLight(0xeef6ff, 0x4b5c52, isDark ? 1.85 : 2.2))
  const sun = new THREE.DirectionalLight(0xffffff, isDark ? 2.0 : 2.4)
  sun.position.set(-35, -40, 65)
  scene.add(sun)

  const camera = new THREE.Camera()
  const translate = new THREE.Matrix4().makeTranslation(
    anchorMercator.x,
    anchorMercator.y,
    anchorMercator.z,
  )
  const scale = new THREE.Matrix4().makeScale(anchorMetres, -anchorMetres, anchorMetres)
  let renderer: THREE.WebGLRenderer | undefined
  let lastLineId = tracks[0]?.lineId ?? ''

  return {
    id: 'metro-ride-3d',
    type: 'custom',
    renderingMode: '3d',
    onAdd(map, gl) {
      try {
        renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl })
        renderer.autoClear = false
        renderer.outputColorSpace = THREE.SRGBColorSpace
      } catch (error) {
        console.warn('The 3D Metro environment could not be initialized:', error)
        onInitError?.(error)
      }
    },
    render(_gl, args) {
      if (!renderer) return
      const state = getRideState()
      if (!state || state.cars.length === 0) return

      if (state.activeLineId && state.activeLineId !== lastLineId) {
        lastLineId = state.activeLineId
        const nextColor = linesById.get(state.activeLineId)?.color
        if (nextColor) stripeMat.color.set(nextColor)
      }

      const activeTrack = tracks[state.activeLegIndex]
      const baseZ = activeTrack?.grade === 'elevated' ? 4.68 : 0.36

      if (state.camera === 'front') {
        trainRoot.visible = false
      } else {
        trainRoot.visible = true
        for (let i = 0; i < carGroups.length; i++) {
          const carPose = state.cars[i] ?? state.cars[state.cars.length - 1]!
          const carMesh = carGroups[i]!
          const pt = toLocal(carPose.lon, carPose.lat)
          carMesh.position.set(pt.x, pt.y, baseZ)
          carMesh.rotation.z = -(carPose.bearing * Math.PI) / 180
        }
      }

      camera.projectionMatrix
        .fromArray(args.defaultProjectionData.mainMatrix)
        .multiply(translate)
        .multiply(scale)
      renderer.resetState()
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
