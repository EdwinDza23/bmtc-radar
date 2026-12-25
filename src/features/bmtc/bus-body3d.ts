import * as THREE from 'three'
import type { ServiceType } from '../../vehicleMarkers.ts'
import {
  createPainter,
  FINISHES,
  paintAtlas,
  paintSwatches,
  swatch,
  type AtlasTextures,
  type Finish,
  type Painter,
  type View,
} from '../city/vehicles/vehicle-paint.ts'
import {
  buildShell,
  createPartBuilder,
  type Outline,
  type PaintAt,
} from '../city/vehicles/vehicle-shell.ts'
import { addWheel, box, paintWheel, rod } from '../city/vehicles/vehicle-types.ts'

/** A 12 m city bus with its doors on the left, the kerb side in India. */
export const BUS_SHAPE = {
  length: 12,
  width: 2.55,
  height: 3.22,
  axles: [3.55, -2.95],
  wheel: 0.5,
  lamps: { x: 0.92, z: 0.82 },
  /** Route boards: front, rear and above the front door. */
  boards: [
    { at: [0, 5.985, 2.86], facing: Math.PI },
    { at: [0, -5.99, 2.86], facing: 0 },
    { at: [-1.268, 2.75, 2.83], facing: -Math.PI / 2 },
  ],
} as const satisfies {
  boards: readonly { at: readonly [number, number, number]; facing: number }[]
  [key: string]: unknown
}

const EDGE = BUS_SHAPE.width / 2
const DOORS = [4.72, 0.1] as const
const BAYS = [3.32, 1.98, -0.55, -1.89, -3.23, -4.57] as const
const BELT = 1.42
const WINDOW_TOP = 2.58

const BODY: Outline = [
  [5.9, 0.3],
  [5.98, 0.48],
  [6, 1.1],
  [5.98, 2],
  [5.93, 2.7],
  [5.86, 2.98],
  [5.68, 3.13],
  [5.35, 3.2],
  [4.4, 3.22],
  [-4.9, 3.22],
  [-5.6, 3.18],
  [-5.86, 3.04],
  [-5.95, 2.76],
  [-6, 1.9],
  [-6, 0.9],
  [-5.98, 0.48],
  [-5.9, 0.3],
]

const SCALE = 112
const ATLAS = 2048
const HEIGHT = 1536
const GAP = 6
const place = (x: number, y: number, u0: number, u1: number, v1: number, v0 = 0): View => ({
  x,
  y,
  u0,
  v0,
  width: Math.ceil((u1 - u0) * SCALE),
  height: Math.ceil((v1 - v0) * SCALE),
})
const TALL = Math.ceil(3.3 * SCALE) + GAP
const LONG = Math.ceil(12.1 * SCALE) + GAP
const VIEWS = {
  left: place(0, 40, -6.05, 6.05, 3.3),
  right: place(0, 40 + TALL, -6.05, 6.05, 3.3),
  top: place(0, 40 + 2 * TALL, -6.05, 6.05, 1.32, -1.32),
  front: place(LONG, 40, -1.32, 1.32, 3.3),
  rear: place(LONG, 40 + TALL, -1.32, 1.32, 3.3),
  wheel: place(LONG, 40 + 2 * TALL, -0.5, 0.5, 0.5, -0.5),
}

/** The bus has its own atlas, so its plain colours come from the same corner at this atlas's size. */
const uvIn = (view: View, u: number, v: number): readonly [number, number] => {
  const px = Math.max(1, Math.min(view.width - 1, (u - view.u0) * SCALE))
  const py = Math.max(1, Math.min(view.height - 1, view.height - (v - view.v0) * SCALE))
  return [(view.x + px) / ATLAS, (view.y + py) / HEIGHT]
}
const plain =
  (name: Parameters<typeof swatch>[0]): PaintAt =>
  () => {
    const [u, v] = swatch(name)
    return [u, (v * ATLAS) / HEIGHT]
  }

const viewed: PaintAt = (at, face) => {
  // Whoever looks at the left side sees the front on their left
  if (face.x < -0.62) return uvIn(VIEWS.left, -at.y, at.z)
  if (face.x > 0.62) return uvIn(VIEWS.right, at.y, at.z)
  if (face.y > 0.6) return uvIn(VIEWS.front, -at.x, at.z)
  if (face.y < -0.6) return uvIn(VIEWS.rear, at.x, at.z)
  return uvIn(VIEWS.top, at.y, at.x)
}

export function buildBusGeometry(): THREE.BufferGeometry {
  const parts = createPartBuilder()
  const { axles, wheel, width } = BUS_SHAPE
  parts.add(
    buildShell(
      {
        outline: BODY,
        bottom: 0.3,
        half: (_, z) =>
          EDGE - 0.05 * Math.max(0, (z - 1.35) / 1.9) ** 1.4 - 0.02 * Math.max(0, 0.6 - z),
        nose: 0.16,
        tail: 0.06,
        round: 0.17,
      },
      0,
    ),
    viewed,
    { arches: { front: axles[0], rear: axles[1], radius: wheel * 1.2, z: wheel } },
  )
  parts.add(box(width - 0.7, 11, 0.36, 0, 0, 0.5), plain('gap'))
  for (const [i, y] of axles.entries()) {
    const tread = i === 0 ? 0.28 : 0.5
    for (const side of [-1, 1]) {
      const x = side * (EDGE - tread / 2 - 0.05)
      addWheel(
        parts,
        { x, y, radius: wheel, width: tread, steered: i === 0, steel: true },
        0,
        (u, v) => uvIn(VIEWS.wheel, u, v),
        plain('rubber'),
      )
    }
  }
  // Roof: air-conditioning pod, hatches and rain rails
  parts.add(box(1.5, 2.7, 0.2, 0, -0.7, 3.3), plain('white'))
  for (const y of [-1.35, -0.05]) {
    const fan = new THREE.CylinderGeometry(0.42, 0.42, 0.03, 18).rotateX(Math.PI / 2)
    parts.add(fan.translate(0, y, 3.41), plain('plastic'))
  }
  for (const y of [3.3, -4.2]) parts.add(box(0.7, 0.7, 0.07, 0, y, 3.24), plain('steel'))
  for (const side of [-1, 1]) {
    parts.add(box(0.03, 10.6, 0.03, side * 1.16, -0.1, 3.16), plain('steel'))
    // Mirrors hang from arms ahead of the windscreen
    parts.add(
      rod([side * 1.16, 5.86, 2.72], [side * 1.36, 6.2, 2.66], 0.02, 0.02, 1),
      plain('plastic'),
    )
    parts.add(
      rod([side * 1.36, 6.2, 2.66], [side * 1.37, 6.2, 2.4], 0.02, 0.02, 1),
      plain('plastic'),
    )
    parts.add(box(0.2, 0.07, 0.42, side * 1.37, 6.2, 2.22), plain('plastic'))
    parts.add(box(0.17, 0.01, 0.38, side * 1.37, 6.16, 2.22), plain('chrome'))
  }
  for (const side of [-1, 1]) {
    parts.add(
      rod([side * 0.95, 6.02, 1.28], [side * 0.28, 6.02, 1.82], 0.012, 0.01, 2),
      plain('gap'),
    )
  }
  parts.add(box(2.1, 0.06, 0.4, 0, 5.94, 2.86), plain('gap'))
  parts.add(box(2.1, 0.06, 0.4, 0, -5.95, 2.86), plain('gap'))
  parts.add(box(0.03, 2.1, 0.4, -1.243, 2.75, 2.83), plain('gap'))
  return parts.build()
}

type Livery = {
  /** Below the windows, between them, and the roof. */
  body: string
  pillars: string
  roof: string
  stripe: string
  accent: string
  /** Fixed tinted glazing of the air-conditioned services. */
  sealed: boolean
  lettering: string
  name: string
}

/** The app's service colours, laid out like the city's buses. */
const LIVERIES: Record<ServiceType, Livery> = {
  ordinary: {
    body: '#1b57a0',
    pillars: '#e6e9ea',
    roof: '#e2e6e8',
    stripe: '#eef1f2',
    accent: '#7fb2dc',
    sealed: false,
    lettering: '#ffffff',
    name: 'BMTC',
  },
  vajra: {
    body: '#a91f29',
    pillars: '#171a1d',
    roof: '#d9dcde',
    stripe: '#e2e2de',
    accent: '#d8a93c',
    sealed: true,
    lettering: '#ffffff',
    name: 'VAJRA',
  },
  airport: {
    body: '#4d3a8c',
    pillars: '#171a1d',
    roof: '#dddee3',
    stripe: '#e5b83a',
    accent: '#8d7cc4',
    sealed: true,
    lettering: '#ffffff',
    name: 'VAYU VAJRA',
  },
  electric: {
    body: '#12785a',
    pillars: '#171a1d',
    roof: '#e4ebe7',
    stripe: '#e8f1ec',
    accent: '#7cc7a4',
    sealed: true,
    lettering: '#ffffff',
    name: 'BMTC ELECTRIC',
  },
  ksrtc: {
    body: '#b03125',
    pillars: '#e8e6e0',
    roof: '#dcdcda',
    stripe: '#f0eee8',
    accent: '#e0b14a',
    sealed: false,
    lettering: '#ffffff',
    name: 'KSRTC',
  },
}

function paintSide(side: Painter, livery: Livery, isLeft: boolean) {
  // `along` runs forward, which is to the left on the drawing of the left side
  const u = (along: number) => (isLeft ? -along : along)
  const rect = (a: number, z0: number, b: number, z1: number, finish: Finish, round = 0) =>
    side.rect(Math.min(u(a), u(b)), z0, Math.max(u(a), u(b)), z1, finish, round)
  const { gap, plastic, alloy, chrome } = FINISHES
  const glass = FINISHES.cabin
  const coat = (color: string): Finish => ({ color, gloss: 0.7 })
  const seam: Finish = { color: '#20252a', gloss: 0.3 }

  rect(-6.1, 0, 6.1, BELT - 0.06, coat(livery.body))
  rect(-6.1, BELT - 0.06, 6.1, 2.68, coat(livery.pillars))
  rect(-6.1, 2.66, 6.1, 3.4, coat(livery.roof))
  rect(-6.1, 1.2, 6.1, 1.31, coat(livery.stripe))
  rect(-6.1, 1.14, 6.1, 1.165, coat(livery.accent))
  // Swoosh towards the rear
  side.fill(
    [
      [u(-6.1), 0.3],
      [u(-3.6), 0.3],
      [u(-4.6), 1.14],
      [u(-6.1), 1.14],
    ],
    coat(livery.stripe),
  )
  side.fill(
    [
      [u(-6.1), 0.3],
      [u(-4.1), 0.3],
      [u(-5.1), 1.14],
      [u(-6.1), 1.14],
    ],
    coat(livery.accent),
  )

  if (livery.sealed)
    rect(-5.7, BELT, 5.7, WINDOW_TOP + 0.03, { color: '#0c1012', gloss: 0.95 }, 0.08)
  const bays: (readonly [number, number])[] = BAYS.map((from) => [from, from - 1.24])
  if (!isLeft) bays.push([4.55, 3.42], [0.64, -0.45])
  for (const [from, to] of bays) {
    rect(from, BELT, to, WINDOW_TOP, livery.sealed ? gap : alloy, 0.05)
    rect(from - 0.03, BELT + 0.03, to + 0.03, WINDOW_TOP - 0.03, glass, 0.03)
    // Seat backs and heads behind the glass
    for (const seat of [0.3, 0.92]) {
      rect(
        from - seat - 0.17,
        BELT + 0.03,
        from - seat + 0.17,
        BELT + 0.42,
        { color: '#1b2a3b', gloss: 0.9, light: 0.25 },
        0.05,
      )
      if (Math.abs(Math.sin((from + seat) * 53)) > 0.42) {
        side.disc(u(from - seat - 0.05), BELT + 0.53, 0.1, { color: '#17120f', gloss: 0.9 })
      }
    }
    if (!livery.sealed) {
      const middle = (from + to) / 2
      rect(middle - 0.02, BELT, middle + 0.02, WINDOW_TOP, alloy)
      rect(from, 2.24, to, 2.27, alloy)
      for (const z of [1.62, 1.78])
        rect(from - 0.03, z, to + 0.03, z + 0.018, { color: '#8a9095', gloss: 0.6 })
    }
  }
  if (isLeft) {
    for (const door of DOORS) {
      rect(door - 0.64, 0.4, door + 0.64, 2.6, plastic, 0.05)
      for (const leaf of [-0.3, 0.3]) {
        rect(door + leaf - 0.27, 0.5, door + leaf + 0.27, 2.52, alloy, 0.05)
        rect(door + leaf - 0.23, 0.56, door + leaf + 0.23, 2.46, glass, 0.04)
        rect(door + leaf - 0.27, 1.3, door + leaf + 0.27, 1.36, alloy)
      }
      rect(door - 0.014, 0.42, door + 0.014, 2.58, gap)
      rect(door - 0.6, 0.32, door + 0.6, 0.4, { color: '#d8a520', gloss: 0.3 })
    }
  } else {
    // The driver's own window and door
    rect(5.62, 1.3, 4.72, 2.5, plastic, 0.07)
    rect(5.57, 1.35, 4.77, 2.45, glass, 0.05)
  }
  // Body panels, hatches and vents
  for (let along = -5.4; along < 5.6; along += 1.34) {
    const overDoor = isLeft && DOORS.some((door) => Math.abs(door - along) < 0.72)
    if (!overDoor)
      side.line(
        [
          [u(along), 0.34],
          [u(along), 1.12],
        ],
        seam,
        0.01,
      )
  }
  side.line(
    [
      [u(-5.9), 0.62],
      [u(5.9), 0.62],
    ],
    { ...seam, color: '#2b3138' },
    0.008,
  )
  for (let z = 0.72; z < 1.05; z += 0.055) rect(-4.98, z, -4.25, z + 0.028, gap)
  rect(1.9, 0.72, 2.5, 1.05, { color: '#d5d8d9', gloss: 0.6 }, 0.02)
  rect(1.93, 0.75, 2.47, 1.02, coat(livery.body), 0.02)
  for (const along of [5.55, 2.0, -1.5, -5.6])
    rect(along - 0.05, 0.52, along + 0.05, 0.57, FINISHES.amber)

  const lettering: Finish = { color: livery.lettering, gloss: 0.6 }
  const middle = isLeft ? -1.32 : 0.6
  side.text('ಬಿ.ಎಂ.ಟಿ.ಸಿ', u(middle), 0.99, 0.2, lettering, { maxWidth: 1.6 })
  side.text(livery.name, u(middle), 0.77, 0.17, lettering, { weight: 800, maxWidth: 1.7 })
  side.text('KA-57 F-1482', u(isLeft ? 2.2 : 4.6), 0.5, 0.09, lettering)
  for (const axle of BUS_SHAPE.axles) side.disc(u(axle), BUS_SHAPE.wheel, 0.66, gap)
  rect(-6.1, 0, 6.1, 0.34, plastic)
  rect(-5.8, WINDOW_TOP + 0.12, 5.8, WINDOW_TOP + 0.135, chrome)
  // Dirt thrown up by the wheels
  side.shade(0.25, 1.1, '#a59c90', '#ffffff')
  side.shade(2.7, 3.25, '#ffffff', '#e9e7e2')
}

function paintFront(front: Painter, livery: Livery) {
  const { gap, plastic, chrome, lamp, amber, plateYellow } = FINISHES
  const coat = (color: string): Finish => ({ color, gloss: 0.72 })
  front.rect(-1.4, 0, 1.4, 1.36, coat(livery.body))
  front.rect(-1.4, 1.2, 1.4, 1.27, coat(livery.stripe))
  front.rect(-1.4, 1.3, 1.4, 3.4, coat(livery.roof))
  front.rect(-1.22, 1.3, 1.22, 3.08, { color: '#0d1012', gloss: 0.9 }, 0.14)
  front.rect(-1.15, 1.36, 1.15, 2.62, FINISHES.cabin, 0.1)
  front.rect(-0.02, 1.36, 0.02, 2.62, gap)
  // The driver sits on the right, seen on the left from ahead
  front.rect(-0.86, 1.36, -0.42, 1.86, { color: '#27303a', gloss: 0.92, light: 0.25 }, 0.1)
  front.disc(-0.64, 1.97, 0.11, { color: '#2a1c14', gloss: 0.92 })
  front.rect(-0.95, 1.36, 0.95, 1.44, { color: '#191d20', gloss: 0.8 }, 0.02)
  for (const s of [-1, 1]) {
    front.rect(s * 0.92 - 0.26, 0.7, s * 0.92 + 0.26, 0.96, { color: '#20262a', gloss: 0.92 }, 0.08)
    front.disc(s * 0.84, 0.83, 0.085, lamp)
    front.disc(s * 1.03, 0.83, 0.07, lamp)
    front.rect(s * 1.17 - 0.05, 0.73, s * 1.17 + 0.05, 0.93, amber, 0.03)
  }
  for (let z = 0.74; z < 0.97; z += 0.05) front.rect(-0.5, z, 0.5, z + 0.022, gap)
  front.text('ಬಿ.ಎಂ.ಟಿ.ಸಿ', 0, 1.1, 0.14, { color: livery.lettering, gloss: 0.6 })
  front.rect(-1.4, 0, 1.4, 0.6, plastic)
  for (const s of [-1, 1]) front.disc(s * 0.86, 0.47, 0.055, lamp)
  front.rect(-1.25, 0.62, 1.25, 0.64, chrome)
  front.rect(-0.27, 0.42, 0.27, 0.55, plateYellow, 0.01)
  front.text('KA 57 F 1482', 0, 0.485, 0.085, { color: '#15171a', gloss: 0.4 })
  front.shade(0.3, 0.8, '#b3ada3', '#ffffff')
}

function paintRear(rear: Painter, livery: Livery) {
  const { gap, plastic, tail, amber, plateYellow } = FINISHES
  const coat = (color: string): Finish => ({ color, gloss: 0.68 })
  rear.rect(-1.4, 0, 1.4, 1.62, coat(livery.body))
  rear.rect(-1.4, 1.62, 1.4, 3.4, coat(livery.roof))
  rear.rect(-1.4, 1.5, 1.4, 1.56, coat(livery.stripe))
  rear.rect(-1.08, 1.7, 1.08, 2.56, gap, 0.1)
  rear.rect(-1.03, 1.75, 1.03, 2.51, FINISHES.cabin, 0.08)
  rear.rect(-0.86, 0.62, 0.86, 1.42, { color: '#1b1f23', gloss: 0.5 }, 0.04)
  for (let z = 0.68; z < 1.38; z += 0.068) rear.rect(-0.8, z, 0.8, z + 0.03, gap)
  for (const s of [-1, 1]) {
    rear.rect(s * 1.08 - 0.1, 0.78, s * 1.08 + 0.1, 1.16, tail, 0.03)
    rear.rect(s * 1.08 - 0.1, 1.18, s * 1.08 + 0.1, 1.32, amber, 0.03)
    rear.rect(s * 1.0 - 0.09, 2.68, s * 1.0 + 0.09, 2.73, tail, 0.01)
    rear.rect(s * 0.7 - 0.1, 0.42, s * 0.7 + 0.1, 0.47, tail)
  }
  rear.rect(-1.4, 0, 1.4, 0.54, plastic)
  rear.rect(-0.27, 0.4, 0.27, 0.52, plateYellow, 0.01)
  rear.text('KA 57 F 1482', 0, 0.46, 0.085, { color: '#15171a', gloss: 0.4 })
  rear.shade(0.3, 1.5, '#8f887d', '#ffffff')
}

/** Paints one service's livery on every side of the bus. */
export function paintBus(service: ServiceType): AtlasTextures {
  const livery = LIVERIES[service]
  return paintAtlas(ATLAS, HEIGHT, (contexts) => {
    paintSwatches(contexts)
    const on = (view: View) => createPainter(contexts, view, SCALE)
    paintSide(on(VIEWS.left), livery, true)
    paintSide(on(VIEWS.right), livery, false)
    paintFront(on(VIEWS.front), livery)
    paintRear(on(VIEWS.rear), livery)
    const top = on(VIEWS.top)
    top.rect(-6.1, -1.4, 6.1, 1.4, { color: livery.roof, gloss: 0.45 })
    for (let y = -5.4; y < 5.6; y += 1.34)
      top.line(
        [
          [y, -1.2],
          [y, 1.2],
        ],
        { color: '#aeb2b3', gloss: 0.35 },
        0.02,
      )
    paintWheel(on(VIEWS.wheel), 'steel')
  })
}
