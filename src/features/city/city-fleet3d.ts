import * as THREE from 'three'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import { createVehicleMaterial } from './vehicles/vehicle-material.ts'
import {
  buildVehicleGeometry,
  paintVehicleAtlas,
  VEHICLES,
  type VehicleKind,
} from './vehicles/vehicle-types.ts'

export type FleetVehicle = {
  kind: VehicleKind
  paint: number
  x: number
  y: number
  z: number
  /** Unit vector of the direction of travel. */
  dx: number
  dy: number
  /** Radians, positive uphill. */
  pitch?: number
  /** Metres driven, for the wheels. */
  rolled: number
  steer: number
  braking: number
}

export type VehicleFleet = {
  group: THREE.Group
  setLighting: (mode: RideLightingMode) => void
  /** Starts a new frame, seen from `eye` in the group's own coordinates. */
  begin: (eye: { x: number; y: number; z: number }) => void
  add: (vehicle: FleetVehicle) => void
  /** Darkens the ground under something the fleet does not draw itself. */
  addShadow: (
    at: { x: number; y: number; z: number; dx: number; dy: number },
    size: { length: number; width: number },
  ) => void
  end: () => void
  dispose: () => void
}

/** Distances from the camera at which a vehicle drops to its second and third level of detail. */
const DETAIL_METERS = [26, 85]
const SHADOWS_WITHIN_M = 120

function createContactTexture(): THREE.DataTexture {
  const size = 32
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = Math.abs((x + 0.5) / size - 0.5) * 2
      const v = Math.abs((y + 0.5) / size - 0.5) * 2
      // Dark under the body, gone a little way past its edge
      const soft = (at: number) => 1 - THREE.MathUtils.smoothstep(at, 0.45, 1)
      data[(y * size + x) * 4 + 3] = Math.round(255 * soft(u) * soft(v))
    }
  }
  const texture = new THREE.DataTexture(data, size, size)
  texture.magFilter = texture.minFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

type Batch = { mesh: THREE.InstancedMesh; motion: THREE.InstancedBufferAttribute; count: number }

/**
 * Draws every ordinary road vehicle: one instanced mesh per kind and level of detail, all sharing
 * one painted atlas and one material.
 */
export function createVehicleFleet(params: {
  tracker: ThreeResourceTracker
  capacity: number
  compact: boolean
}): VehicleFleet {
  const { tracker, capacity, compact } = params
  const { trackGeo, trackMat, trackTex } = tracker
  const group = new THREE.Group()
  const atlas = paintVehicleAtlas()
  trackTex(atlas.color)
  trackTex(atlas.surface)
  const look = createVehicleMaterial(atlas)
  trackMat(look.material)

  // Two-wheelers are most of the traffic; no other kind ever fills half of it
  const batches = new Map<string, Batch>()
  const batchFor = (kind: VehicleKind, detail: 0 | 1 | 2): Batch => {
    const key = `${kind}:${detail}`
    let batch = batches.get(key)
    if (batch) return batch
    const geometry = trackGeo(buildVehicleGeometry(kind, detail))
    const mesh = new THREE.InstancedMesh(geometry, look.material, capacity)
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage)
    const motion = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
    motion.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute('motion', motion)
    mesh.count = 0
    mesh.visible = false
    mesh.receiveShadow = detail < 2
    mesh.castShadow = detail < 2
    // They are all around the camera, so one sphere around them never leaves the view
    mesh.frustumCulled = false
    group.add(mesh)
    batch = { mesh, motion, count: 0 }
    batches.set(key, batch)
    return batch
  }

  const contacts = new THREE.InstancedMesh(
    trackGeo(new THREE.PlaneGeometry(1, 1)),
    trackMat(
      new THREE.MeshBasicMaterial({
        map: trackTex(createContactTexture()),
        color: 0x000000,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
    ),
    capacity + 24,
  )
  contacts.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  contacts.renderOrder = -14
  contacts.frustumCulled = false
  contacts.count = 0
  group.add(contacts)
  let contactCount = 0

  const matrix = new THREE.Matrix4()
  const color = new THREE.Color()
  let eye = { x: 0, y: 0, z: 0 }

  const addShadow: VehicleFleet['addShadow'] = ({ x, y, z, dx, dy }, { length, width }) => {
    if (contactCount >= contacts.instanceMatrix.count) return
    const w = width * 1.45
    const l = length * 1.16
    const { elements } = matrix
    // Columns: right, forward, up, place
    elements[0] = dy * w
    elements[1] = -dx * w
    elements[2] = 0
    elements[3] = 0
    elements[4] = dx * l
    elements[5] = dy * l
    elements[6] = 0
    elements[7] = 0
    elements[8] = elements[9] = 0
    elements[10] = 1
    elements[11] = 0
    elements[12] = x
    elements[13] = y
    elements[14] = z + 0.045
    elements[15] = 1
    contacts.setMatrixAt(contactCount++, matrix)
  }

  return {
    group,
    setLighting: look.setLighting,
    begin(from) {
      eye = from
      contactCount = 0
      for (const batch of batches.values()) batch.count = 0
    },
    add(vehicle) {
      const { x, y, z, dx, dy, pitch = 0 } = vehicle
      const distance = Math.hypot(x - eye.x, y - eye.y, z - eye.z)
      const detail = compact
        ? distance < 18
          ? 1
          : 2
        : distance < DETAIL_METERS[0]!
          ? 0
          : distance < DETAIL_METERS[1]!
            ? 1
            : 2
      const batch = batchFor(vehicle.kind, detail)
      if (batch.count >= capacity) return
      const i = batch.count++
      const cos = Math.cos(pitch)
      const sin = Math.sin(pitch)
      const { elements } = matrix
      elements[0] = dy
      elements[1] = -dx
      elements[2] = 0
      elements[3] = 0
      elements[4] = dx * cos
      elements[5] = dy * cos
      elements[6] = sin
      elements[7] = 0
      elements[8] = -dx * sin
      elements[9] = -dy * sin
      elements[10] = cos
      elements[11] = 0
      elements[12] = x
      elements[13] = y
      elements[14] = z
      elements[15] = 1
      batch.mesh.setMatrixAt(i, matrix)
      batch.mesh.setColorAt(i, color.setHex(vehicle.paint))
      batch.motion.setXYZW(i, vehicle.rolled, vehicle.steer, vehicle.braking, 0)
      if (distance < SHADOWS_WITHIN_M) addShadow(vehicle, VEHICLES[vehicle.kind])
    },
    addShadow,
    end() {
      for (const { mesh, motion, count } of batches.values()) {
        mesh.count = count
        mesh.visible = count > 0
        if (count === 0) continue
        for (const [attribute, size] of [
          [mesh.instanceMatrix, 16],
          [mesh.instanceColor!, 3],
          [motion, 4],
        ] as const) {
          attribute.clearUpdateRanges()
          attribute.addUpdateRange(0, count * size)
          attribute.needsUpdate = true
        }
      }
      contacts.count = contactCount
      contacts.visible = contactCount > 0
      contacts.instanceMatrix.needsUpdate = true
    },
    dispose() {
      for (const { mesh } of batches.values()) mesh.dispose()
      contacts.dispose()
      batches.clear()
      group.clear()
    },
  }
}
