import * as THREE from 'three'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import {
  CHRISTMAS_TRAIN_DECOR_MAX_CARS,
  CHRISTMAS_TRAIN_GARLAND_RADIUS_METERS,
} from './christmas-config.ts'
import {
  createFestiveLightBuilder,
  createFestiveLightMaterial,
  createFestiveSolidBuilder,
  createFestiveSolidMaterial,
  FESTIVE_BULB_COLORS,
  type FestiveFrameUniforms,
} from './christmas-festive-materials.ts'

/** The rendered consist, read only: decorations copy each car's pose and never change the train. */
export type FestiveConsist = { carGroups: readonly THREE.Group[] }

const PINE = 0x1f6b3a
const SWAG_METERS = 1.54
const SWAG_STEPS = 4
const GARLAND_X = 1.5
const GARLAND_Z = 3.34

type CarKind = 'cab' | 'middle'

/** Height of the draped garland: high at each hook, dipping between them, above the windows. */
function garlandZ(y: number, yStart: number): number {
  const t = ((y - yStart) / SWAG_METERS) % 1
  return GARLAND_Z - 0.17 * Math.sin(Math.PI * t)
}

function buildCarDecor(kind: CarKind, tracker: ThreeResourceTracker) {
  const solids = createFestiveSolidBuilder()
  const lights = createFestiveLightBuilder()
  // Same body extents as the consist: the cab car's nose tapers past y = 8.9
  const yStart = -10.01
  const swags = kind === 'cab' ? 12 : 13
  const yEnd = yStart + swags * SWAG_METERS

  for (const side of [-1, 1]) {
    const points: THREE.Vector3[] = []
    for (let i = 0; i <= swags * SWAG_STEPS; i++) {
      const y = yStart + (i * SWAG_METERS) / SWAG_STEPS
      points.push(new THREE.Vector3(side * GARLAND_X, y, garlandZ(y, yStart)))
    }
    const garland = new THREE.CurvePath<THREE.Vector3>()
    for (let i = 1; i < points.length; i++) {
      garland.add(new THREE.LineCurve3(points[i - 1]!, points[i]!))
    }
    solids.add(new THREE.TubeGeometry(garland, swags * SWAG_STEPS, 0.045, 4), PINE)
    const bulbStep = SWAG_METERS / 4
    for (let i = 0; i * bulbStep <= yEnd - yStart + 0.01; i++) {
      const y = yStart + i * bulbStep
      lights.add(
        side * (GARLAND_X + 0.05),
        y,
        garlandZ(y, yStart) - 0.03,
        FESTIVE_BULB_COLORS[i % FESTIVE_BULB_COLORS.length]!,
        0.05,
        (i * 0.618 + (side > 0 ? 0.31 : 0)) % 1,
      )
    }
  }

  if (kind === 'cab') {
    // Wreath and bow on the nose, below the windshield and between the headlights
    const tilt = Math.atan2(0.19, 0.82)
    const place = (geometry: THREE.BufferGeometry) => {
      geometry.rotateX(-tilt)
      return geometry.translate(0, 10.56, 1.6)
    }
    const ring = new THREE.TorusGeometry(0.33, 0.085, 6, 16)
    ring.rotateX(Math.PI / 2)
    solids.add(place(ring), PINE)
    for (const side of [-1, 1]) {
      const loop = new THREE.ConeGeometry(0.11, 0.24, 6)
      loop.rotateZ((side * Math.PI) / 2)
      loop.translate(side * 0.11, 0.09, -0.3)
      solids.add(place(loop), 0xd21f2b, { glow: 0.25 })
    }
    const berry = new THREE.Vector3()
    for (let i = 0; i < 8; i++) {
      const angle = ((i + 0.5) * Math.PI) / 4
      berry.set(0.33 * Math.cos(angle), 0.1, 0.33 * Math.sin(angle))
      berry.applyAxisAngle(new THREE.Vector3(1, 0, 0), -tilt)
      const color = i % 2 === 0 ? 0xffd66b : 0xff3b30
      lights.add(berry.x, berry.y + 10.56, berry.z + 1.6, color, 0.045, (i * 0.37) % 1)
    }
  }

  return { solid: solids.build(tracker), light: lights.build(tracker), lightCount: lights.count }
}

export type ChristmasTrainDecorSystem = {
  group: THREE.Group
  update: (consists: readonly FestiveConsist[], visible: boolean) => void
  dispose: () => void
  readonly stats: { decoratedCars: number; garlandCars: number; drawCalls: number }
}

/**
 * Decorates every visible train with four instanced draw calls in total. Each frame copies the
 * poses the train layer already computed, so decorations stay locked to their cars.
 */
export function createChristmasTrainDecor(options: {
  tracker: ThreeResourceTracker
  frame: FestiveFrameUniforms
  compact: boolean
}): ChristmasTrainDecorSystem {
  const { tracker, frame, compact } = options
  const group = new THREE.Group()
  group.name = 'christmas-train-decor'
  const solidMat = createFestiveSolidMaterial(tracker, frame)
  const lightMat = createFestiveLightMaterial(tracker, frame, compact ? [380, 560] : [650, 900])
  const garlandRadiusSq =
    (compact
      ? CHRISTMAS_TRAIN_GARLAND_RADIUS_METERS * 0.6
      : CHRISTMAS_TRAIN_GARLAND_RADIUS_METERS) ** 2

  const createKind = (kind: CarKind) => {
    const decor = buildCarDecor(kind, tracker)
    const garlands = new THREE.InstancedMesh(decor.solid, solidMat, CHRISTMAS_TRAIN_DECOR_MAX_CARS)
    const bulbs = new THREE.InstancedMesh(decor.light, lightMat, CHRISTMAS_TRAIN_DECOR_MAX_CARS)
    garlands.name = `christmas-train-${kind}-garlands`
    bulbs.name = `christmas-train-${kind}-bulbs`
    bulbs.renderOrder = 24
    for (const mesh of [garlands, bulbs]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      mesh.frustumCulled = false
      mesh.count = 0
      mesh.visible = false
      group.add(mesh)
    }
    return { garlands, bulbs }
  }
  const cab = createKind('cab')
  const middle = createKind('middle')
  const meshes = [cab.garlands, cab.bulbs, middle.garlands, middle.bulbs]
  const turnAround = new THREE.Matrix4().makeRotationZ(Math.PI)
  const matrix = new THREE.Matrix4()
  let disposed = false

  return {
    group,
    get stats() {
      return {
        decoratedCars: cab.bulbs.count + middle.bulbs.count,
        garlandCars: cab.garlands.count + middle.garlands.count,
        drawCalls: meshes.filter((mesh) => mesh.visible).length,
      }
    },
    update(consists, visible) {
      if (disposed) return
      for (const mesh of meshes) mesh.count = 0
      if (visible) {
        for (const consist of consists) {
          const cars = consist.carGroups
          for (let i = 0; i < cars.length; i++) {
            const car = cars[i]!
            if (!car.visible) continue
            const isTail = i === cars.length - 1
            const kind = i === 0 || isTail ? cab : middle
            if (kind.bulbs.count >= CHRISTMAS_TRAIN_DECOR_MAX_CARS) continue
            car.updateMatrix()
            matrix.copy(car.matrix)
            // The tail car is the lead car facing the other way
            if (isTail) matrix.multiply(turnAround)
            kind.bulbs.setMatrixAt(kind.bulbs.count++, matrix)
            const { x, y } = car.position
            if (x * x + y * y <= garlandRadiusSq) {
              kind.garlands.setMatrixAt(kind.garlands.count++, matrix)
            }
          }
        }
      }
      for (const mesh of meshes) {
        mesh.visible = mesh.count > 0
        if (mesh.visible) mesh.instanceMatrix.needsUpdate = true
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      group.removeFromParent()
      group.clear()
      for (const mesh of meshes) mesh.dispose()
    },
  }
}
