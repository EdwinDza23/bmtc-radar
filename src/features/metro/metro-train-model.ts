import * as THREE from 'three'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import { METRO_LINE_PROFILES, type MetroTrainVariant } from './metro-line-profiles.ts'

export type Vec3 = [number, number, number]

export type MetroMaterialSlot =
  | 'body'
  | 'roof'
  | 'metal'
  | 'dark'
  | 'stripe'
  | 'glass'
  | 'headlight'
  | 'taillight'
  | 'destLed'
  | 'collector'

const SLOT_ORDER: readonly MetroMaterialSlot[] = [
  'body',
  'roof',
  'metal',
  'dark',
  'stripe',
  'glass',
  'headlight',
  'taillight',
  'destLed',
  'collector',
]

const SLOT_INDEX = new Map<MetroMaterialSlot, number>(SLOT_ORDER.map((s, i) => [s, i]))

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / len, v[1] / len, v[2] / len]
}

/**
 * Procedural Solid-style geometry builder (adapted from TrainRadar's Solid)
 * that emits indexed triangle groups per material slot with outward normals,
 * subtle crevice vertex shading, and UV coordinates for LED signage.
 */
class MetroSolid {
  private positions: number[] = []
  private normals: number[] = []
  private colors: number[] = []
  private uvs: number[] = []
  private slotIndices: number[][] = SLOT_ORDER.map(() => [])

  face(
    slot: MetroMaterialSlot,
    a: Vec3,
    b: Vec3,
    c: Vec3,
    d?: Vec3,
    shade = 1,
    uvQuad?: [Vec2, Vec2, Vec2, Vec2],
  ) {
    const slotIdx = SLOT_INDEX.get(slot) ?? 0
    const indices = this.slotIndices[slotIdx]!
    const base = this.positions.length / 3
    const n = normalize(cross(sub(b, a), sub(c, a)))
    const uv0 = uvQuad?.[0] ?? [0, 0]
    const uv1 = uvQuad?.[1] ?? [1, 0]
    const uv2 = uvQuad?.[2] ?? [1, 1]
    const uv3 = uvQuad?.[3] ?? [0, 1]

    this.positions.push(...a, ...b, ...c)
    this.normals.push(...n, ...n, ...n)
    this.colors.push(shade, shade, shade, shade, shade, shade, shade, shade, shade)
    this.uvs.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1])
    indices.push(base, base + 1, base + 2)

    if (d) {
      this.positions.push(...d)
      this.normals.push(...n)
      this.colors.push(shade, shade, shade)
      this.uvs.push(uv3[0], uv3[1])
      indices.push(base, base + 2, base + 3)
    }
  }

  strip(a: Vec3[], b: Vec3[], slot: MetroMaterialSlot, shade = 1) {
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length
      const s = shade * (0.9 + 0.1 * Math.cos((i / a.length) * Math.PI * 2))
      this.face(slot, a[i]!, b[i]!, b[j]!, a[j]!, s)
    }
  }

  box(
    slot: MetroMaterialSlot,
    x: number,
    y: number,
    z: number,
    w: number,
    l: number,
    h: number,
    shade = 1,
  ) {
    const a = x - w * 0.5
    const b = x + w * 0.5
    const f = y + l * 0.5
    const r = y - l * 0.5
    const u = z + h * 0.5
    const d = z - h * 0.5

    const p: Vec3 = [a, r, u]
    const q: Vec3 = [b, r, u]
    const s: Vec3 = [b, f, u]
    const t: Vec3 = [a, f, u]
    const p2: Vec3 = [a, r, d]
    const q2: Vec3 = [b, r, d]
    const s2: Vec3 = [b, f, d]
    const t2: Vec3 = [a, f, d]

    this.face(slot, p, q, s, t, shade)
    this.face(slot, p, p2, q2, q, shade * 0.94)
    this.face(slot, s, s2, t2, t, shade * 0.98)
    this.face(slot, q, q2, s2, s, shade * 0.96)
    this.face(slot, t, t2, p2, p, shade * 0.96)
    this.face(slot, p2, t2, s2, q2, shade * 0.78)
  }

  beam(slot: MetroMaterialSlot, a: Vec3, b: Vec3, w: number, h = w, shade = 1) {
    const dir = normalize(sub(b, a))
    const upRef: Vec3 = Math.abs(dir[2]) > 0.98 ? [0, 1, 0] : [0, 0, 1]
    const side = normalize(cross(dir, upRef))
    const top = cross(side, dir)
    const hw = w * 0.5
    const hh = h * 0.5
    const ring = (p: Vec3): Vec3[] => [
      [p[0] + side[0] * hw + top[0] * hh, p[1] + side[1] * hw + top[1] * hh, p[2] + side[2] * hw + top[2] * hh],
      [p[0] - side[0] * hw + top[0] * hh, p[1] - side[1] * hw + top[1] * hh, p[2] - side[2] * hw + top[2] * hh],
      [p[0] - side[0] * hw - top[0] * hh, p[1] - side[1] * hw - top[1] * hh, p[2] - side[2] * hw - top[2] * hh],
      [p[0] + side[0] * hw - top[0] * hh, p[1] + side[1] * hw - top[1] * hh, p[2] + side[2] * hw - top[2] * hh],
    ]
    this.strip(ring(a), ring(b), slot, shade)
  }

  column(
    slot: MetroMaterialSlot,
    x: number,
    y: number,
    z: number,
    r: number,
    h: number,
    end = r,
    sides = 10,
    shade = 1,
  ) {
    const ring = (radius: number, level: number): Vec3[] =>
      Array.from({ length: sides }, (_, i): Vec3 => [
        x + radius * Math.cos((i * Math.PI * 2) / sides),
        y + radius * Math.sin((i * Math.PI * 2) / sides),
        level,
      ])
    const baseRing = ring(r, z)
    const capRing = ring(end, z + h)
    this.strip(baseRing, capRing, slot, shade)
    for (let i = 1; i < capRing.length - 1; i++) {
      this.face(slot, capRing[0]!, capRing[i]!, capRing[i + 1]!, undefined, shade)
    }
  }

  buildGeometry(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry()
    const mergedIndices: number[] = []
    for (let slotIdx = 0; slotIdx < this.slotIndices.length; slotIdx++) {
      const list = this.slotIndices[slotIdx]!
      if (list.length === 0) continue
      const start = mergedIndices.length
      for (let i = 0; i < list.length; i++) mergedIndices.push(list[i]!)
      geometry.addGroup(start, list.length, slotIdx)
    }
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3))
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2))
    geometry.setIndex(mergedIndices)
    geometry.computeBoundingSphere()
    return geometry
  }
}

type Vec2 = [number, number]

/** Car body for a 20.8 m pitch; y runs along the car, forward positive. */
const CAR_HALF_BODY = 10.05
const GANGWAY_Y = 10.25
const CAB_BULKHEAD_Y = 8.9
const CAB_LAMP_Y = 10.54

/** Cars built per train; a line with fewer would need its spare cars hidden. */
const CONSIST_CARS = Math.max(
  ...Object.values(METRO_LINE_PROFILES).map((profile) => profile.consist.cars),
)

function buildShell(
  s: MetroSolid,
  sections: [y: number, halfW: number, topZ: number, baseZ: number][],
  capStart: boolean,
  capEnd: boolean,
  surround?: MetroMaterialSlot,
) {
  const rings = sections.map(([y, w, top, base]): Vec3[] => [
    [-w * 0.82, y, base], // 0: bottom-left bevel
    [w * 0.82, y, base], // 1: bottom-right bevel
    [w, y, base + 0.28], // 2: lower right skirt
    [w, y, top - 0.58], // 3: upper right cantrail
    [w * 0.92, y, top - 0.26], // 4: right roof curve
    [w * 0.66, y, top - 0.08], // 5: right roof crown
    [0, y, top], // 6: roof apex
    [-w * 0.66, y, top - 0.08], // 7: left roof crown
    [-w * 0.92, y, top - 0.26], // 8: left roof curve
    [-w, y, top - 0.58], // 9: upper left cantrail
    [-w, y, base + 0.28], // 10: lower left skirt
  ])

  for (let k = 1; k < rings.length; k++) {
    const a = rings[k - 1]!
    const b = rings[k]!
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length
      const slot: MetroMaterialSlot =
        i === 0
          ? 'dark'
          : i === 1 || i === 10
            ? 'dark'
            : (surround ?? (i >= 3 && i <= 8 ? 'roof' : 'body'))
      const shade = i === 0 ? 0.72 : i === 1 || i === 10 ? 0.84 : 1
      s.face(slot, a[i]!, b[i]!, b[j]!, a[j]!, shade)
    }
  }

  if (capStart) {
    const r0 = rings[0]!
    for (let i = 1; i < r0.length - 1; i++) {
      s.face('dark', r0[0]!, r0[i + 1]!, r0[i]!, undefined, 0.84)
    }
  }
  if (capEnd) {
    const rEnd = rings[rings.length - 1]!
    for (let i = 1; i < rEnd.length - 1; i++) {
      s.face('body', rEnd[0]!, rEnd[i]!, rEnd[i + 1]!, undefined, 0.95)
    }
  }
}

function addBogiesAndUnderframe(s: MetroSolid) {
  // Continuous structural underframe sill
  s.box('dark', 0, 0, 0.66, 2.38, 19.5, 0.22, 0.84)

  // Underfloor traction inverter, compressor & battery modules between bogies
  for (let i = -1; i <= 1; i++) {
    const y = i * 2.6
    s.box('dark', 0, y, 0.48, 2.22, 1.48, 0.38, 0.85)
    for (const side of [-1, 1]) {
      s.box('metal', side * 1.12, y, 0.48, 0.04, 1.32, 0.24, 0.94)
    }
  }

    // Twin Metro bogies with visible steel wheels, axles, primary suspension & 3rd-rail collector shoes
  for (const bogieY of [-7.1, 7.1]) {
    s.box('dark', 0, bogieY, 0.5, 2.08, 3.3, 0.28, 0.9)
    for (const side of [-1, 1]) {
      // Sideframe & primary suspension dampers outside 1.44m wheelset
      s.box('dark', side * 0.98, bogieY, 0.52, 0.2, 3.05, 0.28, 0.92)
      s.box('metal', side * 1.09, bogieY, 0.6, 0.07, 2.55, 0.09, 1.0)
      for (const n of [-1, 1]) {
        s.column('metal', side * 1.02, bogieY + 0.56 * n, 0.36, 0.13, 0.36, 0.13, 8, 0.92)
      }
      // 750V DC third-rail collector shoe assembly aligned with third rail (±1.16m)
      s.box('collector', side * 1.15, bogieY, 0.34, 0.12, 0.82, 0.12, 1.0)
      s.box('metal', side * 1.18, bogieY, 0.25, 0.09, 0.56, 0.06, 0.98)
    }

    for (const axleOffset of [-1.08, 1.08]) {
      const y = bogieY + axleOffset
      // Steel axle connecting left & right wheelsets
      s.box('metal', 0, y, 0.43, 1.56, 0.14, 0.14, 0.94)
      for (const side of [-1, 1]) {
        // Wheel tread centered on standard-gauge rail (±0.72m)
        const wheelX = side * 0.72
        const circle = (xPos: number, r: number): Vec3[] =>
          Array.from({ length: 14 }, (_, i): Vec3 => [
            xPos,
            y + r * Math.cos((i * Math.PI) / 7),
            0.43 + r * Math.sin((i * Math.PI) / 7),
          ])
        const outerFace = circle(wheelX + 0.085 * side, 0.43)
        const innerFace = circle(wheelX - 0.085 * side, 0.43)
        const hub = circle(wheelX + 0.1 * side, 0.25)
        if (side > 0) {
          s.strip(innerFace, outerFace, 'metal', 1.0)
          s.strip(outerFace, hub, 'dark', 0.88)
          for (let i = 1; i < hub.length - 1; i++) {
            s.face('metal', hub[0]!, hub[i + 1]!, hub[i]!, undefined, 0.98)
          }
        } else {
          s.strip(outerFace, innerFace, 'metal', 1.0)
          s.strip(hub, outerFace, 'dark', 0.88)
          for (let i = 1; i < hub.length - 1; i++) {
            s.face('metal', hub[0]!, hub[i]!, hub[i + 1]!, undefined, 0.98)
          }
        }
        // Axlebox bearing housing
        s.box('metal', side * 1.0, y, 0.43, 0.2, 0.36, 0.3, 0.96)
      }
    }
  }
}

function addRoofHvacAndEquipment(s: MetroSolid, hvacYPositions: [number, number]) {
  for (const y of hvacYPositions) {
    s.box('dark', 0, y, 3.86, 1.98, 3.05, 0.1, 0.88)
    s.box('roof', 0, y, 3.98, 1.86, 2.92, 0.2, 1.0)
    // Twin condenser fan rings & louvers
    for (const fy of [y - 0.72, y + 0.72]) {
      s.column('dark', 0, fy, 4.07, 0.44, 0.04, 0.44, 12, 0.88)
      s.column('metal', 0, fy, 4.105, 0.14, 0.025, 0.14, 8, 0.96)
    }
    for (let i = -2; i <= 2; i++) {
      s.box('metal', 0, y + i * 0.16, 4.09, 1.4, 0.05, 0.02, 0.94)
    }
  }
  // Central brake resistor & CBTC antenna pod
  s.box('dark', 0, -0.35, 3.91, 1.32, 1.5, 0.12, 0.9)
  s.box('metal', 0, -0.35, 3.98, 1.18, 1.36, 0.06, 0.95)
  s.column('dark', -0.45, -0.35, 4.0, 0.04, 0.24, 0.02, 6, 0.9)
  s.column('dark', 0.45, -0.35, 4.0, 0.04, 0.24, 0.02, 6, 0.9)
}

function addSideBodyDetails(
  s: MetroSolid,
  yStart: number,
  yEnd: number,
  doorCenters: readonly number[],
  hasCabSideDoorAt?: number,
) {
  const len = yEnd - yStart
  const centerY = (yStart + yEnd) * 0.5
  const wallX = 1.456

  for (const side of [-1, 1]) {
    const wall = (
      slot: MetroMaterialSlot,
      y: number,
      z: number,
      l: number,
      h: number,
      depth = 0.022,
      shade = 1,
    ) => s.box(slot, side * (wallX + depth * 0.5 - 0.008), y, z, depth, l, h, shade)

    // Bold BMRCL line-colored waist livery stripe & cantrail pinstripe
    wall('stripe', centerY, 1.44, len, 0.36, 0.022, 1.0)
    wall('stripe', centerY, 3.22, len, 0.075, 0.02, 1.0)

    // Stainless steel lower skirt trim
    wall('metal', centerY, 0.94, len, 0.08, 0.024, 0.96)

    // Continuous dark passenger window band across the car length
    wall('dark', centerY, 2.48, len - 0.28, 0.96, 0.026, 0.9)

    // Vertical body panel separation seams
    for (const seamY of [-5, 0, 5]) {
      if (seamY > yStart + 0.15 && seamY < yEnd - 0.15) {
        wall('dark', seamY, 2.08, 0.025, 2.26, 0.018, 0.85)
      }
    }

    // Window bays in intervals between doors
    const bayEdges: [number, number][] = []
    const sortedDoors = [...doorCenters].sort((a, b) => a - b)
    let cursor = yStart + 0.28
    for (const dc of [...sortedDoors, ...(hasCabSideDoorAt ? [hasCabSideDoorAt] : [])].sort(
      (a, b) => a - b,
    )) {
      const doorLeft = dc - 0.72
      if (doorLeft - cursor > 0.35) bayEdges.push([cursor, doorLeft])
      cursor = dc + 0.72
    }
    if (yEnd - 0.28 - cursor > 0.35) bayEdges.push([cursor, yEnd - 0.28])

    for (const [b0, b1] of bayEdges) {
      const bayLen = b1 - b0
      const panes = Math.max(1, Math.round(bayLen / 1.15))
      const panePitch = bayLen / panes
      for (let p = 0; p < panes; p++) {
        const py = b0 + (p + 0.5) * panePitch
        const pw = panePitch - 0.12
        wall('glass', py, 2.48, pw, 0.8, 0.036, 1.0)
        // Subtle upper transom tint band
        wall('dark', py, 2.82, pw, 0.06, 0.04, 0.92)
      }
    }

    // Double sliding passenger doors
    for (const dc of sortedDoors) {
      wall('dark', dc, 1.96, 1.38, 2.16, 0.028, 0.9)
      for (const leaf of [-1, 1]) {
        const ly = dc + leaf * 0.33
        wall('body', ly, 1.96, 0.62, 2.08, 0.034, 1.0)
        wall('stripe', ly, 1.44, 0.62, 0.36, 0.038, 1.0)
        wall('glass', ly, 2.48, 0.42, 0.82, 0.044, 1.0)
      }
      // Door header & metallic threshold sill
      wall('stripe', dc, 3.04, 1.38, 0.08, 0.036, 1.0)
      wall('metal', dc, 0.88, 1.42, 0.08, 0.045, 0.96)
    }

    // Cab crew access door & driver side window
    if (hasCabSideDoorAt !== undefined) {
      wall('dark', hasCabSideDoorAt, 2.02, 0.72, 2.02, 0.032, 0.9)
      wall('body', hasCabSideDoorAt, 2.02, 0.64, 1.94, 0.038, 0.98)
      wall('stripe', hasCabSideDoorAt, 1.44, 0.64, 0.36, 0.042, 1.0)
      wall('glass', hasCabSideDoorAt, 2.52, 0.46, 0.74, 0.046, 1.0)
    }
  }
}

/** Cab front from the bulkhead to the nose tip: [y, half width, top, base]. */
const CAB_FRONT: [number, number, number, number][] = [
  [CAB_BULKHEAD_Y, 1.45, 3.88, 0.64],
  [9.55, 1.43, 3.78, 0.64],
  [9.95, 1.39, 3.42, 0.64],
  [10.25, 1.33, 2.6, 0.64],
  [10.44, 1.26, 1.78, 0.68],
  [10.5, 1.22, 1.62, 0.72],
]

/**
 * Illustrative cab front, drawn from service photos rather than drawings. Every family has a black
 * windscreen mask; what differs is the surround: line-coloured on the Phase 1 trains, black on
 * the Yellow Line trains, bare steel with a sweeping stripe on the Pink Line trains.
 */
function addCabFront(s: MetroSolid, dir: 1 | -1, isLead: boolean, variant: MetroTrainVariant) {
  const surround = variant === 'rotem' ? 'stripe' : variant === 'crrc' ? 'dark' : 'body'
  const mirror = (rows: typeof CAB_FRONT): typeof CAB_FRONT =>
    dir === 1 ? rows : [...rows].reverse().map(([y, w, t, b]) => [-y, w, t, b])
  buildShell(s, mirror(CAB_FRONT.slice(0, 2)), false, false)
  buildShell(s, mirror(CAB_FRONT.slice(1)), dir === -1, dir === 1, surround)

  const pt = (x: number, y: number, z: number): Vec3 => [x, y * dir, z]
  const quad = (slot: MetroMaterialSlot, a: Vec3, b: Vec3, c: Vec3, d: Vec3, uv?: [Vec2, Vec2, Vec2, Vec2]) => {
    if (dir === 1) s.face(slot, a, b, c, d, 1, uv)
    else s.face(slot, a, d, c, b, 1, uv)
  }

  /** Point on the sloping front, `at` rows down from the bulkhead and `lift` metres off the shell. */
  const front = (at: number, lift: number): [number, number] => {
    const i = Math.min(CAB_FRONT.length - 2, Math.floor(at))
    const [y0, , z0] = CAB_FRONT[i]!
    const [y1, , z1] = CAB_FRONT[i + 1]!
    const len = Math.hypot(y1 - y0, z1 - z0)
    const u = at - i
    return [y0 + (y1 - y0) * u + ((z0 - z1) / len) * lift, z0 + (z1 - z0) * u + ((y1 - y0) / len) * lift]
  }
  const panel = (slot: MetroMaterialSlot, stops: [at: number, halfW: number][], lift: number) => {
    for (let i = 1; i < stops.length; i++) {
      const [t0, w0] = stops[i - 1]!
      const [t1, w1] = stops[i]!
      const [y0, z0] = front(t0, lift)
      const [y1, z1] = front(t1, lift)
      quad(slot, pt(-w0, y0, z0), pt(w0, y0, z0), pt(w1, y1, z1), pt(-w1, y1, z1))
    }
  }
  panel('dark', [[1.05, 0.98], [2, 1.14], [3, 1.16], [3.9, 0.96]], 0.07)
  panel('glass', [[1.75, 0.96], [2, 1.02], [3, 1.04], [3.35, 0.98]], 0.09)

  // Destination sign above the windscreen
  const [signTopY, signTopZ] = front(1.2, 0.1)
  const [signLowY, signLowZ] = front(1.65, 0.1)
  quad(
    isLead ? 'destLed' : 'dark',
    pt(-0.68, signTopY, signTopZ),
    pt(0.68, signTopY, signTopZ),
    pt(0.68, signLowY, signLowZ),
    pt(-0.68, signLowY, signLowZ),
    // Someone facing the train has +x on their left
    [
      [1, 1],
      [0, 1],
      [0, 0],
      [1, 0],
    ],
  )
  const [wiperLowY, wiperLowZ] = front(3.3, 0.11)
  const [wiperTopY, wiperTopZ] = front(2.7, 0.11)
  for (const side of [-1, 1]) {
    s.beam('dark', pt(side * 0.5, wiperLowY, wiperLowZ), pt(side * 0.14, wiperTopY, wiperTopZ), 0.036)
  }

  for (const side of [-1, 1]) {
    const flank = (slot: MetroMaterialSlot, i: number, low: [number, number], high: [number, number]) => {
      const [y0, w0] = CAB_FRONT[i]!
      const [y1, w1] = CAB_FRONT[i + 1]!
      const near = [pt(side * (w0 + 0.02), y0, low[0]), pt(side * (w0 + 0.02), y0, high[0])] as const
      const far = [pt(side * (w1 + 0.02), y1, low[1]), pt(side * (w1 + 0.02), y1, high[1])] as const
      if (side * dir > 0) s.face(slot, near[0], far[0], far[1], near[1])
      else s.face(slot, near[0], near[1], far[1], far[0])
    }
    flank('glass', 0, [2.05, 2.05], [2.9, 2.84])
    if (variant !== 'rotem') {
      // Stripe sweeping from the roof line down to the chin
      const sweep = [3.12, 2.92, 2.5, 1.7, 1.06]
      for (let i = 0; i < sweep.length - 1; i++) {
        const [z0, z1] = [sweep[i]!, sweep[i + 1]!]
        flank('stripe', i, [z0 - 0.16, z1 - 0.2], [z0 + 0.1, z1 + 0.04])
      }
    }
    s.box('dark', side * 0.92, dir * 10.49, 1.36, 0.46, 0.08, 0.28, 0.88)
    s.box(isLead ? 'headlight' : 'taillight', side * 0.92, dir * CAB_LAMP_Y, 1.36, 0.34, 0.08, 0.15)
  }
  s.box(isLead ? 'headlight' : 'taillight', 0, dir * 9.5, 3.84, 0.34, 0.16, 0.08)
  // Anti-climber and coupler
  s.box('dark', 0, dir * 10.5, 0.84, 1.72, 0.16, 0.22, 0.84)
  s.box('metal', 0, dir * 10.58, 0.72, 0.46, 0.22, 0.14, 0.9)
}

function addGangwayBellows(s: MetroSolid, yCenter: number) {
  for (let i = -1; i <= 1; i++) {
    s.box('dark', 0, yCenter + i * 0.14, 2.02, 2.16, 0.12, 2.46, i === 0 ? 0.82 : 0.9)
  }
  s.box('metal', 0, yCenter, 3.28, 2.06, 0.42, 0.06, 0.92)
}

function createFallbackTexture(rgba: [number, number, number, number]): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array(rgba), 1, 1, THREE.RGBAFormat)
  tex.needsUpdate = true
  return tex
}

export function createHeadlightHaloTexture(): THREE.Texture {
  if (typeof document === 'undefined') return createFallbackTexture([255, 240, 190, 255])
  const canvas = document.createElement('canvas')
  canvas.width = 96
  canvas.height = 96
  const ctx = canvas.getContext('2d')
  if (ctx) {
    const glow = ctx.createRadialGradient(48, 48, 0, 48, 48, 48)
    glow.addColorStop(0, '#fffcec')
    glow.addColorStop(0.14, '#fff4c4eb')
    glow.addColorStop(0.32, '#ffc97866')
    glow.addColorStop(0.66, '#ffb0351e')
    glow.addColorStop(1, '#ff992000')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, 96, 96)
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export function createContactShadowTexture(): THREE.Texture {
  if (typeof document === 'undefined') return createFallbackTexture([6, 13, 20, 200])
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (ctx) {
    const grad = ctx.createRadialGradient(32, 128, 10, 32, 128, 126)
    grad.addColorStop(0, 'rgba(6, 13, 20, 0.95)')
    grad.addColorStop(0.55, 'rgba(6, 13, 20, 0.62)')
    grad.addColorStop(0.85, 'rgba(6, 13, 20, 0.18)')
    grad.addColorStop(1, 'rgba(6, 13, 20, 0)')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, 64, 256)
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export function createGroundBeamTexture(): THREE.Texture {
  if (typeof document === 'undefined') return createFallbackTexture([255, 224, 150, 128])
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (ctx) {
    // Draw a soft elongated elliptical light cone that reaches zero alpha cleanly before any canvas edge.
    ctx.save()
    ctx.translate(64, 246)
    ctx.scale(0.54, 1.92)
    const grad = ctx.createRadialGradient(0, -56, 4, 0, -64, 112)
    grad.addColorStop(0, 'rgba(255, 244, 200, 0.95)')
    grad.addColorStop(0.28, 'rgba(255, 226, 152, 0.56)')
    grad.addColorStop(0.65, 'rgba(255, 208, 120, 0.16)')
    grad.addColorStop(1, 'rgba(255, 195, 100, 0)')
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(0, -64, 112, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export function createDestinationLedTexture(text = 'NAMMA METRO'): THREE.Texture {
  if (typeof document === 'undefined') return createFallbackTexture([255, 180, 58, 255])
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 48
  const ctx = canvas.getContext('2d')
  if (ctx) {
    paintDestinationLedCanvas(ctx, text)
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

export function paintDestinationLedCanvas(ctx: CanvasRenderingContext2D, text: string) {
  ctx.fillStyle = '#120d06'
  ctx.fillRect(0, 0, 256, 48)
  ctx.font = 'bold 26px "Arial", sans-serif'
  ctx.fillStyle = '#ffb43a'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text.toUpperCase(), 128, 25, 240)
}

export type MetroTrainMaterials = {
  body: THREE.MeshStandardMaterial
  roof: THREE.MeshStandardMaterial
  metal: THREE.MeshStandardMaterial
  dark: THREE.MeshStandardMaterial
  stripe: THREE.MeshStandardMaterial
  glass: THREE.MeshStandardMaterial
  headlight: THREE.MeshStandardMaterial
  taillight: THREE.MeshStandardMaterial
  destLed: THREE.MeshStandardMaterial
  collector: THREE.MeshStandardMaterial
  shadow: THREE.MeshBasicMaterial
  beamCone: THREE.MeshBasicMaterial
  groundBeam: THREE.MeshBasicMaterial
  halo: THREE.MeshBasicMaterial
}

export type BuiltMetroConsist = {
  carGroups: THREE.Group[]
  headlightBeam: THREE.Mesh
  groundBeam: THREE.Mesh
  haloPlanes: THREE.Mesh[]
  selectionRing: THREE.Mesh
  updateDestinationText: (label: string) => void
  setStripeMaterial: (stripeMat: THREE.MeshStandardMaterial) => void
  setSelected: (selected: boolean) => void
  setHeadlightsVisible: (beamVisible: boolean, groundVisible: boolean, haloVisible: boolean) => void
  setLod: (level: 0 | 1) => void
  setVariant: (variant: MetroTrainVariant) => void
  setVisible: (visible: boolean) => void
}

function buildCabCarGeometry(isLead: boolean, variant: MetroTrainVariant): THREE.BufferGeometry {
  const dir = isLead ? 1 : -1
  const [yStart, yEnd] = isLead ? [-CAR_HALF_BODY, CAB_BULKHEAD_Y] : [-CAB_BULKHEAD_Y, CAR_HALF_BODY]
  const s = new MetroSolid()
  addBogiesAndUnderframe(s)
  buildShell(
    s,
    [
      [yStart, 1.45, 3.88, 0.72],
      [yEnd, 1.45, 3.88, 0.72],
    ],
    isLead,
    !isLead,
  )
  addSideBodyDetails(
    s,
    yStart,
    yEnd,
    [-7.5, -3.4, 0.7, 4.8].map((y) => y * dir),
    8.1 * dir,
  )
  addCabFront(s, dir, isLead, variant)
  addRoofHvacAndEquipment(s, [-5 * dir, 3.4 * dir])
  addGangwayBellows(s, -GANGWAY_Y * dir)
  return s.buildGeometry()
}

function buildMiddleCarGeometry(): THREE.BufferGeometry {
  const s = new MetroSolid()
  addBogiesAndUnderframe(s)
  buildShell(
    s,
    [
      [-CAR_HALF_BODY, 1.45, 3.88, 0.72],
      [CAR_HALF_BODY, 1.45, 3.88, 0.72],
    ],
    true,
    true,
  )
  addSideBodyDetails(s, -CAR_HALF_BODY, CAR_HALF_BODY, [-7.5, -2.5, 2.5, 7.5])
  addRoofHvacAndEquipment(s, [-5, 5])
  addGangwayBellows(s, GANGWAY_Y)
  addGangwayBellows(s, -GANGWAY_Y)
  return s.buildGeometry()
}

export type MetroConsistFactory = {
  spawnConsist: (options?: {
    stripeMat?: THREE.MeshStandardMaterial
    destLedMat?: THREE.MeshStandardMaterial
    destTexture?: THREE.Texture
  }) => BuiltMetroConsist
}

/** Name of each car's plain box that only the shadow map sees. */
export const TRAIN_SHADOW_CASTER = 'train-shadow-caster'

/**
 * Builds shared Metro consist geometries once and spawns lightweight train instances
 * that reuse geometries and shared materials across multiple simultaneous trains.
 */
export function createMetroConsistFactory(
  tracker: ThreeResourceTracker,
  mats: MetroTrainMaterials,
  selectionMat?: THREE.MeshBasicMaterial,
): MetroConsistFactory {
  const middleGeo = tracker.trackGeo(buildMiddleCarGeometry())
  const cabGeos = new Map<
    MetroTrainVariant,
    { lead: THREE.BufferGeometry; tail: THREE.BufferGeometry }
  >()
  const cabGeosFor = (variant: MetroTrainVariant) => {
    let geos = cabGeos.get(variant)
    if (!geos) {
      geos = {
        lead: tracker.trackGeo(buildCabCarGeometry(true, variant)),
        tail: tracker.trackGeo(buildCabCarGeometry(false, variant)),
      }
      cabGeos.set(variant, geos)
    }
    return geos
  }
  const lodBodyGeo = tracker.trackGeo(new THREE.BoxGeometry(2.86, 20.1, 3.12))
  lodBodyGeo.translate(0, 0, 2.28)
  // Drawn into the shadow map only: a car's shadow is that of a box
  const casterMat = tracker.trackMat(
    new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
  )
  const lodStripeGeo = tracker.trackGeo(new THREE.BoxGeometry(2.92, 20.15, 0.42))
  lodStripeGeo.translate(0, 0, 1.46)
  const shadowGeo = tracker.trackGeo(new THREE.PlaneGeometry(4.1, 21.8))
  const beamGeo = tracker.trackGeo(new THREE.ConeGeometry(4.4, 24, 14, 1, true))
  const groundBeamGeo = tracker.trackGeo(new THREE.PlaneGeometry(11.5, 34))
  const haloGeo = tracker.trackGeo(new THREE.PlaneGeometry(1, 1))
  const selectionRingGeo = tracker.trackGeo(new THREE.RingGeometry(0.92, 1.06, 40))

  const activeSelectionMat =
    selectionMat ??
    tracker.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#7ce2bc',
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )

  const stripeSlotIndex = SLOT_INDEX.get('stripe') ?? 4

  const spawnConsist: MetroConsistFactory['spawnConsist'] = (options) => {
    const initialStripe = options?.stripeMat ?? mats.stripe
    const initialDest = options?.destLedMat ?? mats.destLed
    const materialArray: THREE.Material[] = SLOT_ORDER.map((slot) =>
      slot === 'stripe' ? initialStripe : slot === 'destLed' ? initialDest : mats[slot],
    )
    const carGroups: THREE.Group[] = []
    const bodyMeshes: THREE.Mesh[] = []
    const lodGroups: THREE.Group[] = []
    const lodStripeMeshes: THREE.Mesh[] = []
    const shadowMeshes: THREE.Mesh[] = []

    let headlightBeam!: THREE.Mesh
    let groundBeam!: THREE.Mesh
    let selectionRing!: THREE.Mesh
    const haloPlanes: THREE.Mesh[] = []

    let currentVariant: MetroTrainVariant = 'rotem'
    const initialCabs = cabGeosFor(currentVariant)
    for (let i = 0; i < CONSIST_CARS; i++) {
      const group = new THREE.Group()
      const shadow = new THREE.Mesh(shadowGeo, mats.shadow)
      shadow.position.set(0, 0, 0.03)
      shadow.renderOrder = 1
      group.add(shadow)
      shadowMeshes.push(shadow)

      const geometry =
        i === 0 ? initialCabs.lead : i === CONSIST_CARS - 1 ? initialCabs.tail : middleGeo
      const bodyMesh = new THREE.Mesh(geometry, materialArray)
      group.add(bodyMesh)
      bodyMeshes.push(bodyMesh)

      const caster = new THREE.Mesh(lodBodyGeo, casterMat)
      caster.name = TRAIN_SHADOW_CASTER
      caster.castShadow = true
      bodyMesh.add(caster)

      // Distant LOD 1 shell (2 draw calls / 24 tris per car instead of 10 groups / ~3,200 tris)
      const lodGroup = new THREE.Group()
      lodGroup.visible = false
      const lodBody = new THREE.Mesh(lodBodyGeo, mats.body)
      const lodStripe = new THREE.Mesh(lodStripeGeo, initialStripe)
      lodGroup.add(lodBody, lodStripe)
      group.add(lodGroup)
      lodGroups.push(lodGroup)
      lodStripeMeshes.push(lodStripe)

      if (i === 0) {
        groundBeam = new THREE.Mesh(groundBeamGeo, mats.groundBeam)
        groundBeam.position.set(0, 26.7, 0.06)
        groundBeam.renderOrder = 2
        groundBeam.visible = false
        group.add(groundBeam)

        headlightBeam = new THREE.Mesh(beamGeo, mats.beamCone)
        headlightBeam.rotation.z = Math.PI
        headlightBeam.scale.set(0.85, 1, 0.16)
        headlightBeam.position.set(0, 22, 0.88)
        headlightBeam.visible = false
        group.add(headlightBeam)

        const haloSpecs: [number, number, number, number][] = [
          [-0.92, CAB_LAMP_Y + 0.08, 1.36, 1.48],
          [0.92, CAB_LAMP_Y + 0.08, 1.36, 1.48],
          [0, 9.64, 3.84, 1.15],
        ]
        for (const [hx, hy, hz, size] of haloSpecs) {
          const halo = new THREE.Mesh(haloGeo, mats.halo)
          halo.position.set(hx, hy, hz)
          halo.rotation.x = -Math.PI / 2
          halo.scale.setScalar(size)
          halo.renderOrder = 3
          halo.visible = false
          group.add(halo)
          haloPlanes.push(halo)
        }
      }

      if (i === 1) {
        selectionRing = new THREE.Mesh(selectionRingGeo, activeSelectionMat)
        selectionRing.position.set(0, 0, 0.12)
        selectionRing.scale.set(2.8, 26.5, 1)
        selectionRing.renderOrder = 2
        selectionRing.visible = false
        group.add(selectionRing)
      }

      carGroups.push(group)
    }

    let lastDestLabel = ''
    let currentStripe = initialStripe
    const destTexture = options?.destTexture

    const updateDestinationText = (label: string) => {
      if (!destTexture) return
      const clean = label.trim() || 'NAMMA METRO'
      if (clean === lastDestLabel) return
      lastDestLabel = clean
      const canvas = destTexture.image as HTMLCanvasElement | undefined
      const ctx = canvas?.getContext('2d')
      if (ctx) {
        paintDestinationLedCanvas(ctx, clean)
        destTexture.needsUpdate = true
      }
    }

    const setStripeMaterial = (nextStripe: THREE.MeshStandardMaterial) => {
      if (nextStripe === currentStripe) return
      currentStripe = nextStripe
      materialArray[stripeSlotIndex] = nextStripe
      for (const sm of lodStripeMeshes) sm.material = nextStripe
    }

    const setVariant = (variant: MetroTrainVariant) => {
      if (variant === currentVariant) return
      currentVariant = variant
      const { lead, tail } = cabGeosFor(variant)
      bodyMeshes[0]!.geometry = lead
      bodyMeshes[bodyMeshes.length - 1]!.geometry = tail
    }

    let currentLod: 0 | 1 = 0
    const setLod = (level: 0 | 1) => {
      if (level === currentLod) return
      currentLod = level
      const showHigh = level === 0
      for (let i = 0; i < bodyMeshes.length; i++) {
        bodyMeshes[i]!.visible = showHigh
        shadowMeshes[i]!.visible = showHigh
        lodGroups[i]!.visible = !showHigh
      }
      if (!showHigh) {
        headlightBeam.visible = false
        groundBeam.visible = false
        for (const halo of haloPlanes) halo.visible = false
      }
    }

    const setSelected = (selected: boolean) => {
      selectionRing.visible = selected
    }

    const setHeadlightsVisible = (
      beamVisible: boolean,
      groundVisible: boolean,
      haloVisible: boolean,
    ) => {
      const high = currentLod === 0
      headlightBeam.visible = high && beamVisible
      groundBeam.visible = high && groundVisible
      for (const halo of haloPlanes) halo.visible = high && haloVisible
    }

    const setVisible = (visible: boolean) => {
      for (const group of carGroups) group.visible = visible
    }

    return {
      carGroups,
      headlightBeam,
      groundBeam,
      haloPlanes,
      selectionRing,
      updateDestinationText,
      setStripeMaterial,
      setSelected,
      setHeadlightsVisible,
      setLod,
      setVariant,
      setVisible,
    }
  }

  return { spawnConsist }
}

export function createMetroConsist(
  tracker: ThreeResourceTracker,
  mats: MetroTrainMaterials,
  destTexture: THREE.Texture,
): BuiltMetroConsist {
  return createMetroConsistFactory(tracker, mats).spawnConsist({ destTexture })
}
