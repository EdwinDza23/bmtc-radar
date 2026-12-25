import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import * as THREE from 'three'
import { poseCameraFromViewProjection } from '../../src/core/ride3d-utils.ts'
import { extractFestiveBuildings } from '../../src/features/christmas/index.ts'
import { buildCityBlock, pickWallStyle } from '../../src/features/city/city-blocks3d.ts'
import { decodeCityTile } from '../../src/features/city/city-tiles.ts'

import { encodeTile } from './city-tile-fixture.ts'

/** Counter-clockwise from above; y grows southwards in a tile. */
const square = (x: number, y: number, size: number): [number, number][] => [
  [x, y + size],
  [x + size, y + size],
  [x + size, y],
  [x, y],
]

describe('metro city tiles', () => {
  it('rejects a cut-off or unknown file instead of drawing nonsense', () => {
    const buffer = encodeTile([{ ring: square(100, 100, 400), height: 9 }])
    assert.equal(decodeCityTile(buffer).heights[0], 18)
    assert.throws(() => decodeCityTile(buffer.slice(0, -1)))
    assert.throws(() => decodeCityTile(new ArrayBuffer(4)))
    const otherVersion = buffer.slice(0)
    new DataView(otherVersion).setUint32(0, 3, true)
    assert.throws(() => decodeCityTile(otherVersion))
  })

  it('puts every building and tree into exactly one block', () => {
    const tile = decodeCityTile(
      encodeTile(
        [
          { ring: square(1000, 1000, 400), height: 9 },
          { ring: square(9000, 1000, 400), height: 12 },
          { ring: square(1000, 9000, 400), height: 6 },
        ],
        [
          [500, 500, 8],
          [12000, 12000, 10],
        ],
      ),
    )
    const blocks = [0, 1, 2, 3].map((quarter) => buildCityBlock(tile, quarter, 0.036))
    assert.deepEqual(
      blocks.map((b) => (b.walls ? extractFestiveBuildings(b.walls).length : 0)),
      [1, 1, 1, 0],
    )
    assert.deepEqual(
      blocks.map((b) => b.trees.length / 4),
      [1, 0, 0, 1],
    )
    // Placed from the block's own north-west corner, with north up
    assert.ok(Math.abs(blocks[3]!.trees[0]! - (12000 - 8192) * 0.036) < 1e-3)
    assert.ok(Math.abs(blocks[3]!.trees[1]! + (12000 - 8192) * 0.036) < 1e-3)
  })

  it('faces walls outwards and roofs upwards at the measured height', () => {
    const tile = decodeCityTile(encodeTile([{ ring: square(1000, 1000, 400), height: 9 }]))
    const { walls, roofs } = buildCityBlock(tile, 0, 0.036)
    const [building] = extractFestiveBuildings(walls!)
    assert.equal(building!.walls.length, 4)
    const centerX = 1200 * 0.036
    const centerY = -1200 * 0.036
    for (const wall of building!.walls) {
      const outX = (wall.ax + wall.bx) / 2 - centerX
      const outY = (wall.ay + wall.by) / 2 - centerY
      assert.ok(outX * wall.nx + outY * wall.ny > 0)
      assert.equal(wall.baseZ, 0)
      assert.ok(wall.topZ >= 9 && wall.topZ < 10.5)
    }
    const position = roofs!.getAttribute('position')
    const corner = [0, 1, 2].map((i) =>
      new THREE.Vector3().fromBufferAttribute(position, roofs!.getIndex()!.getX(i)),
    )
    const up = corner[1]!.sub(corner[0]!).cross(corner[2]!.sub(corner[0]!))
    assert.ok(up.z > 0)
    assert.ok(position.getZ(0) >= 9 && position.getZ(0) < 9.2)
  })

  it('keeps wall styles plausible for what a building is', () => {
    assert.equal(pickWallStyle(3, 2000, 9, 0.5), 'shed')
    assert.equal(pickWallStyle(1, 1200, 60, 0.9), 'apartments')
    assert.equal(pickWallStyle(2, 1500, 60, 0.9), 'glass')
    assert.equal(pickWallStyle(0, 90, 7, 0.5), 'house')
  })

  it('covers every station of the open lines', () => {
    const read = (path: string) => JSON.parse(readFileSync(resolve('public/data', path), 'utf8'))
    const tiles = new Set<string>(read('city/index.json').tiles)
    const network = read('metro/network.json') as {
      stations: { id: string; name: string; lat: number; lon: number }[]
      lines: { directions: { stationIds: string[] }[] }[]
    }
    const open = new Set(network.lines.flatMap((l) => l.directions.flatMap((d) => d.stationIds)))
    for (const { id, name, lat, lon } of network.stations) {
      if (!open.has(id)) continue
      const x = Math.floor(((lon + 180) / 360) * 65536)
      const y = Math.floor(
        ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 65536,
      )
      assert.ok(tiles.has(`${x}-${y}`), name)
      const file = readFileSync(resolve('public/data/city', `${x}-${y}.bin`))
      const tile = decodeCityTile(
        file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer,
      )
      assert.ok(tile.heights.length > 0, name)
    }
  })
})

describe('ride camera pose', () => {
  it('recovers the eye and keeps the combined matrix unchanged', () => {
    const source = new THREE.PerspectiveCamera(50, 1.6, 0.5, 4000)
    source.up.set(0, 0, 1)
    source.position.set(-60, 25, 48)
    source.lookAt(0, 0, 12)
    source.updateMatrixWorld()
    // MapLibre may shift the centre of projection
    const shift = new THREE.Matrix4().makeTranslation(0.2, -0.1, 0)
    const combined = shift.multiply(source.projectionMatrix).multiply(source.matrixWorldInverse)

    const camera = new THREE.Camera()
    poseCameraFromViewProjection(camera, combined)
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld)
    assert.ok(eye.distanceTo(source.position) < 1e-3)
    const forward = new THREE.Vector3(0, 0, -1).transformDirection(camera.matrixWorld)
    assert.ok(forward.distanceTo(source.getWorldDirection(new THREE.Vector3())) < 1e-4)
    const product = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse)
    product.elements.forEach((value, i) => {
      assert.ok(Math.abs(value - combined.elements[i]!) < 1e-3, `element ${i}`)
    })
  })
})
