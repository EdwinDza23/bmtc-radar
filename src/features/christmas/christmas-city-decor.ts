import * as THREE from 'three'
import { createThreeResourceTracker, type ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { BlockTrees } from '../city/city-blocks3d.ts'
import {
  CHRISTMAS_CITY_COMPACT_MAX_LIGHTS_PER_CELL,
  CHRISTMAS_CITY_COMPACT_RADIUS_METERS,
  CHRISTMAS_CITY_MAX_LIGHTS_PER_CELL,
  CHRISTMAS_CITY_RADIUS_METERS,
} from './christmas-config.ts'
import {
  addFestiveStar,
  createFestiveLightBuilder,
  createFestiveLightMaterial,
  createFestiveLightMesh,
  createFestiveRandom,
  createFestiveSolidBuilder,
  createFestiveSolidMaterial,
  createRodGeometry,
  createUprightCone,
  FESTIVE_BULB_COLORS,
  FESTIVE_ICE_WHITE,
  FESTIVE_WARM_WHITE,
  type FestiveFrameUniforms,
  type FestiveLightBuilder,
  type FestiveRandom,
  type FestiveSolidBuilder,
} from './christmas-festive-materials.ts'
import type { FestiveLeg } from './christmas-sleigh3d.ts'

export type FestiveWall = {
  ax: number
  ay: number
  bx: number
  by: number
  /** Outward horizontal normal. */
  nx: number
  ny: number
  baseZ: number
  topZ: number
}

export type FestiveBuilding = { seed: number; topZ: number; height: number; walls: FestiveWall[] }

/**
 * Reads building facades back out of a finished city cell mesh. Facades are the quads whose
 * `rooms` attribute carries a window grid (z = per-building seed, y = 0.05 along the base edge),
 * so the city builder itself stays untouched.
 */
export function extractFestiveBuildings(geometry: THREE.BufferGeometry): FestiveBuilding[] {
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  const rooms = geometry.getAttribute('rooms')
  const index = geometry.getIndex()
  if (!position || !normal || !rooms || !index) return []

  const buildings: FestiveBuilding[] = []
  let current: FestiveBuilding | undefined
  for (let i = 0; i + 5 < index.count; i += 3) {
    const a = index.getX(i)
    const isQuad =
      index.getX(i + 3) === a && index.getX(i + 4) === a + 2 && index.getX(i + 5) === a + 3
    if (!isQuad) continue
    i += 3
    const seed = rooms.getZ(a)
    if (!(seed > 0) || Math.abs(normal.getZ(a)) > 0.01) continue
    const baseZ = position.getZ(a)
    const topZ = position.getZ(a + 2)
    if (!current || current.seed !== seed || current.topZ !== topZ) {
      current = { seed, topZ, height: topZ - baseZ, walls: [] }
      buildings.push(current)
    }
    current.walls.push({
      ax: position.getX(a),
      ay: position.getY(a),
      bx: position.getX(a + 1),
      by: position.getY(a + 1),
      nx: normal.getX(a),
      ny: normal.getY(a),
      baseZ,
      topZ,
    })
  }
  return buildings
}

/** Distance from a point to the nearest wall, or -1 when the point is outside the footprint. */
export function footprintClearance(walls: readonly FestiveWall[], x: number, y: number): number {
  let inside = false
  let nearestSq = Infinity
  for (let i = 0; i < walls.length; i++) {
    // Join corners through short edges that carry no facade
    const { ax, ay } = walls[i]!
    const { ax: bx, ay: by } = walls[(i + 1) % walls.length]!
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside
    const dx = bx - ax
    const dy = by - ay
    const lengthSq = dx * dx + dy * dy
    const t =
      lengthSq > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSq)) : 0
    nearestSq = Math.min(nearestSq, (x - ax - dx * t) ** 2 + (y - ay - dy * t) ** 2)
  }
  return inside ? Math.sqrt(nearestSq) : -1
}

function lightBuilding(building: FestiveBuilding, lights: FestiveLightBuilder, rng: FestiveRandom) {
  const perimeter = building.walls.reduce((sum, w) => sum + Math.hypot(w.bx - w.ax, w.by - w.ay), 0)
  const styleRoll = rng()
  const icicles = styleRoll < 0.3
  const multicolor = !icicles && styleRoll < 0.62
  const spacing = Math.max(icicles ? 1.5 : 1.25, perimeter / (icicles ? 26 : 56))
  let n = 0
  for (const wall of building.walls) {
    const length = Math.hypot(wall.bx - wall.ax, wall.by - wall.ay)
    const steps = Math.max(1, Math.round(length / spacing))
    for (let i = 0; i < steps; i++, n++) {
      const t = (i + 0.5) / steps
      const x = wall.ax + (wall.bx - wall.ax) * t + wall.nx * 0.12
      const y = wall.ay + (wall.by - wall.ay) * t + wall.ny * 0.12
      const z = wall.topZ - 0.12
      if (icicles) {
        const drop = 1 + ((n * 7) % 3)
        for (let k = 0; k <= drop; k++) {
          lights.add(x, y, z - k * 0.5, FESTIVE_ICE_WHITE, 0.1, (n * 0.618 + k * 0.17) % 1)
        }
      } else {
        const color = multicolor
          ? FESTIVE_BULB_COLORS[n % FESTIVE_BULB_COLORS.length]!
          : FESTIVE_WARM_WHITE
        lights.add(x, y, z, color, 0.13, (n * 0.618) % 1)
      }
    }
  }
  // Light curtains down the corners of taller blocks
  if (building.height > 13 && rng() < 0.55) {
    const rows = Math.min(9, Math.floor((building.height - 4) / 1.6))
    for (const wall of building.walls) {
      if (Math.hypot(wall.bx - wall.ax, wall.by - wall.ay) < 6) continue
      for (let row = 1; row <= rows; row++) {
        const color = multicolor
          ? FESTIVE_BULB_COLORS[row % FESTIVE_BULB_COLORS.length]!
          : FESTIVE_WARM_WHITE
        lights.add(
          wall.ax + wall.nx * 0.14,
          wall.ay + wall.ny * 0.14,
          wall.topZ - row * 1.6,
          color,
          0.12,
          (row * 0.21) % 1,
        )
      }
    }
  }
}

function addRooftopTree(
  solids: FestiveSolidBuilder,
  lights: FestiveLightBuilder,
  x: number,
  y: number,
  z: number,
) {
  solids.add(createRodGeometry([x, y, z], [x, y, z + 0.8], 0.16), 0x5c4028)
  const tiers = [
    [1.55, 2.2, 0.6],
    [1.2, 1.9, 1.9],
    [0.82, 1.6, 3.1],
  ] as const
  for (const [radius, height, base] of tiers) {
    const cone = createUprightCone(radius, height, base)
    cone.translate(x, y, z)
    solids.add(cone, 0x1c6b38, { tipColorHex: 0xeaf4ff, glow: 0.12 })
  }
  addFestiveStar(solids, x, y, z + 4.95, 0.42, 0xffd34d)
  lights.add(x, y, z + 4.95, 0xffd86a, 0.2, 0.2)
  for (let i = 0; i < 18; i++) {
    const t = i / 17
    const angle = i * 2.1
    const radius = 1.42 * (1 - t) + 0.24
    lights.add(
      x + radius * Math.cos(angle),
      y + radius * Math.sin(angle),
      z + 0.9 + t * 3.4,
      FESTIVE_BULB_COLORS[i % FESTIVE_BULB_COLORS.length]!,
      0.1,
      (i * 0.37) % 1,
    )
  }
}

/** Star lantern on a rooftop pole, as hung across Bengaluru at Christmas. */
function addStarLantern(
  solids: FestiveSolidBuilder,
  lights: FestiveLightBuilder,
  x: number,
  y: number,
  z: number,
  colorHex: number,
) {
  solids.add(createRodGeometry([x, y, z], [x, y, z + 2.2], 0.07), 0x4d565f)
  addFestiveStar(solids, x, y, z + 3.1, 1.1, colorHex)
  lights.add(x, y, z + 3.1, colorHex, 0.34, 0.45)
}

const treeMatrix = new THREE.Matrix4()
const treePoint = new THREE.Vector3()

/** Wraps lights around some of the park trees the city builder already planted. */
function lightParkTrees(
  trees: BlockTrees,
  lights: FestiveLightBuilder,
  rng: FestiveRandom,
  maxTrees: number,
) {
  let lit = 0
  for (let i = 0; i < trees.count && lit < maxTrees; i++) {
    if (rng() > 0.42) continue
    lit++
    treeMatrix.fromArray(trees.matrices, i * 16)
    const color = rng() < 0.5 ? FESTIVE_WARM_WHITE : undefined
    for (let k = 0; k < 20; k++) {
      const t = k / 19
      const angle = k * 1.7
      const ring = Math.sqrt(Math.max(0.06, 1 - (t * 1.7 - 0.75) ** 2))
      treePoint
        .set(3.15 * ring * Math.cos(angle), 3 * ring * Math.sin(angle), 3.1 + t * 3)
        .applyMatrix4(treeMatrix)
      const bulb = color ?? FESTIVE_BULB_COLORS[k % FESTIVE_BULB_COLORS.length]!
      lights.add(treePoint.x, treePoint.y, treePoint.z, bulb, 0.1, (k * 0.29) % 1)
    }
  }
}

type CellDecor = {
  source: THREE.BufferGeometry
  onSourceDispose: () => void
  meshes: THREE.Mesh[]
  lightCount: number
  tracker: ThreeResourceTracker
}

export type ChristmasCityDecorSystem = {
  /**
   * Never drawn: lets the host compile the props shader before the first prop appears. Its
   * attributes decide the shader variant, so it needs normals like the real props.
   */
  programSample: THREE.Object3D
  /** Decorates at most one newly visible city mesh per call. */
  update: (surfaceVisible: boolean) => void
  dispose: () => void
  readonly stats: { decoratedMeshes: number; lightCount: number; stationLightCount: number }
}

/**
 * Festive lights for the visible city. Decorations are children of the city cells and station
 * legs they belong to, so they inherit culling, floating-origin placement, and tunnel cutaways.
 */
export function createChristmasCityDecor(options: {
  tracker: ThreeResourceTracker
  frame: FestiveFrameUniforms
  legs: readonly FestiveLeg[]
  cityGroup?: THREE.Group
  compact: boolean
}): ChristmasCityDecorSystem {
  const { tracker, frame, legs, cityGroup, compact } = options
  const radius = compact ? CHRISTMAS_CITY_COMPACT_RADIUS_METERS : CHRISTMAS_CITY_RADIUS_METERS
  const maxLights = compact
    ? CHRISTMAS_CITY_COMPACT_MAX_LIGHTS_PER_CELL
    : CHRISTMAS_CITY_MAX_LIGHTS_PER_CELL
  const solidMat = createFestiveSolidMaterial(tracker, frame)
  const lightMat = createFestiveLightMaterial(tracker, frame, [radius * 0.85, radius * 1.15])
  const decorated = new Map<THREE.BufferGeometry, CellDecor>()
  let disposed = false

  const removeDecor = (decor: CellDecor) => {
    decor.source.removeEventListener('dispose', decor.onSourceDispose)
    for (const mesh of decor.meshes) mesh.removeFromParent()
    decor.tracker.disposeAll()
    decorated.delete(decor.source)
  }

  const attachDecor = (
    source: THREE.BufferGeometry,
    parent: THREE.Object3D,
    lights: FestiveLightBuilder,
    solids?: FestiveSolidBuilder,
  ) => {
    const cellTracker = createThreeResourceTracker()
    const decor: CellDecor = {
      source,
      onSourceDispose: () => removeDecor(decor),
      meshes: [],
      lightCount: lights.count,
      tracker: cellTracker,
    }
    if (lights.count > 0) {
      decor.meshes.push(
        createFestiveLightMesh(lights.build(cellTracker), lightMat, 'christmas-city-lights'),
      )
    }
    if (solids && solids.partCount > 0) {
      const props = new THREE.Mesh(solids.build(cellTracker), solidMat)
      props.name = 'christmas-city-props'
      decor.meshes.push(props)
    }
    for (const mesh of decor.meshes) parent.add(mesh)
    // City cells free their geometry when the train moves on; the decorations go with them
    source.addEventListener('dispose', decor.onSourceDispose)
    decorated.set(source, decor)
  }

  const decorateBuildings = (mesh: THREE.Mesh, parent: THREE.Object3D) => {
    const lights = createFestiveLightBuilder(maxLights)
    const solids = createFestiveSolidBuilder()
    let props = 0
    for (const building of extractFestiveBuildings(mesh.geometry)) {
      if (lights.isFull) break
      const first = building.walls[0]!
      const rng = createFestiveRandom(
        Math.floor(building.seed * 1e6) ^ Math.floor(Math.abs(first.ax * 71 + first.ay * 131)),
      )
      const tall = building.height > 12
      if (rng() < (tall ? 0.62 : 0.4)) lightBuilding(building, lights, rng)

      const propRoll = rng()
      if (props >= (compact ? 2 : 5) || propRoll > (tall ? 0.34 : 0.12)) continue
      // Stand clear of the roof edge and of the water tank at the center of larger roofs
      const cx = building.walls.reduce((sum, w) => sum + w.ax, 0) / building.walls.length
      const cy = building.walls.reduce((sum, w) => sum + w.ay, 0) / building.walls.length
      const wantsTree = propRoll < 0.12
      const turn = rng() * Math.PI * 2
      for (let k = 0; k < 6; k++) {
        const x = cx + 4.2 * Math.cos(turn + (k * Math.PI) / 3)
        const y = cy + 4.2 * Math.sin(turn + (k * Math.PI) / 3)
        if (footprintClearance(building.walls, x, y) < (wantsTree ? 1.9 : 1.2)) continue
        if (wantsTree) addRooftopTree(solids, lights, x, y, building.topZ)
        else {
          const color = rng() < 0.6 ? 0xffcf4a : 0xff4a3d
          addStarLantern(solids, lights, x, y, building.topZ, color)
        }
        props++
        break
      }
    }
    attachDecor(mesh.geometry, parent, lights, solids)
  }

  // Tree meshes share one geometry across all cells, so they are keyed by mesh instead.
  type TreeDecor = { trees: THREE.InstancedMesh; mesh?: THREE.Mesh; tracker: ThreeResourceTracker }
  const decoratedTrees = new Map<THREE.InstancedMesh, TreeDecor>()
  const removeTreeDecor = (decor: TreeDecor) => {
    decor.mesh?.removeFromParent()
    decor.tracker.disposeAll()
    decoratedTrees.delete(decor.trees)
  }

  const stationTracker = createThreeResourceTracker()
  const stationMeshes: THREE.Mesh[] = []
  let stationLightCount = 0
  const stationLightMat = createFestiveLightMaterial(
    tracker,
    frame,
    compact ? [320, 460] : [520, 760],
  )
  for (const leg of legs) {
    if (!leg.frameSampler || !leg.elevSampler) continue
    const lights = createFestiveLightBuilder()
    for (const center of leg.stationCenters) {
      const elevation = leg.elevSampler.sampleAt(center)
      if (elevation.structure === 'underground' || elevation.metroZ < 0) continue
      const start = Math.max(2, center - 27)
      const end = Math.min(leg.frameSampler.totalLength - 2, center + 27)
      const step = compact ? 2.8 : 1.5
      let n = 0
      for (let d = start; d <= end; d += step, n++) {
        // Leave the roof-mounted station nameboard at the center readable
        if (Math.abs(d - center) < 3.4) continue
        const at = leg.frameSampler.sampleAt(d)
        for (const side of [-1, 1]) {
          // Outer canopy fascia: 8.47m from the centerline, 4.12m to 4.46m above the rails
          const swag = 0.22 * Math.abs(Math.sin((n * Math.PI) / 4))
          lights.add(
            at.x + at.nx * side * 8.6,
            at.y + at.ny * side * 8.6,
            elevation.metroZ + 4.42 - swag,
            FESTIVE_BULB_COLORS[n % FESTIVE_BULB_COLORS.length]!,
            0.09,
            (n * 0.618 + (side > 0 ? 0.5 : 0)) % 1,
          )
        }
      }
    }
    if (lights.count === 0) continue
    stationLightCount += lights.count
    const mesh = createFestiveLightMesh(
      lights.build(stationTracker),
      stationLightMat,
      'christmas-station-lights',
    )
    leg.group.add(mesh)
    stationMeshes.push(mesh)
  }

  return {
    programSample: new THREE.Mesh(tracker.trackGeo(new THREE.BoxGeometry()), solidMat),
    get stats() {
      let lightCount = stationLightCount
      for (const decor of decorated.values()) lightCount += decor.lightCount
      return {
        decoratedMeshes: decorated.size + decoratedTrees.size,
        lightCount,
        stationLightCount,
      }
    },
    update(surfaceVisible) {
      if (disposed || !cityGroup || !surfaceVisible) return
      // Trees have no geometry of their own to announce eviction, so check that their cell is alive
      for (const decor of decoratedTrees.values()) {
        if (decor.trees.parent?.parent !== cityGroup) removeTreeDecor(decor)
      }

      let nearest: { mesh: THREE.Mesh; cell: THREE.Object3D } | undefined
      let nearestDist = Infinity
      for (const cell of cityGroup.children) {
        const distance = Math.hypot(cell.position.x, cell.position.y)
        const inReach = cell.visible && distance <= radius
        let treesSeen = false
        for (const child of cell.children) {
          if (!(child instanceof THREE.Mesh)) continue
          if (child.name.startsWith('christmas-')) {
            child.visible = inReach
            continue
          }
          if (!inReach || distance >= nearestDist) continue
          if (child instanceof THREE.InstancedMesh) {
            // Trunks and canopies share the same placements; light each tree once
            if (treesSeen) continue
            treesSeen = true
            if (decoratedTrees.has(child)) continue
          } else if (!child.geometry.getAttribute('rooms') || decorated.has(child.geometry)) {
            continue
          }
          nearest = { mesh: child, cell }
          nearestDist = distance
        }
      }
      if (!nearest) return
      const { mesh, cell } = nearest
      if (mesh instanceof THREE.InstancedMesh) {
        const treeTracker = createThreeResourceTracker()
        const maxTrees = compact ? 3 : 8
        const lights = createFestiveLightBuilder(maxTrees * 20)
        // The mesh itself only holds the trees at its own level of detail
        const trees = mesh.userData.trees as BlockTrees
        lightParkTrees(trees, lights, createFestiveRandom(trees.count * 977 + 5), maxTrees)
        const decor: TreeDecor = { trees: mesh, tracker: treeTracker }
        if (lights.count > 0) {
          decor.mesh = createFestiveLightMesh(
            lights.build(treeTracker),
            lightMat,
            'christmas-tree-lights',
          )
          cell.add(decor.mesh)
        }
        decoratedTrees.set(mesh, decor)
      } else {
        decorateBuildings(mesh, cell)
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const decor of [...decorated.values()]) removeDecor(decor)
      for (const decor of [...decoratedTrees.values()]) removeTreeDecor(decor)
      for (const mesh of stationMeshes) mesh.removeFromParent()
      stationMeshes.length = 0
      stationLightCount = 0
      stationTracker.disposeAll()
    },
  }
}
