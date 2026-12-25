import * as THREE from 'three'
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

/** Size of the tree model before it is scaled to a measured tree. Christmas lights rely on it. */
export const TREE_MODEL_RADIUS = 3
export const TREE_MODEL_HEIGHT = 6.4

/** What a vertex belongs to, in the `part` attribute. */
const TRUNK = 0
const CORE = 1
const LEAVES = 2

function createRandom(seed: number) {
  let state = seed
  return () => (state = (state * 16807) % 2147483647) / 2147483647
}

/** Stretches a point on the unit ball into the crown: flat underneath, domed on top. */
function toCrown(p: THREE.Vector3): THREE.Vector3 {
  return p.set(p.x, p.y, 0.62 + p.z * (p.z < 0 ? 0.24 : 0.36))
}

/**
 * A tree of `cards` leaf clusters around a dark core, so that the outline is made of leaves rather
 * than of polygons. Normals point away from the crown's middle, which shades the cards as one crown.
 * The trunk and core come first in the index: `userData.solidIndices` of it draw a whole tree.
 */
export function createTreeGeometry(cards: number, coreDetail: number): THREE.BufferGeometry {
  const random = createRandom(11)
  const position: number[] = []
  const normal: number[] = []
  const uv: number[] = []
  const part: number[] = []
  const index: number[] = []

  const loose = new THREE.IcosahedronGeometry(1, coreDetail)
  loose.deleteAttribute('uv')
  loose.deleteAttribute('normal')
  const core = mergeVertices(loose)
  loose.dispose()
  const corePosition = core.getAttribute('position')
  const point = new THREE.Vector3()
  for (let i = 0; i < corePosition.count; i++) {
    point.fromBufferAttribute(corePosition, i).normalize()
    const { x, y, z } = point
    const bump = 0.8 + 0.1 * Math.sin(x * 4.1 + 1.3) * Math.sin(y * 3.7 + 0.4 + z * 2.2)
    toCrown(point.multiplyScalar(bump))
    position.push(point.x, point.y, point.z)
    normal.push(x, y, z)
    // The middle of the leaf texture is solid
    uv.push(0.5, 0.5)
    part.push(CORE)
  }
  index.push(...core.getIndex()!.array)
  const solidCount = index.length
  core.dispose()

  const center = new THREE.Vector3()
  const outward = new THREE.Vector3()
  const across = new THREE.Vector3()
  const along = new THREE.Vector3()
  for (let c = 0; c < cards; c++) {
    // Evenly spread over the ball, leaving out the shaded underside
    const z = 1 - ((c + 0.5) / cards) * 1.55
    const angle = c * 2.39996
    const ring = Math.sqrt(1 - z * z)
    outward.set(ring * Math.cos(angle), ring * Math.sin(angle), z)
    center.copy(outward).multiplyScalar(0.72 + 0.2 * random())
    across
      .set(random() - 0.5, random() - 0.5, random() - 0.5)
      .cross(outward)
      .normalize()
    along.crossVectors(outward, across)
    // Tilted out of the surface, so that some cards are always seen face on
    along.addScaledVector(outward, (random() - 0.5) * 1.6).normalize()
    const half = (0.36 + 0.18 * random()) * Math.sqrt(46 / cards)
    const first = position.length / 3
    for (const [u, v] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ] as const) {
      point
        .copy(center)
        .addScaledVector(across, (u - 0.5) * 2 * half)
        .addScaledVector(along, (v - 0.5) * 2 * half)
      const facing = point.clone().normalize()
      toCrown(point)
      position.push(point.x, point.y, point.z)
      normal.push(facing.x, facing.y, facing.z)
      uv.push(u, v)
      part.push(LEAVES)
    }
    index.push(first, first + 1, first + 2, first, first + 2, first + 3)
  }

  const crown = new THREE.BufferGeometry()
  crown.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  crown.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3))
  crown.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  crown.setAttribute('part', new THREE.Float32BufferAttribute(part, 1))
  crown.setIndex(index)

  const sides = coreDetail > 0 ? 7 : 4
  const trunk = new THREE.CylinderGeometry(0.036, 0.062, 0.6, sides, 1, true)
  trunk.rotateX(Math.PI / 2)
  trunk.translate(0, 0, 0.3)
  const trunkUv = trunk.getAttribute('uv')
  for (let i = 0; i < trunkUv.count; i++) trunkUv.setXY(i, 0.5, 0.5)
  trunk.setAttribute(
    'part',
    new THREE.Float32BufferAttribute(new Float32Array(trunkUv.count).fill(TRUNK), 1),
  )

  const tree = mergeGeometries([trunk, crown])
  tree.userData.solidIndices = trunk.getIndex()!.count + solidCount
  crown.dispose()
  trunk.dispose()
  tree.scale(TREE_MODEL_RADIUS, TREE_MODEL_RADIUS, TREE_MODEL_HEIGHT)
  return tree
}

/** A cluster of overlapping leaves: brightness in the colour channels, outline in alpha. */
export function createLeafTexture(): THREE.Texture {
  const size = 256
  const values = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) values.set([80, 80, 80, 0], i * 4)
  const random = createRandom(7)
  const leaves = 1500
  for (let leaf = 0; leaf < leaves; leaf++) {
    // Sparser towards the edge, so that the outline breaks up into single leaves
    const reach = 0.46 * size * random() ** 0.62
    const turn = random() * Math.PI * 2
    const cx = size / 2 + reach * Math.cos(turn)
    const cy = size / 2 + reach * Math.sin(turn)
    const angle = turn + (random() - 0.5) * 2
    const long = 4 + random() * 5
    const wide = long * 0.45
    // Later leaves lie on top and catch more light
    const shade = 30 + (leaf / leaves) * 95 + random() * 110
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    for (let dy = -Math.ceil(long); dy <= long; dy++) {
      for (let dx = -Math.ceil(long); dx <= long; dx++) {
        const u = (dx * cos + dy * sin) / long
        const v = (dy * cos - dx * sin) / wide
        if (u * u + v * v > 1) continue
        const x = Math.floor(cx + dx)
        const y = Math.floor(cy + dy)
        if (x < 0 || y < 0 || x >= size || y >= size) continue
        const value = Math.min(255, shade * (v < 0 ? 1 : 0.84))
        values.set([value, value, value, 255], (y * size + x) * 4)
      }
    }
  }
  const texture = new THREE.DataTexture(values, size, size, THREE.RGBAFormat)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.generateMipmaps = true
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}
