import * as THREE from 'three'

/** The haze has swallowed anything further away than this. */
const DRAW_REACH_M = 3_000
/** Only what stands this close can throw a shadow into the part of the scene that shows them. */
const SHADOW_REACH_M = 300
/** How far the ride travels before the nearest pieces are looked up again. */
const STEP_M = 40
/** Few enough to go unnoticed in one frame. */
const MESHES_PER_FRAME = 4

type Lineside = {
  mesh: THREE.InstancedMesh
  /** Every piece along the line, in its original order. */
  all: Float32Array
  toMesh: THREE.Matrix4
  sorted?: { x: number; y: number }
  /** Pieces that cast shadows come first, then the others in sight. */
  near: number
  drawn: number
}

/**
 * Piers, lamps and masts are batched per line, and a line is up to 40 km long. This draws only the
 * ones in sight of the ride, and only the nearest into the shadow map.
 */
export function createLinesideCulling(
  leg: THREE.Object3D,
  skip: ReadonlySet<THREE.Object3D>,
): { update: (x: number, y: number) => void } {
  const items: Lineside[] = []
  leg.traverse((mesh) => {
    if (!(mesh instanceof THREE.InstancedMesh) || skip.has(mesh) || mesh.count < 24) return
    // Kept for the whole line, so that culling never depends on which pieces are drawn now
    mesh.computeBoundingSphere()
    const toLeg = new THREE.Matrix4()
    for (let at: THREE.Object3D = mesh; at !== leg; at = at.parent!) {
      at.updateMatrix()
      toLeg.premultiply(at.matrix)
    }
    const all = (mesh.instanceMatrix.array as Float32Array).slice(0, mesh.count * 16)
    const item: Lineside = {
      mesh,
      all,
      toMesh: toLeg.invert(),
      near: mesh.count,
      drawn: mesh.count,
    }
    mesh.onBeforeShadow = () => {
      mesh.count = item.near
    }
    mesh.onAfterShadow = () => {
      mesh.count = item.drawn
    }
    items.push(item)
  })

  const focus = new THREE.Vector3()
  const sort = (item: Lineside) => {
    const { mesh, all } = item
    const target = mesh.instanceMatrix.array as Float32Array
    let n = 0
    for (const [from, to] of [
      [0, SHADOW_REACH_M],
      [SHADOW_REACH_M, DRAW_REACH_M],
    ] as const) {
      for (let i = 0; i < all.length; i += 16) {
        const distance = Math.hypot(all[i + 12]! - focus.x, all[i + 13]! - focus.y)
        if (distance < from || distance >= to) continue
        for (let k = 0; k < 16; k++) target[n * 16 + k] = all[i + k]!
        n++
      }
      if (from === 0) item.near = n
    }
    item.drawn = mesh.count = n
    item.sorted = { x: focus.x, y: focus.y }
    mesh.instanceMatrix.clearUpdateRanges()
    mesh.instanceMatrix.addUpdateRange(0, n * 16)
    mesh.instanceMatrix.needsUpdate = true
  }

  return {
    /** `x` and `y` say where the ride is, in the leg's own metres. */
    update(x, y) {
      let left = MESHES_PER_FRAME
      for (const item of items) {
        focus.set(x, y, 0).applyMatrix4(item.toMesh)
        const { sorted } = item
        const moved = sorted ? Math.hypot(sorted.x - focus.x, sorted.y - focus.y) : Infinity
        // A jump along the line must not leave the ride without piers for even one frame
        if (moved < STEP_M || (moved < SHADOW_REACH_M && left <= 0)) continue
        sort(item)
        left--
      }
    },
  }
}
