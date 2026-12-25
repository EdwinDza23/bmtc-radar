export type TileBuilding = { ring: [number, number][]; height: number; kind?: number }
export type TileRoad = { line: [number, number][]; kind: number; flags?: number; width?: number }

/** A city tile in the layout written by scripts/build_city_tiles.py. */
export function encodeTile(
  buildings: TileBuilding[],
  trees: [x: number, y: number, height: number][] = [],
  roads: TileRoad[] = [],
): ArrayBuffer {
  const corners = buildings.flatMap((b) => b.ring)
  const roadPoints = roads.flatMap((r) => r.line)
  const buffer = new ArrayBuffer(
    24 +
      (corners.length + trees.length + roadPoints.length) * 4 +
      buildings.length * 3 +
      trees.length +
      roads.length * 4,
  )
  const view = new DataView(buffer)
  let at = 0
  for (const n of [
    2,
    buildings.length,
    corners.length,
    trees.length,
    roads.length,
    roadPoints.length,
  ]) {
    view.setUint32(at, n, true)
    at += 4
  }
  for (const [x, y] of [...corners, ...trees, ...roadPoints]) {
    view.setInt16(at, x, true)
    view.setInt16(at + 2, y, true)
    at += 4
  }
  const bytes = [
    ...buildings.map((b) => b.ring.length),
    ...buildings.map((b) => b.height * 2),
    ...buildings.map((b) => b.kind ?? 1),
    ...trees.map((tree) => tree[2] * 5),
    ...roads.map((r) => r.line.length),
    ...roads.map((r) => r.kind),
    ...roads.map((r) => r.flags ?? 0),
    ...roads.map((r) => (r.width ?? 0) * 4),
  ]
  for (const byte of bytes) view.setUint8(at++, byte)
  return buffer
}
