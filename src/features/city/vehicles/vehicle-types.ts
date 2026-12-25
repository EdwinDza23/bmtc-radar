import * as THREE from 'three'
import {
  buildShell,
  createPartBuilder,
  outlineTop,
  smoothOutline,
  type Outline,
  type PaintAt,
  type PartBuilder,
  type PartOptions,
  type Shell,
} from './vehicle-shell.ts'
import {
  createAtlasLayout,
  createPainter,
  FINISHES,
  paintAtlas,
  paintSwatches,
  swatch,
  viewUv,
  ATLAS_SIZE,
  type AtlasTextures,
  type Finish,
  type FinishName,
  type Painter,
  type View,
} from './vehicle-paint.ts'

export type VehicleKind =
  | 'hatchback'
  | 'sedan'
  | 'suv'
  | 'auto'
  | 'motorcycle'
  | 'scooter'
  | 'minitruck'
  | 'van'
  | 'truck'
  | 'coach'

export type VehicleSpec = {
  length: number
  width: number
  height: number
  /** Paint colours seen in the city, the common ones repeated. */
  paints: readonly number[]
}

const PRIVATE = [
  0xf1f2f0, 0xf1f2f0, 0xf1f2f0, 0xf1f2f0, 0xc3c7ca, 0xc3c7ca, 0x74797e, 0x4a4e53, 0x1c1e21,
  0x8c1d1f, 0x25406b, 0x6b4a32,
]

export const VEHICLES: Record<VehicleKind, VehicleSpec> = {
  hatchback: { length: 3.85, width: 1.7, height: 1.52, paints: [...PRIVATE, 0xa8261f, 0x2f6fa8] },
  sedan: { length: 4.4, width: 1.73, height: 1.47, paints: PRIVATE },
  suv: { length: 4.3, width: 1.79, height: 1.65, paints: [...PRIVATE, 0x3f4a3c] },
  auto: {
    length: 2.65,
    width: 1.32,
    height: 1.72,
    paints: [0x1d5a37, 0x1d5a37, 0x246844, 0x174a2e],
  },
  motorcycle: {
    length: 2.02,
    width: 0.78,
    height: 1.72,
    paints: [0x15171a, 0x15171a, 0x7d1417, 0x1e3f73, 0x4e5358],
  },
  scooter: {
    length: 1.82,
    width: 0.7,
    height: 1.7,
    paints: [0xb9bdc0, 0x3a4046, 0x7b1b20, 0x24507c, 0xdfe0dc, 0x4b6a52],
  },
  minitruck: {
    length: 3.8,
    width: 1.5,
    height: 1.86,
    paints: [0xeceeec, 0xeceeec, 0xd9cfae, 0x2e5b93],
  },
  van: { length: 5.4, width: 1.95, height: 2.45, paints: [0xf0f1ee, 0xf0f1ee, 0xc9cdce, 0xe3dfd2] },
  truck: { length: 7.4, width: 2.35, height: 3, paints: [0xc65a1c, 0xb8391f, 0x2c5e8f, 0xd1a02a] },
  coach: {
    length: 10.8,
    width: 2.5,
    height: 3.15,
    paints: [0xeef0ef, 0xeef0ef, 0xd8b12c, 0xc7cdd2],
  },
}

type Views = { side: View; front: View; rear: View; top: View }

const nextView = createAtlasLayout()
function viewsFor({ length, width, height }: VehicleSpec): Views {
  const side = nextView(-length / 2 - 0.05, 0, length / 2 + 0.05, height + 0.05)
  const front = nextView(-width / 2 - 0.05, 0, width / 2 + 0.05, height + 0.05)
  const rear = nextView(-width / 2 - 0.05, 0, width / 2 + 0.05, height + 0.05)
  const top = nextView(-length / 2 - 0.05, -width / 2 - 0.05, length / 2 + 0.05, width / 2 + 0.05)
  return { side, front, rear, top }
}
// The largest first, which packs best; fixed, since shapes and paint must agree on the places
const ORDER: VehicleKind[] = [
  'coach',
  'truck',
  'van',
  'sedan',
  'suv',
  'hatchback',
  'minitruck',
  'auto',
]
const VIEWS = Object.fromEntries(ORDER.map((kind) => [kind, viewsFor(VEHICLES[kind])])) as Record<
  VehicleKind,
  Views
>
const WHEEL_ALLOY = nextView(-0.5, -0.5, 0.5, 0.5)
const WHEEL_STEEL = nextView(-0.5, -0.5, 0.5, 0.5)

const plain =
  (name: FinishName): PaintAt =>
  () =>
    swatch(name)

/** Picks the drawing that a face looks towards. */
function viewed(views: Views): PaintAt {
  return (at, face) => {
    if (Math.abs(face.x) > 0.62) return viewUv(views.side, at.y, at.z)
    // Seen from ahead, the vehicle's right is on the left
    if (face.y > 0.6) return viewUv(views.front, -at.x, at.z)
    if (face.y < -0.6) return viewUv(views.rear, at.x, at.z)
    return viewUv(views.top, at.y, at.x)
  }
}

type Detail = 0 | 1 | 2

export function box(w: number, l: number, h: number, x: number, y: number, z: number) {
  return new THREE.BoxGeometry(w, l, h).translate(x, y, z)
}

/** A rounded limb or pipe from one point to another. */
export function rod(
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  start: number,
  end: number,
  detail: Detail,
) {
  const a = new THREE.Vector3(...from)
  const b = new THREE.Vector3(...to)
  const length = a.distanceTo(b)
  const around = [9, 6, 4][detail]!
  const profile = [
    [0, -start * 0.8],
    ...(detail === 0 ? [[start * 0.75, -start * 0.5]] : []),
    [start, 0],
    [end, length],
    ...(detail === 0 ? [[end * 0.75, length + end * 0.5]] : []),
    [0, length + end * 0.8],
  ].map(([x, y]) => new THREE.Vector2(x, y))
  const geometry = new THREE.LatheGeometry(profile, around)
  geometry.applyQuaternion(
    new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      b.clone().sub(a).normalize(),
    ),
  )
  return geometry.translate(...from)
}

function ball(
  radii: readonly [number, number, number],
  at: readonly [number, number, number],
  detail: Detail,
) {
  return new THREE.SphereGeometry(1, [14, 8, 5][detail]!, [10, 6, 4][detail]!)
    .scale(...radii)
    .translate(...at)
}

export function addWheel(
  parts: PartBuilder,
  wheel: {
    x: number
    y: number
    radius: number
    width: number
    steered?: boolean
    steel?: boolean
  },
  detail: Detail,
  hubAt: (u: number, v: number) => readonly [number, number] = (u, v) =>
    viewUv(wheel.steel ? WHEEL_STEEL : WHEEL_ALLOY, u, v),
  rubber: PaintAt = plain('rubber'),
) {
  const { x, y, radius, width, steered, steel } = wheel
  const axle: PartOptions = { axle: { x, y, z: radius, steered } }
  const around = [22, 12, 8][detail]!
  const w = width / 2
  const rim = radius * (steel ? 0.6 : 0.68)
  const profile =
    detail === 2
      ? [
          [rim, -w],
          [radius, -w],
          [radius, w],
          [rim, w],
        ]
      : [
          [rim, -w * 0.8],
          [radius * 0.9, -w],
          [radius, -w * 0.72],
          [radius, w * 0.72],
          [radius * 0.9, w],
          [rim, w * 0.8],
        ]
  const tyre = new THREE.LatheGeometry(
    profile.map(([r, at]) => new THREE.Vector2(r, at)),
    around,
  )
  // Lathes turn around y; axles lie along x
  parts.add(tyre.rotateZ(-Math.PI / 2).translate(x, y, radius), rubber, axle)
  const face: PaintAt = (at) => hubAt(((at.y - y) / rim) * 0.47, ((at.z - radius) / rim) * 0.47)
  for (const side of detail === 2 ? [Math.sign(x) || 1] : [1, -1]) {
    const disc = new THREE.CircleGeometry(rim, around).rotateY((side * Math.PI) / 2)
    parts.add(disc.translate(x + side * w * (steel ? 0.45 : 0.72), y, radius), face, axle)
  }
}

/** A person sitting on a two-wheeler or at the wheel of an auto. */
function addPerson(
  parts: PartBuilder,
  seat: {
    x?: number
    y: number
    z: number
    lean: number
    hands: [number, number, number]
    feet: [number, number, number]
  },
  look: { shirt: FinishName; legs: FinishName; head: 'helmet' | 'hair' },
  detail: Detail,
) {
  const { x = 0, y, z, lean, hands, feet } = seat
  const shoulder: [number, number, number] = [x, y + lean, z + 0.5]
  parts.add(rod([x, y, z + 0.06], shoulder, 0.17, 0.18, detail).scale(1, 1, 1), plain(look.shirt))
  const head: [number, number, number] = [x, y + lean + 0.05, z + 0.76]
  if (look.head === 'helmet') {
    parts.add(ball([0.135, 0.155, 0.15], head, detail), plain('helmet'))
    if (detail === 0) {
      parts.add(ball([0.112, 0.07, 0.06], [x, head[1] + 0.105, head[2] + 0.005], 1), plain('glass'))
    }
  } else {
    parts.add(ball([0.095, 0.11, 0.13], head, detail), plain('skin'))
    parts.add(ball([0.1, 0.112, 0.1], [x, head[1] - 0.025, head[2] + 0.05], detail), plain('hair'))
  }
  for (const side of [-1, 1]) {
    const from: [number, number, number] = [x + side * 0.19, shoulder[1], shoulder[2] - 0.04]
    const hand: [number, number, number] = [x + side * hands[0], hands[1], hands[2]]
    const knee: [number, number, number] = [x + side * 0.17, y + 0.38, z + 0.02]
    const foot: [number, number, number] = [x + side * feet[0], feet[1], feet[2]]
    if (detail === 2) {
      parts.add(rod([x + side * 0.1, y, z], foot, 0.09, 0.06, detail), plain(look.legs))
      continue
    }
    const elbow: [number, number, number] = [
      (from[0] + hand[0]) / 2 + side * 0.07,
      (from[1] + hand[1]) / 2 - 0.02,
      (from[2] + hand[2]) / 2 - 0.07,
    ]
    parts.add(rod(from, elbow, 0.065, 0.05, detail), plain(look.shirt))
    parts.add(rod(elbow, hand, 0.045, 0.036, detail), plain('skin'))
    parts.add(rod([x + side * 0.09, y, z + 0.02], knee, 0.095, 0.075, detail), plain(look.legs))
    parts.add(rod(knee, foot, 0.07, 0.045, detail), plain(look.legs))
    parts.add(ball([0.05, 0.12, 0.045], [foot[0], foot[1] + 0.05, foot[2]], 2), plain('plastic'))
  }
}

// Cars ------------------------------------------------------------------------------------------

type Car = {
  outline: Outline
  bottom: number
  /** Side window line at the front and at the rear. */
  belt: [number, number]
  /** Where the windscreen starts and ends, and the same for the rear glass. */
  screen: [number, number]
  back: [number, number]
  /** Front and rear door edges, from the front. */
  doors: [number, number, number]
  /** Rear end of the side windows. */
  glassEnd: number
  axles: [number, number]
  wheel: number
  lean: number
  cladding?: boolean
}

const CARS: Record<'hatchback' | 'sedan' | 'suv', Car> = {
  hatchback: {
    outline: [
      [1.84, 0.2],
      [1.915, 0.36],
      [1.91, 0.56],
      [1.83, 0.72],
      [1.45, 0.88],
      [1.0, 0.98],
      [0.62, 1.22],
      [0.2, 1.42],
      [-0.35, 1.515],
      [-1.0, 1.49],
      [-1.56, 1.38],
      [-1.74, 1.18],
      [-1.86, 0.92],
      [-1.91, 0.62],
      [-1.9, 0.42],
      [-1.84, 0.24],
    ],
    bottom: 0.2,
    belt: [0.92, 1.0],
    screen: [0.98, 0.22],
    back: [-1.58, -1.84],
    doors: [0.72, -0.25, -1.18],
    glassEnd: -1.5,
    axles: [1.2, -1.2],
    wheel: 0.29,
    lean: 0.15,
  },
  sedan: {
    outline: [
      [2.1, 0.19],
      [2.19, 0.36],
      [2.18, 0.54],
      [2.09, 0.69],
      [1.65, 0.84],
      [1.12, 0.94],
      [0.72, 1.18],
      [0.28, 1.37],
      [-0.3, 1.465],
      [-0.9, 1.43],
      [-1.35, 1.24],
      [-1.68, 1.05],
      [-2.02, 1.01],
      [-2.16, 0.92],
      [-2.19, 0.62],
      [-2.18, 0.42],
      [-2.1, 0.23],
    ],
    bottom: 0.19,
    belt: [0.88, 0.97],
    screen: [1.1, 0.3],
    back: [-0.98, -1.66],
    doors: [0.84, -0.2, -1.12],
    glassEnd: -1.42,
    axles: [1.36, -1.24],
    wheel: 0.3,
    lean: 0.16,
  },
  suv: {
    outline: [
      [2.05, 0.28],
      [2.14, 0.48],
      [2.13, 0.74],
      [2.05, 0.92],
      [1.65, 1.03],
      [1.18, 1.1],
      [0.82, 1.33],
      [0.42, 1.53],
      [-0.15, 1.645],
      [-1.1, 1.63],
      [-1.8, 1.53],
      [-1.98, 1.28],
      [-2.09, 1.02],
      [-2.14, 0.72],
      [-2.13, 0.5],
      [-2.05, 0.3],
    ],
    bottom: 0.28,
    belt: [1.04, 1.12],
    screen: [1.15, 0.44],
    back: [-1.82, -2.07],
    doors: [0.86, -0.18, -1.14],
    glassEnd: -1.72,
    axles: [1.32, -1.28],
    wheel: 0.345,
    lean: 0.13,
    cladding: true,
  },
}

function carHalf(kind: keyof typeof CARS): Shell['half'] {
  const { belt, lean, bottom } = CARS[kind]
  const { width, length, height } = VEHICLES[kind]
  return (y, z) => {
    const end = Math.max(0, Math.abs(y) / (length / 2) - 0.62) / 0.38
    const plan = 1 - 0.085 * end ** 2
    const line = belt[0] + ((belt[1] - belt[0]) * (0.7 - y)) / 2
    // Widest at the shoulder, tucked in at the sill and leaning in above the window line
    const low = Math.max(0, (0.62 - z) / (0.62 - bottom + 0.01))
    const high = Math.max(0, (z - line) / (height - line))
    const shoulder = Math.max(0, z - (line - 0.16)) > 0 && high === 0 ? 0.012 : 0
    return (
      (width / 2) * plan - 0.05 * low ** 2 - shoulder - lean * high ** 1.15 - (high > 0 ? 0.02 : 0)
    )
  }
}

function buildCar(kind: keyof typeof CARS, detail: Detail): THREE.BufferGeometry {
  const car = CARS[kind]
  const { width } = VEHICLES[kind]
  const parts = createPartBuilder()
  const half = carHalf(kind)
  const radius = car.wheel
  parts.add(
    buildShell(
      { outline: car.outline, bottom: car.bottom, half, nose: 0.16, tail: 0.1, round: 0.075 },
      detail,
    ),
    viewed(VIEWS[kind]),
    { arches: { front: car.axles[0], rear: car.axles[1], radius: radius * 1.2, z: radius } },
  )
  parts.add(
    box(width - 0.46, VEHICLES[kind].length - 0.5, 0.42, 0, 0, car.bottom + 0.2),
    plain('gap'),
  )
  for (const [i, y] of car.axles.entries()) {
    for (const side of [-1, 1]) {
      const x = side * (width / 2 - 0.115)
      addWheel(parts, { x, y, radius, width: 0.19, steered: i === 0 }, detail)
    }
  }
  if (detail < 2) {
    const y = car.doors[0] - 0.02
    const z = car.belt[0] + 0.1
    for (const side of [-1, 1]) {
      const x = side * (half(y, z) + 0.1)
      parts.add(ball([0.1, 0.06, 0.07], [x, y, z], detail), plain('paint'))
    }
  }
  return parts.build()
}

function paintCar(kind: keyof typeof CARS, paint: (view: View) => Painter, taxi: boolean) {
  const car = CARS[kind]
  const views = VIEWS[kind]
  const { width, length } = VEHICLES[kind]
  const line = smoothOutline(car.outline, 6)
  const top = (y: number) => outlineTop(line, y)
  const beltAt = (y: number) => car.belt[0] + ((car.belt[1] - car.belt[0]) * (0.7 - y)) / 2
  const { glass, gap, plastic, lamp, tail, amber, chrome } = FINISHES
  const shut: Finish = { color: '#3a3d40', paint: 0.75, gloss: 0.3 }
  const plate = taxi ? FINISHES.plateYellow : FINISHES.plateWhite

  const side = paint(views.side)
  side.shade(0.1, 0.62, '#8d8b88', '#ffffff')
  const glassTop: [number, number][] = []
  const glassBottom: [number, number][] = []
  for (let y = car.screen[0] - 0.06; y >= car.glassEnd; y -= 0.04) {
    const upper = top(y) - 0.085
    const lower = beltAt(y)
    if (upper < lower + 0.02) continue
    glassTop.push([y, upper])
    glassBottom.push([y, lower])
  }
  const window = [...glassTop, ...glassBottom.reverse()]
  side.fill(window, plastic)
  side.within(window, () => {
    const [front, middle, rear] = car.doors
    for (const [a, b] of [
      [car.screen[0], front + 0.02],
      [front - 0.03, middle + 0.05],
      [middle - 0.05, rear + 0.04],
      [rear - 0.03, car.glassEnd - 0.1],
    ] as const) {
      side.rect(b, 0.5, a, 2, glass)
    }
    // A hint of the seats and of the far windows behind the glass
    for (const y of [front - 0.62, middle - 0.55]) {
      side.rect(y - 0.13, 0.5, y + 0.13, beltAt(y) + 0.28, { color: '#1d2325', gloss: 0.95 }, 0.06)
    }
  })
  side.line(
    [...glassBottom].map(([y, z]) => [y, z - 0.008]),
    chrome,
    0.012,
  )
  for (const y of car.doors) {
    side.line(
      [
        [y, top(y) - 0.07],
        [y + 0.015, beltAt(y)],
        [y + 0.02, 0.6],
        [y - 0.02, car.bottom + 0.12],
      ],
      shut,
      0.011,
    )
  }
  side.line(
    [
      [car.doors[0] - 0.02, car.bottom + 0.12],
      [car.doors[2] - 0.02, car.bottom + 0.12],
    ],
    shut,
    0.011,
  )
  // Character line, handles, sills, lamps that wrap around
  side.line(
    [
      [car.doors[0] + 0.5, 0.71],
      [car.doors[2] - 0.35, 0.8],
    ],
    { color: '#c4c4c4', paint: 1, gloss: 0.7 },
    0.02,
  )
  for (const y of [car.doors[1] + 0.12, car.doors[2] + 0.14]) {
    side.rect(y - 0.09, 0.79, y + 0.09, 0.825, chrome, 0.015)
  }
  for (const y of car.axles) {
    side.disc(y, car.wheel, car.wheel * (car.cladding ? 1.42 : 1.26), car.cladding ? plastic : gap)
  }
  side.rect(-length / 2, 0, length / 2, car.bottom + (car.cladding ? 0.15 : 0.05), plastic)
  const lampZ = car.outline[3]![1] - 0.05
  side.fill(
    [
      [length / 2, lampZ + 0.03],
      [length / 2 - 0.34, lampZ + 0.09],
      [length / 2 - 0.3, lampZ - 0.06],
      [length / 2, lampZ - 0.1],
    ],
    lamp,
  )
  side.fill(
    [
      [-length / 2, lampZ + 0.24],
      [-length / 2 + 0.22, lampZ + 0.2],
      [-length / 2 + 0.16, lampZ + 0.02],
      [-length / 2, lampZ + 0.02],
    ],
    tail,
  )

  const front = paint(views.front)
  const edge = width / 2
  front.shade(0.1, 0.5, '#9a9896', '#ffffff')
  front.rect(-edge, 0, edge, car.bottom + 0.06, plastic)
  front.rect(-0.52, car.bottom + 0.06, 0.52, car.bottom + 0.19, gap, 0.04)
  front.rect(-0.46, lampZ - 0.1, 0.46, lampZ + 0.03, gap, 0.04)
  for (let z = lampZ - 0.08; z < lampZ + 0.02; z += 0.032)
    front.line(
      [
        [-0.42, z],
        [0.42, z],
      ],
      chrome,
      0.007,
    )
  front.disc(0, lampZ - 0.03, 0.055, chrome)
  for (const s of [-1, 1]) {
    front.fill(
      [
        [s * 0.48, lampZ - 0.08],
        [s * edge, lampZ - 0.07],
        [s * edge, lampZ + 0.08],
        [s * 0.5, lampZ + 0.02],
      ],
      { color: '#3a3f43', gloss: 0.9 },
    )
    front.disc(s * 0.62, lampZ - 0.03, 0.05, lamp)
    front.disc(s * 0.745, lampZ - 0.015, 0.05, lamp)
    front.line(
      [
        [s * 0.5, lampZ - 0.07],
        [s * 0.8, lampZ - 0.055],
      ],
      lamp,
      0.014,
    )
    front.disc(s * 0.66, car.bottom + 0.13, 0.04, lamp)
  }
  front.rect(-0.25, car.bottom + 0.2, 0.25, car.bottom + 0.31, plate, 0.01)
  front.text('KA 05 MN 4127', 0, car.bottom + 0.255, 0.07, { color: '#15171a', gloss: 0.4 })

  const rear = paint(views.rear)
  rear.shade(0.1, 0.55, '#8d8b88', '#ffffff')
  const [backTop, backLow] = [top(car.back[0]) - 0.05, top(car.back[1])]
  if (kind !== 'sedan') {
    rear.fill(
      [
        [-edge + 0.24, backTop],
        [edge - 0.24, backTop],
        [edge - 0.13, backLow + 0.04],
        [-edge + 0.13, backLow + 0.04],
      ],
      glass,
      0.05,
    )
    rear.line(
      [
        [0, backLow + 0.06],
        [0.4, backLow + 0.1],
      ],
      gap,
      0.018,
    )
  }
  rear.rect(-edge, 0, edge, car.bottom + 0.14, plastic)
  rear.line(
    [
      [-edge, 0.52],
      [edge, 0.52],
    ],
    shut,
    0.012,
  )
  for (const s of [-1, 1]) {
    rear.fill(
      [
        [s * edge, lampZ + 0.26],
        [s * (edge - 0.16), lampZ + 0.25],
        [s * (edge - 0.34), lampZ + 0.03],
        [s * edge, lampZ + 0.01],
      ],
      tail,
      0.02,
    )
    rear.rect(
      s * (edge - 0.13) - 0.045,
      lampZ + 0.05,
      s * (edge - 0.13) + 0.045,
      lampZ + 0.09,
      amber,
    )
    rear.rect(s * 0.62 - 0.07, car.bottom + 0.16, s * 0.62 + 0.07, car.bottom + 0.19, tail)
  }
  rear.rect(-0.25, lampZ + 0.02, 0.25, lampZ + 0.13, plate, 0.01)
  rear.text('KA 05 MN 4127', 0, lampZ + 0.075, 0.07, { color: '#15171a', gloss: 0.4 })
  rear.rect(-0.26, lampZ + 0.145, 0.26, lampZ + 0.165, chrome)

  const above = paint(views.top)
  const glazed = ([a, b]: [number, number], narrow: number) => {
    const wide = edge - 0.12
    above.fill(
      [
        [a, -wide],
        [a, wide],
        [b, wide - narrow],
        [b, narrow - wide],
      ],
      gap,
      0.05,
    )
    above.fill(
      [
        [a - Math.sign(a - b) * 0.05, -wide + 0.05],
        [a - Math.sign(a - b) * 0.05, wide - 0.05],
        [b + Math.sign(a - b) * 0.03, wide - narrow - 0.04],
        [b + Math.sign(a - b) * 0.03, narrow - wide + 0.04],
      ],
      glass,
      0.05,
    )
  }
  glazed(car.screen, car.lean * 0.85)
  if (kind === 'sedan') glazed([car.back[1], car.back[0]], car.lean * 0.85)
  above.line(
    [
      [car.screen[0] + 0.02, -0.5],
      [car.screen[0] - 0.12, 0.05],
    ],
    gap,
    0.016,
  )
  above.line(
    [
      [car.screen[0] + 0.02, 0],
      [car.screen[0] - 0.12, 0.55],
    ],
    gap,
    0.016,
  )
  for (const s of [-1, 1]) {
    above.line(
      [
        [length / 2 - 0.2, s * 0.58],
        [car.screen[0] + 0.03, s * (edge - 0.1)],
      ],
      shut,
      0.012,
    )
    above.line(
      [
        [length / 2 - 0.3, s * 0.3],
        [car.screen[0] + 0.1, s * 0.42],
      ],
      { color: '#dcdcdc', paint: 1, gloss: 0.72 },
      0.05,
    )
  }
}

// Auto-rickshaw ---------------------------------------------------------------------------------

const AUTO_NOSE: Outline = [
  [1.0, 0.3],
  [1.12, 0.42],
  [1.13, 0.62],
  [1.02, 0.86],
  [0.86, 1.02],
  [0.78, 1.04],
]
const AUTO_TAIL: Outline = [
  [-0.32, 0.36],
  [-0.34, 0.62],
  [-0.42, 0.76],
  [-1.0, 0.84],
  [-1.24, 0.78],
  [-1.3, 0.6],
  [-1.27, 0.34],
]
const AUTO_HOOD: Outline = [
  [0.8, 1.5],
  [0.74, 1.62],
  [0.4, 1.69],
  [-0.4, 1.72],
  [-1.02, 1.66],
  [-1.2, 1.5],
  [-1.28, 1.15],
  [-1.29, 0.78],
]

function buildAuto(detail: Detail): THREE.BufferGeometry {
  const parts = createPartBuilder()
  const views = VIEWS.auto
  const narrow = (y: number) => 0.6 - Math.max(0, y - 0.75) * 0.75
  parts.add(
    buildShell({ outline: AUTO_NOSE, bottom: 0.28, half: narrow, nose: 0.3, round: 0.1 }, detail),
    viewed(views),
  )
  parts.add(
    buildShell(
      { outline: AUTO_TAIL, bottom: 0.3, half: () => 0.65, tail: 0.06, round: 0.07 },
      detail,
    ),
    (at, face) => (face.y > 0.6 ? swatch('plastic') : viewed(views)(at, face)),
    { arches: { front: 99, rear: -0.86, radius: 0.25, z: 0.2 } },
  )
  const hood = buildShell(
    {
      outline: AUTO_HOOD,
      bottom: 1.36,
      half: (_, z) => 0.63 - Math.max(0, z - 1.3) * 0.12,
      nose: 0.05,
      round: 0.12,
      openSides: true,
    },
    detail,
  )
  parts.add(hood, viewed(views))
  // Valance and closed rear quarters of the hood
  for (const side of [-1, 1]) {
    const x = side * 0.615
    parts.add(box(0.03, 1.56, 0.2, x, -0.03, 1.53), plain('autoYellow'))
    parts.add(box(0.03, 0.44, 0.85, x, -1.03, 1.2), plain('canvas'))
    parts.add(
      rod([side * 0.55, 0.8, 1.02], [side * 0.56, 0.74, 1.56], 0.022, 0.022, 1),
      plain('plastic'),
    )
    if (detail < 2) {
      parts.add(
        rod([side * 0.61, -0.3, 0.76], [side * 0.61, -0.3, 1.46], 0.016, 0.016, 2),
        plain('chrome'),
      )
      parts.add(ball([0.03, 0.03, 0.06], [side * 0.72, 0.84, 1.16], 2), plain('plastic'))
      parts.add(
        rod([side * 0.56, 0.8, 1.1], [side * 0.7, 0.84, 1.16], 0.009, 0.009, 2),
        plain('plastic'),
      )
    }
  }
  // The windscreen is a frame: its glass is too clear to be seen from outside
  parts.add(box(1.12, 0.03, 0.09, 0, 0.75, 1.56), plain('autoYellow'))
  parts.add(box(1.08, 0.03, 0.05, 0, 0.8, 1.06), plain('plastic'))
  parts.add(rod([-0.16, 0.8, 1.08], [0.14, 0.78, 1.34], 0.008, 0.008, 2), plain('gap'))
  parts.add(box(1.16, 1.15, 0.07, 0, 0.2, 0.3), plain('plastic'))
  parts.add(box(0.62, 0.34, 0.32, 0, 0.12, 0.5), plain('seat'))
  parts.add(box(1.14, 0.44, 0.16, 0, -0.62, 0.84), plain('seat'))
  parts.add(box(1.14, 0.1, 0.5, 0, -0.9, 1.1), plain('seat'))
  parts.add(box(1.02, 1.6, 0.2, 0, -0.35, 0.3), plain('gap'))
  addWheel(parts, { x: 0, y: 0.95, radius: 0.2, width: 0.1, steered: true, steel: true }, detail)
  parts.add(ball([0.09, 0.24, 0.1], [0, 0.97, 0.4], detail), plain('paint'))
  for (const side of [-1, 1]) {
    addWheel(parts, { x: side * 0.56, y: -0.86, radius: 0.2, width: 0.1, steel: true }, detail)
  }
  parts.add(rod([-0.28, 0.66, 0.98], [0.28, 0.66, 0.98], 0.018, 0.018, 2), plain('plastic'))
  addPerson(
    parts,
    { y: 0.12, z: 0.66, lean: 0.04, hands: [0.26, 0.64, 0.98], feet: [0.2, 0.62, 0.38] },
    { shirt: 'khaki', legs: 'khaki', head: 'hair' },
    detail,
  )
  return parts.build()
}

function paintAuto(paint: (view: View) => Painter) {
  const views = VIEWS.auto
  const { gap, plastic, lamp, tail, amber, glass, chrome, canvas, autoYellow } = FINISHES
  const side = paint(views.side)
  side.shade(0.2, 0.7, '#8d8b88', '#ffffff')
  side.rect(-1.4, 0.24, 1.4, 0.37, plastic)
  side.rect(-1.25, 0.6, -0.36, 0.655, autoYellow)
  side.disc(-0.86, 0.2, 0.29, gap)
  side.rect(-1.4, 1.02, 1.4, 1.8, autoYellow)

  const front = paint(views.front)
  front.shade(0.2, 0.7, '#97948f', '#ffffff')
  front.rect(-0.7, 1.03, 0.7, 1.8, autoYellow)
  front.disc(0, 0.75, 0.115, chrome)
  front.disc(0, 0.75, 0.095, lamp)
  for (const s of [-1, 1]) front.disc(s * 0.36, 0.7, 0.04, amber)
  front.rect(-0.2, 0.42, 0.2, 0.52, FINISHES.plateYellow)
  front.text('KA 03 AA 6192', 0, 0.47, 0.055, { color: '#15171a', gloss: 0.4 })

  const rear = paint(views.rear)
  rear.rect(-0.7, 0.82, 0.7, 1.8, canvas)
  rear.rect(-0.7, 1.56, 0.7, 1.8, autoYellow)
  rear.rect(-0.4, 1.16, 0.4, 1.42, glass, 0.05)
  rear.rect(-0.62, 0.3, 0.62, 0.4, plastic)
  for (let z = 0.62; z < 0.76; z += 0.035)
    rear.line(
      [
        [-0.34, z],
        [0.34, z],
      ],
      gap,
      0.013,
    )
  for (const s of [-1, 1]) {
    rear.rect(s * 0.52 - 0.06, 0.46, s * 0.52 + 0.06, 0.6, tail, 0.02)
    rear.rect(s * 0.52 - 0.06, 0.62, s * 0.52 + 0.06, 0.68, amber, 0.02)
  }
  rear.rect(-0.2, 0.44, 0.2, 0.54, FINISHES.plateYellow)
  rear.text('KA 03 AA 6192', 0, 0.49, 0.055, { color: '#15171a', gloss: 0.4 })

  const top = paint(views.top)
  top.rect(-1.5, -0.8, 0.79, 0.8, autoYellow)
  top.rect(-1.5, -0.8, -1.15, 0.8, canvas)
  for (let y = -0.95; y < 0.6; y += 0.42)
    top.line(
      [
        [y, -0.7],
        [y, 0.7],
      ],
      { color: '#a87f10', gloss: 0.3 },
      0.03,
    )
}

// Two-wheelers ----------------------------------------------------------------------------------

function buildTwoWheeler(kind: 'motorcycle' | 'scooter', detail: Detail): THREE.BufferGeometry {
  const parts = createPartBuilder()
  const isScooter = kind === 'scooter'
  const front = isScooter ? 0.64 : 0.67
  const rear = -0.62
  const radius = isScooter ? 0.23 : 0.3
  for (const [y, steered] of [
    [front, true],
    [rear, false],
  ] as const) {
    addWheel(
      parts,
      { x: 0, y, radius, width: isScooter ? 0.1 : 0.09, steered, steel: true },
      detail,
    )
  }
  const handle: [number, number, number] = isScooter ? [0.31, 0.42, 0.98] : [0.34, 0.36, 1.0]
  if (isScooter) {
    // Apron, floor board and the rounded rear body
    parts.add(
      buildShell(
        {
          outline: [
            [0.52, 0.3],
            [0.6, 0.5],
            [0.52, 0.8],
            [0.44, 0.96],
            [0.38, 0.98],
          ],
          bottom: 0.3,
          half: (_, z) => 0.2 - Math.max(0, z - 0.75) * 0.3,
          nose: 0.12,
          round: 0.06,
        },
        detail,
      ),
      plain('paint'),
    )
    parts.add(box(0.36, 0.5, 0.06, 0, 0.2, 0.31), plain('plastic'))
    parts.add(
      buildShell(
        {
          outline: [
            [-0.02, 0.3],
            [-0.04, 0.62],
            [-0.2, 0.7],
            [-0.72, 0.76],
            [-0.9, 0.68],
            [-0.88, 0.52],
            [-0.7, 0.42],
          ],
          bottom: 0.36,
          half: (y) => 0.17 - Math.max(0, -0.5 - y) * 0.15,
          round: 0.07,
        },
        detail,
      ),
      plain('paint'),
    )
    parts.add(ball([0.15, 0.42, 0.07], [0, -0.38, 0.79], detail), plain('seat'))
    parts.add(ball([0.09, 0.2, 0.07], [0, front, 0.44], detail), plain('paint'))
    parts.add(ball([0.12, 0.08, 0.07], [0, 0.45, 0.98], detail), plain('paint'))
    parts.add(ball([0.07, 0.03, 0.05], [0, 0.525, 0.98], detail), plain('lamp'))
  } else {
    parts.add(ball([0.14, 0.27, 0.13], [0, 0.17, 0.86], detail), plain('paint'))
    parts.add(ball([0.13, 0.42, 0.06], [0, -0.36, 0.83], detail), plain('seat'))
    parts.add(ball([0.1, 0.3, 0.09], [0, -0.58, 0.73], detail), plain('paint'))
    parts.add(box(0.24, 0.36, 0.32, 0, 0.08, 0.45), plain('steel'))
    parts.add(rod([0, 0.42, 0.78], [0, 0.12, 0.34], 0.03, 0.03, 1), plain('plastic'))
    parts.add(rod([0, -0.1, 0.5], [0, rear, radius], 0.03, 0.03, 1), plain('plastic'))
    parts.add(rod([0.15, 0.1, 0.3], [0.17, -0.8, 0.36], 0.035, 0.05, 1), plain('chrome'))
    parts.add(ball([0.06, 0.22, 0.05], [0, front, 0.62], detail), plain('plastic'))
    parts.add(ball([0.095, 0.07, 0.1], [0, 0.5, 0.93], detail), plain('plastic'))
    parts.add(ball([0.078, 0.04, 0.08], [0, 0.55, 0.93], detail), plain('lamp'))
  }
  if (detail < 2) {
    for (const side of [-1, 1]) {
      parts.add(
        rod(
          [side * 0.07, front, radius],
          [side * 0.07, isScooter ? 0.48 : 0.46, 0.9],
          0.018,
          0.022,
          1,
        ),
        plain(isScooter ? 'plastic' : 'chrome'),
      )
      parts.add(
        rod(
          [0, handle[1] + 0.05, handle[2]],
          [side * handle[0], handle[1], handle[2]],
          0.015,
          0.019,
          1,
        ),
        plain('plastic'),
      )
      parts.add(
        rod(
          [side * 0.24, handle[1] + 0.02, handle[2]],
          [side * 0.3, handle[1] + 0.03, handle[2] + 0.19],
          0.006,
          0.006,
          2,
        ),
        plain('plastic'),
      )
      parts.add(
        ball([0.055, 0.016, 0.036], [side * 0.31, handle[1] + 0.03, handle[2] + 0.21], 1),
        plain('plastic'),
      )
    }
  }
  const tailY = isScooter ? -0.89 : -0.84
  parts.add(ball([0.07, 0.03, 0.035], [0, tailY, 0.71], 1), plain('tail'))
  parts.add(box(0.19, 0.012, 0.13, 0, tailY - 0.01, 0.53), plain('plateWhite'))
  addPerson(
    parts,
    {
      y: isScooter ? -0.24 : -0.2,
      z: isScooter ? 0.84 : 0.86,
      lean: isScooter ? 0.06 : 0.14,
      hands: handle,
      feet: isScooter ? [0.12, 0.26, 0.38] : [0.2, 0.1, 0.36],
    },
    { shirt: 'shirt', legs: 'denim', head: 'helmet' },
    detail,
  )
  return parts.build()
}

// Goods vehicles and coaches --------------------------------------------------------------------

type Hauler = {
  cab: Outline
  bottom: number
  axles: number[]
  wheel: number
  /** Side windows by their ends and height, from the front. */
  windows: [number, number, number, number][]
  /** Height of the windscreen's lower and upper edge. */
  screen: [number, number]
  arch: [number, number]
}

const HAULERS: Record<'minitruck' | 'van' | 'truck' | 'coach', Hauler> = {
  minitruck: {
    cab: [
      [1.82, 0.3],
      [1.88, 0.5],
      [1.86, 0.86],
      [1.66, 1.12],
      [1.36, 1.66],
      [1.16, 1.8],
      [0.5, 1.85],
      [0.36, 1.78],
      [0.34, 1.2],
      [0.34, 0.45],
    ],
    bottom: 0.32,
    axles: [1.25, -0.95],
    wheel: 0.27,
    windows: [[1.42, 0.62, 1.14, 1.62]],
    screen: [1.12, 1.68],
    arch: [1.25, 99],
  },
  van: {
    cab: [
      [2.6, 0.32],
      [2.68, 0.55],
      [2.62, 0.92],
      [2.3, 1.12],
      [1.95, 1.3],
      [1.5, 2.02],
      [1.2, 2.3],
      [0.2, 2.43],
      [-2.3, 2.41],
      [-2.62, 2.28],
      [-2.68, 1.4],
      [-2.69, 0.6],
      [-2.62, 0.34],
    ],
    bottom: 0.32,
    axles: [1.72, -1.52],
    wheel: 0.34,
    windows: [
      [1.62, 0.92, 1.36, 2.0],
      [0.82, -0.3, 1.36, 2.02],
      [-0.38, -1.4, 1.36, 2.02],
      [-1.48, -2.45, 1.36, 2.02],
    ],
    screen: [1.3, 2.1],
    arch: [1.72, -1.52],
  },
  truck: {
    cab: [
      [3.58, 0.5],
      [3.68, 0.7],
      [3.69, 1.4],
      [3.6, 1.75],
      [3.46, 2.4],
      [3.3, 2.56],
      [2.3, 2.6],
      [2.06, 2.5],
      [2.03, 1.7],
      [2.03, 0.6],
    ],
    bottom: 0.55,
    axles: [2.72, -2.1],
    wheel: 0.48,
    windows: [[3.2, 2.45, 1.6, 2.28]],
    screen: [1.62, 2.34],
    arch: [2.72, 99],
  },
  coach: {
    cab: [
      [5.28, 0.38],
      [5.38, 0.6],
      [5.39, 1.3],
      [5.3, 2.2],
      [5.1, 2.9],
      [4.7, 3.1],
      [3, 3.14],
      [-4.7, 3.14],
      [-5.2, 3.0],
      [-5.36, 2.4],
      [-5.39, 1.2],
      [-5.38, 0.6],
      [-5.3, 0.4],
    ],
    bottom: 0.36,
    axles: [3.35, -2.7],
    wheel: 0.48,
    windows: [
      [4.75, 3.95, 1.35, 2.62],
      [3.85, 2.35, 1.5, 2.62],
      [2.27, 0.77, 1.5, 2.62],
      [0.69, -0.81, 1.5, 2.62],
      [-0.89, -2.39, 1.5, 2.62],
      [-2.47, -3.97, 1.5, 2.62],
      [-4.05, -5.1, 1.5, 2.62],
    ],
    screen: [1.3, 2.85],
    arch: [3.35, -2.7],
  },
}

function buildHauler(kind: keyof typeof HAULERS, detail: Detail): THREE.BufferGeometry {
  const { cab, bottom, axles, wheel, arch, windows } = HAULERS[kind]
  const { width, length, height } = VEHICLES[kind]
  const parts = createPartBuilder()
  const edge = width / 2
  const lean = kind === 'coach' || kind === 'truck' ? 0.05 : 0.12
  const half = (_: number, z: number) =>
    edge - 0.02 - lean * Math.max(0, (z - windows[0]![2]) / (height - windows[0]![2])) ** 1.2
  parts.add(
    buildShell(
      {
        outline: cab,
        bottom,
        half,
        nose: kind === 'van' ? 0.2 : 0.12,
        tail: 0.05,
        round: kind === 'coach' ? 0.16 : 0.1,
      },
      detail,
    ),
    viewed(VIEWS[kind]),
    { arches: { front: arch[0], rear: arch[1], radius: wheel * 1.2, z: wheel } },
  )
  const rear = kind === 'truck' || kind === 'minitruck'
  parts.add(box(width - 0.62, length - 0.5, 0.26, 0, 0, wheel + 0.2), plain('gap'))
  for (const [i, y] of axles.entries()) {
    const twin = i > 0 && (kind === 'truck' || kind === 'coach')
    const tread = kind === 'truck' || kind === 'coach' ? 0.27 : 0.18
    for (const side of [-1, 1]) {
      const x = side * (edge - tread / 2 - 0.06)
      addWheel(
        parts,
        { x, y, radius: wheel, width: twin ? tread * 1.7 : tread, steered: i === 0, steel: true },
        detail,
      )
    }
  }
  if (rear) {
    const floor = kind === 'truck' ? 1.12 : 0.72
    const from = kind === 'truck' ? 1.92 : 0.26
    const to = -length / 2
    const wall = kind === 'truck' ? 0.95 : 0.36
    const middle = (from + to) / 2
    const long = from - to
    const paint = viewed(VIEWS[kind])
    parts.add(box(width - 0.06, long, 0.14, 0, middle, floor - 0.07), plain('steel'))
    for (const side of [-1, 1])
      parts.add(box(0.06, long, wall, side * (edge - 0.03), middle, floor + wall / 2), paint)
    parts.add(box(width - 0.06, 0.06, wall, 0, to + 0.03, floor + wall / 2), paint)
    parts.add(
      box(width - 0.06, 0.06, wall * 1.25, 0, from - 0.03, floor + wall * 0.62),
      plain('paint'),
    )
    // A load under a tarpaulin, or sacks and crates
    const load = kind === 'truck' ? 0.62 : 0.5
    const hump: Outline = [
      [from - 0.12, floor],
      [from - 0.16, floor + wall + load * 0.55],
      [from - 0.6, floor + wall + load * 0.8],
      [middle, floor + wall + load],
      [to + 0.5, floor + wall + load * 0.7],
      [to + 0.12, floor + wall + load * 0.3],
      [to + 0.1, floor],
    ]
    parts.add(
      buildShell(
        {
          outline: hump,
          bottom: floor,
          half: (_, z) => edge - 0.1 - Math.max(0, z - floor - wall) * 0.16,
          round: 0.2,
        },
        detail === 0 ? 0 : 1,
      ),
      plain(kind === 'truck' ? 'tarp' : 'sack'),
    )
  }
  if (detail < 2) {
    const z = kind === 'van' ? 1.5 : kind === 'minitruck' ? 1.3 : 2.1
    const y = cab[3]![0] - (kind === 'van' ? 0.6 : 0.02)
    for (const side of [-1, 1]) {
      parts.add(
        rod(
          [side * (edge - 0.08), y, z + 0.14],
          [side * (edge + 0.12), y + 0.1, z + 0.16],
          0.014,
          0.014,
          2,
        ),
        plain('plastic'),
      )
      parts.add(
        box(
          0.12,
          0.05,
          kind === 'van' || kind === 'minitruck' ? 0.2 : 0.38,
          side * (edge + 0.12),
          y + 0.1,
          z,
        ),
        plain('plastic'),
      )
    }
  }
  return parts.build()
}

function paintHauler(kind: keyof typeof HAULERS, paint: (view: View) => Painter) {
  const { bottom, axles, wheel, windows, screen, arch } = HAULERS[kind]
  const { width, length, height } = VEHICLES[kind]
  const views = VIEWS[kind]
  const edge = width / 2
  const { gap, plastic, lamp, tail, amber, plateYellow, wood, steel } = FINISHES
  const glass = kind === 'coach' ? FINISHES.cabin : FINISHES.glass
  const shut: Finish = { color: '#3f4245', paint: 0.75, gloss: 0.3 }
  const side = paint(views.side)
  side.shade(bottom - 0.1, bottom + 0.55, '#827e78', '#ffffff')
  if (kind === 'coach') {
    side.rect(-length / 2, 1.42, length / 2 - 0.4, 2.7, { color: '#101417', gloss: 0.9 }, 0.12)
    side.rect(-length / 2, 0.95, length / 2, 1.1, { color: '#8f2430', gloss: 0.7 })
    side.rect(-length / 2, 1.13, length / 2, 1.17, { color: '#c9a24a', gloss: 0.7 })
    for (let y = -4.2; y < 2.6; y += 1.35)
      side.line(
        [
          [y, 0.45],
          [y, 0.92],
          [y + 1.3, 0.92],
          [y + 1.3, 0.45],
        ],
        shut,
        0.012,
      )
  }
  for (const [from, to, low, high] of windows) {
    side.rect(to, low, from, high, plastic, 0.07)
    side.rect(to + 0.035, low + 0.035, from - 0.035, high - 0.035, glass, 0.05)
    if (kind === 'coach' && from < 4)
      side.rect(
        to + 0.1,
        low + 0.03,
        from - 0.1,
        low + 0.42,
        { color: '#2a2422', gloss: 0.9 },
        0.05,
      )
  }
  const [doorFrom, doorTo] = [windows[0]![0] + 0.02, windows[0]![1] - 0.06]
  side.line(
    [
      [doorFrom, windows[0]![3]],
      [doorFrom + 0.04, windows[0]![2]],
      [doorFrom + 0.02, bottom + 0.1],
      [doorTo, bottom + 0.1],
      [doorTo, windows[0]![3]],
    ],
    shut,
    0.014,
  )
  side.rect(
    doorTo + 0.06,
    windows[0]![2] - 0.16,
    doorTo + 0.24,
    windows[0]![2] - 0.12,
    FINISHES.chrome,
    0.01,
  )
  for (const y of axles)
    if (Math.abs(y - arch[0]) < 0.1 || Math.abs(y - arch[1]) < 0.1)
      side.disc(y, wheel, wheel * 1.27, gap)
  if (kind === 'truck' || kind === 'minitruck') {
    const from = kind === 'truck' ? 1.92 : 0.26
    const floor = kind === 'truck' ? 1.12 : 0.72
    const wall = kind === 'truck' ? 0.95 : 0.36
    // Wooden or pressed-steel side boards between painted posts
    side.rect(
      -length / 2,
      floor,
      from,
      floor + wall,
      kind === 'truck' ? wood : { color: '#dedede', paint: 1, gloss: 0.5 },
    )
    const boards = kind === 'truck' ? 5 : 3
    for (let i = 0; i <= boards; i++) {
      const z = floor + (wall * i) / boards
      side.line(
        [
          [-length / 2, z],
          [from, z],
        ],
        i % boards ? { color: '#3b2b1c', gloss: 0.1 } : { color: '#ffffff', paint: 1, gloss: 0.5 },
        i % boards ? 0.02 : 0.09,
      )
    }
    for (let y = -length / 2; y <= from; y += kind === 'truck' ? 0.93 : 0.65)
      side.line(
        [
          [y, floor],
          [y, floor + wall],
        ],
        { color: '#e8e8e8', paint: 1, gloss: 0.5 },
        0.08,
      )
  }

  const lampZ = bottom + (kind === 'coach' ? 0.42 : 0.36)
  const front = paint(views.front)
  front.shade(bottom - 0.1, bottom + 0.4, '#8f8b86', '#ffffff')
  front.rect(-edge + 0.1, screen[0], edge - 0.1, screen[1], plastic, 0.1)
  front.rect(-edge + 0.15, screen[0] + 0.05, edge - 0.15, screen[1] - 0.05, glass, 0.08)
  front.line(
    [
      [-0.7, screen[0] + 0.05],
      [-0.15, screen[0] + 0.4],
    ],
    gap,
    0.018,
  )
  front.line(
    [
      [0.15, screen[0] + 0.05],
      [0.7, screen[0] + 0.4],
    ],
    gap,
    0.018,
  )
  front.rect(-edge * 0.55, lampZ + 0.1, edge * 0.55, screen[0] - 0.12, gap, 0.05)
  for (let z = lampZ + 0.14; z < screen[0] - 0.14; z += 0.06)
    front.line(
      [
        [-edge * 0.5, z],
        [edge * 0.5, z],
      ],
      steel,
      0.016,
    )
  front.rect(-edge, 0, edge, bottom + 0.16, plastic)
  for (const s of [-1, 1]) {
    front.rect(
      s * edge * 0.76 - 0.15,
      lampZ - 0.03,
      s * edge * 0.76 + 0.15,
      lampZ + 0.15,
      { color: '#33383b', gloss: 0.9 },
      0.04,
    )
    front.disc(s * edge * 0.76, lampZ + 0.06, 0.075, lamp)
    front.rect(s * edge * 0.95 - 0.04, lampZ, s * edge * 0.95 + 0.04, lampZ + 0.12, amber, 0.02)
  }
  front.rect(-0.25, bottom + 0.03, 0.25, bottom + 0.14, plateYellow)
  front.text('KA 51 AB 3308', 0, bottom + 0.085, 0.07, { color: '#15171a', gloss: 0.4 })
  if (kind === 'truck') front.text('ಓಂ', 0, 2.48, 0.13, { color: '#f4d35a', gloss: 0.5 })

  const rear = paint(views.rear)
  const plateZ = bottom + 0.12
  if (kind === 'truck' || kind === 'minitruck') {
    const floor = kind === 'truck' ? 1.12 : 0.72
    const wall = kind === 'truck' ? 0.95 : 0.36
    rear.rect(-edge, floor, edge, floor + wall, { color: '#f2f2f2', paint: 1, gloss: 0.5 })
    rear.line(
      [
        [0, floor],
        [0, floor + wall],
      ],
      shut,
      0.03,
    )
    if (kind === 'truck') {
      rear.rect(-edge + 0.1, floor + 0.3, edge - 0.1, floor + 0.68, plateYellow, 0.03)
      rear.text(
        'HORN  OK  PLEASE',
        0,
        floor + 0.49,
        0.22,
        { color: '#7a1414', gloss: 0.4 },
        { maxWidth: width - 0.35 },
      )
    }
  } else {
    rear.shade(bottom - 0.1, bottom + 0.6, '#827e78', '#ffffff')
    rear.rect(
      -edge + 0.2,
      kind === 'coach' ? 1.75 : 1.36,
      edge - 0.2,
      kind === 'coach' ? 2.65 : 2.05,
      glass,
      0.08,
    )
    rear.line(
      [
        [0, bottom + 0.2],
        [0, height - 0.2],
      ],
      kind === 'van' ? shut : { color: '#ffffff', paint: 1, gloss: 0.7 },
      0.015,
    )
    if (kind === 'coach')
      for (let z = 0.95; z < 1.45; z += 0.07)
        rear.line(
          [
            [-0.8, z],
            [0.8, z],
          ],
          gap,
          0.03,
        )
  }
  rear.rect(-edge, 0, edge, bottom + 0.1, plastic)
  for (const s of [-1, 1]) {
    const x = s * (edge - 0.14)
    const z = kind === 'truck' ? 0.86 : kind === 'minitruck' ? 0.5 : bottom + 0.45
    rear.rect(x - 0.09, z, x + 0.09, z + (rear ? 0.15 : 0.3), tail, 0.02)
    rear.rect(x - 0.09, z + 0.17, x + 0.09, z + 0.24, amber, 0.02)
  }
  rear.rect(-0.25, plateZ, 0.25, plateZ + 0.11, plateYellow)
  rear.text('KA 51 AB 3308', 0, plateZ + 0.055, 0.07, { color: '#15171a', gloss: 0.4 })

  const top = paint(views.top)
  if (kind === 'van') {
    top.fill(
      [
        [1.98, -edge + 0.14],
        [1.98, edge - 0.14],
        [1.32, edge - 0.22],
        [1.32, -edge + 0.22],
      ],
      glass,
      0.06,
    )
  } else if (kind === 'minitruck') {
    top.fill(
      [
        [1.66, -edge + 0.12],
        [1.66, edge - 0.12],
        [1.3, edge - 0.16],
        [1.3, -edge + 0.16],
      ],
      glass,
      0.05,
    )
  } else if (kind === 'coach') {
    for (const y of [3.2, -3.4])
      top.rect(y - 0.4, -0.4, y + 0.4, 0.4, { color: '#c9cccb', paint: 1, gloss: 0.4 }, 0.06)
    top.rect(-1.6, -0.85, 1.3, 0.85, { color: '#d4d6d5', paint: 1, gloss: 0.4 }, 0.1)
    for (const y of [-0.9, 0.5]) top.disc(y, 0, 0.36, plastic)
  }
}

export function paintWheel(wheel: Painter, look: 'alloy' | 'steel') {
  if (look === 'alloy') {
    wheel.disc(0, 0, 0.5, FINISHES.gap)
    wheel.disc(0, 0, 0.47, { color: '#8f959a', gloss: 0.7 })
    wheel.disc(0, 0, 0.42, FINISHES.gap)
    for (let i = 0; i < 5; i++) {
      const angle = (i / 5) * Math.PI * 2 + 0.3
      const at = (r: number, a: number): [number, number] => [
        Math.cos(angle + a) * r,
        Math.sin(angle + a) * r,
      ]
      wheel.fill([at(0.1, -0.6), at(0.45, -0.2), at(0.45, 0.2), at(0.1, 0.6)], FINISHES.alloy)
    }
    wheel.disc(0, 0, 0.1, { color: '#74797d', gloss: 0.6 })
    return
  }
  wheel.disc(0, 0, 0.5, { color: '#5d6063', gloss: 0.4 })
  wheel.disc(0, 0, 0.4, { color: '#8b8e90', gloss: 0.45 })
  wheel.disc(0, 0, 0.3, { color: '#55585a', gloss: 0.35 })
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2
    wheel.disc(Math.cos(angle) * 0.35, Math.sin(angle) * 0.35, 0.035, FINISHES.gap)
  }
  wheel.disc(0, 0, 0.14, { color: '#9a9c9d', gloss: 0.5 })
}

export function buildVehicleGeometry(kind: VehicleKind, detail: Detail): THREE.BufferGeometry {
  switch (kind) {
    case 'hatchback':
    case 'sedan':
    case 'suv':
      return buildCar(kind, detail)
    case 'auto':
      return buildAuto(detail)
    case 'motorcycle':
    case 'scooter':
      return buildTwoWheeler(kind, detail)
    default:
      return buildHauler(kind, detail)
  }
}

export function paintVehicleAtlas(): AtlasTextures {
  return paintAtlas(ATLAS_SIZE, ATLAS_SIZE, (contexts) => {
    paintSwatches(contexts)
    const paint = (view: View) => createPainter(contexts, view)
    paintCar('hatchback', paint, false)
    paintCar('sedan', paint, true)
    paintCar('suv', paint, false)
    paintAuto(paint)
    for (const kind of ['minitruck', 'van', 'truck', 'coach'] as const) paintHauler(kind, paint)
    paintWheel(paint(WHEEL_ALLOY), 'alloy')
    paintWheel(paint(WHEEL_STEEL), 'steel')
  })
}
