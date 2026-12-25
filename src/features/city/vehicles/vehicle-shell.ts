import * as THREE from 'three'
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

/** Vehicle space: x to the right, y forward, z up, in metres, with the wheels on z = 0. */
export type Outline = readonly (readonly [y: number, z: number])[]

export type Shell = {
  /** The body seen from the side, from the front bumper's lower edge over the roof to the rear's. */
  outline: Outline
  /** Lower edge of the side panels. */
  bottom: number
  /** Half the body's width at this place. */
  half: (y: number, z: number) => number
  /** How far the front and rear corners sweep back, seen from above. */
  nose?: number
  tail?: number
  /** Radius of the edge between the top and the sides. */
  round?: number
  /** Leaves the sides open, for a roof or a hood on its own. */
  openSides?: boolean
}

/** A smooth line through the outline's points, without overshoot; `steps` pieces between two. */
export function smoothOutline(outline: Outline, steps: number): [number, number][] {
  const count = outline.length
  const gaps = outline
    .slice(1)
    .map((p, i) => Math.hypot(p[0] - outline[i]![0], p[1] - outline[i]![1]))
  // The direction at each point leans towards its shorter side, where the bend is tighter
  const slopes = outline.map((p, i): [number, number] => {
    const before = outline[Math.max(0, i - 1)]!
    const after = outline[Math.min(count - 1, i + 1)]!
    const a = gaps[i - 1] ?? gaps[i]!
    const b = gaps[i] ?? gaps[i - 1]!
    const mix = (k: 0 | 1) =>
      i === 0
        ? (after[k] - p[k]) / b
        : i === count - 1
          ? (p[k] - before[k]) / a
          : (((p[k] - before[k]) / a) * b + ((after[k] - p[k]) / b) * a) / (a + b)
    return [mix(0), mix(1)]
  })
  const points: [number, number][] = []
  for (let i = 0; i < count - 1; i++) {
    for (let step = 0; step < steps; step++) {
      const t = step / steps
      const at = (k: 0 | 1) =>
        (2 * t ** 3 - 3 * t ** 2 + 1) * outline[i]![k] +
        (t ** 3 - 2 * t ** 2 + t) * gaps[i]! * slopes[i]![k] +
        (3 * t ** 2 - 2 * t ** 3) * outline[i + 1]![k] +
        (t ** 3 - t ** 2) * gaps[i]! * slopes[i + 1]![k]
      points.push([at(0), at(1)])
    }
  }
  points.push([...outline[count - 1]!])
  return points
}

/** Height of the outline's top at a place along the vehicle. */
export function outlineTop(points: readonly (readonly [number, number])[], y: number): number {
  let top = -Infinity
  for (let i = 1; i < points.length; i++) {
    const [y0, z0] = points[i - 1]!
    const [y1, z1] = points[i]!
    if (y > Math.max(y0, y1) || y < Math.min(y0, y1)) continue
    const t = Math.abs(y1 - y0) < 1e-6 ? 1 : (y - y0) / (y1 - y0)
    top = Math.max(top, z0 + (z1 - z0) * t, Math.abs(y1 - y0) < 1e-6 ? z0 : -Infinity)
  }
  return top
}

function facesOf(rows: THREE.Vector3[][], flip = false): number[] {
  const out: number[] = []
  const push = (...points: THREE.Vector3[]) => {
    for (const p of points) out.push(p.x, p.y, p.z)
  }
  for (let i = 0; i < rows.length - 1; i++) {
    for (let j = 0; j < rows[i]!.length - 1; j++) {
      const a = rows[i]![j]!
      const b = rows[i]![j + 1]!
      const c = rows[i + 1]![j + 1]!
      const d = rows[i + 1]![j]!
      if (flip) push(a, c, b, a, d, c)
      else push(a, b, c, a, c, d)
    }
  }
  return out
}

/** Smooth across gentle bends, sharp at real edges. */
function creaseNormals(positions: Float32Array, creaseCos: number): Float32Array {
  const faces = positions.length / 9
  const normals = new Float32Array(positions.length)
  const faceNormals = new Float32Array(faces * 3)
  const byPlace = new Map<string, number[]>()
  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const c = new THREE.Vector3()
  for (let f = 0; f < faces; f++) {
    a.fromArray(positions, f * 9)
    b.fromArray(positions, f * 9 + 3)
    c.fromArray(positions, f * 9 + 6)
    // Length is twice the area, which weighs the average below
    b.sub(a)
      .cross(c.sub(a))
      .toArray(faceNormals, f * 3)
    for (let k = 0; k < 3; k++) {
      const at = f * 9 + k * 3
      const key = `${Math.round(positions[at]! * 2e3)},${Math.round(positions[at + 1]! * 2e3)},${Math.round(positions[at + 2]! * 2e3)}`
      const list = byPlace.get(key)
      if (list) list.push(f * 3 + k)
      else byPlace.set(key, [f * 3 + k])
    }
  }
  const own = new THREE.Vector3()
  const other = new THREE.Vector3()
  const sum = new THREE.Vector3()
  for (const corners of byPlace.values()) {
    for (const corner of corners) {
      own.fromArray(faceNormals, Math.floor(corner / 3) * 3)
      const length = own.length()
      sum.set(0, 0, 0)
      for (const neighbour of corners) {
        other.fromArray(faceNormals, Math.floor(neighbour / 3) * 3)
        if (own.dot(other) >= creaseCos * length * other.length()) sum.add(other)
      }
      sum.normalize().toArray(normals, corner * 3)
    }
  }
  return normals
}

/** A car-like body: the outline swept across the width, closed by side panels. */
export function buildShell(shell: Shell, detail: 0 | 1 | 2): THREE.BufferGeometry {
  const { bottom, half, nose = 0, tail = 0, round = 0.07, openSides } = shell
  const line = smoothOutline(shell.outline, [4, 2, 1][detail]!)
  const inset = detail === 0 ? [0, 0.12, 0.42, 1] : detail === 1 ? [0, 0.35, 1] : [0.3]
  const inner = detail === 0 ? [0.72, 0.36, 0] : [0]

  const strip: THREE.Vector3[][] = []
  line.forEach(([y, z], k) => {
    const before = line[Math.max(0, k - 1)]!
    const after = line[Math.min(line.length - 1, k + 1)]!
    // Outwards, square to the outline
    const dy = after[0] - before[0]
    const dz = after[1] - before[1]
    const length = Math.hypot(dy, dz) || 1
    const outY = dz / length
    const outZ = -dy / length
    const w = half(y, z)
    const r = Math.min(round, w * 0.4)
    const place = (x: number, drop: number) => {
      const t = Math.abs(x) / w
      const sweep = outY > 0 ? -nose * outY * t ** 3 : -tail * outY * t ** 3
      return new THREE.Vector3(x, y - outY * drop + sweep, z - outZ * drop - 0.012 * t * t * outZ)
    }
    const right = [
      ...inset.map((f) => {
        const d = f * r
        return place(w - d, r - Math.sqrt(Math.max(0, r * r - (r - d) ** 2)))
      }),
      ...inner.map((t) => place((w - r) * t, 0)),
    ]
    const left = right
      .slice(0, -1)
      .map((p) => new THREE.Vector3(-p.x, p.y, p.z))
      .reverse()
    strip.push([...right, ...left])
  })
  const positions = facesOf(strip)

  if (!openSides) {
    const rows = [9, 4, 2][detail]!
    for (const side of [1, -1]) {
      const panel = strip.map((row) => {
        const edge = side === 1 ? row[0]! : row.at(-1)!
        return Array.from({ length: rows + 1 }, (_, j) => {
          const z = edge.z + ((bottom - edge.z) * j) / rows
          return new THREE.Vector3(j === 0 ? edge.x : side * half(edge.y, z), edge.y, z)
        })
      })
      positions.push(...facesOf(panel, side === 1))
    }
  }
  const geometry = new THREE.BufferGeometry()
  const array = new Float32Array(positions)
  geometry.setAttribute('position', new THREE.BufferAttribute(array, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(creaseNormals(array, 0.72), 3))
  return geometry
}

/** Where a corner of a part finds its colour in the paint atlas, given its place and its face. */
export type PaintAt = (at: THREE.Vector3, face: THREE.Vector3) => readonly [u: number, v: number]

export type PartOptions = {
  /** The part turns with a wheel around this axle; steered wheels also turn with the road. */
  axle?: { x: number; y: number; z: number; steered?: boolean }
  /** Cuts round openings for the wheels out of the sides. */
  arches?: { front: number; rear: number; radius: number; z: number }
}

/** Collects parts into one geometry, so that a whole vehicle is a single draw call. */
export function createPartBuilder() {
  const parts: THREE.BufferGeometry[] = []
  return {
    add(source: THREE.BufferGeometry, paint: PaintAt, options: PartOptions = {}) {
      const geometry = source.index ? source.toNonIndexed() : source
      const position = geometry.getAttribute('position')
      const count = position.count
      const uv = new Float32Array(count * 2)
      const axle = new Float32Array(count * 4)
      const arch = new Float32Array(count * 4)
      const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const
      const face = new THREE.Vector3()
      const edge = new THREE.Vector3()
      for (let i = 0; i < count; i += 3) {
        p.forEach((corner, k) => corner.fromBufferAttribute(position, i + k))
        face.subVectors(p[1], p[0]).cross(edge.subVectors(p[2], p[0])).normalize()
        p.forEach((corner, k) => uv.set(paint(corner, face), (i + k) * 2))
      }
      for (let i = 0; i < count; i++) {
        if (options.axle) {
          const { x, y, z, steered } = options.axle
          axle.set([x, y, z, steered ? 2 : 1], i * 4)
        }
        if (options.arches) {
          const { front, rear, radius, z } = options.arches
          arch.set([front, rear, radius, z], i * 4)
        }
      }
      const part = new THREE.BufferGeometry()
      part.setAttribute('position', position)
      part.setAttribute('normal', geometry.getAttribute('normal'))
      part.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
      part.setAttribute('axle', new THREE.BufferAttribute(axle, 4))
      part.setAttribute('arch', new THREE.BufferAttribute(arch, 4))
      parts.push(part)
    },
    build(): THREE.BufferGeometry {
      const geometry = mergeVertices(mergeGeometries(parts), 1e-4)
      geometry.computeBoundingSphere()
      return geometry
    },
  }
}
export type PartBuilder = ReturnType<typeof createPartBuilder>
