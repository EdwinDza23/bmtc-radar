import * as THREE from 'three'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import { dampScalar } from '../../core/tracking.ts'
import type { TrackElevationSampler } from '../metro/metro-elevation.ts'
import type { TrackFrameSampler } from '../metro/metro-environment3d.ts'
import {
  CHRISTMAS_SLEIGH_ALTITUDE_METERS,
  CHRISTMAS_SLEIGH_GAP_SEC,
  CHRISTMAS_SLEIGH_PASS_END_METERS,
  CHRISTMAS_SLEIGH_PASS_SEC,
  CHRISTMAS_SLEIGH_PASS_START_METERS,
  CHRISTMAS_SLEIGH_PORTRAIT_SHIFT_METERS,
  CHRISTMAS_SLEIGH_REDUCED_AHEAD_METERS,
  CHRISTMAS_SLEIGH_SCALE,
  CHRISTMAS_SLEIGH_TRAIL_COMPACT_PARTICLES,
  CHRISTMAS_SLEIGH_TRAIL_PARTICLES,
} from './christmas-config.ts'
import {
  createFestiveLightBuilder,
  createFestiveLightMaterial,
  createFestiveLightMesh,
  createFestiveRandom,
  createFestiveSolidBuilder,
  createFestiveSolidMaterial,
  createRodGeometry,
  type FestiveFrameUniforms,
} from './christmas-festive-materials.ts'

/** A rendered metro leg: the sleigh and station lights follow the same track geometry as trains. */
export type FestiveLeg = {
  group: THREE.Group
  anchor: { x: number; y: number }
  metres: number
  frameSampler?: TrackFrameSampler
  elevSampler?: TrackElevationSampler
  stationCenters: readonly number[]
}

export type FestiveFrameOrigin = { x: number; y: number }

/** Focused train in frame-local metres. */
export type FestiveFocus = { x: number; y: number; bearing: number }

const FLIGHT_KNOT_SPACING_METERS = 30
const LEG_CAPTURE_RADIUS_METERS = 60
const JUMP_METERS = 90

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export type SleighFlightPath = {
  curve: THREE.CatmullRomCurve3
  totalLength: number
  /** Position at a track distance; continues straight past either end of the line. */
  positionAt: (distMeters: number, target: THREE.Vector3) => THREE.Vector3
}

/**
 * Smooth flight spline above one corridor in leg-local metres. Knots follow the track centerline
 * with a gentle weave that stays well inside the building-free corridor.
 */
export function buildSleighFlightPath(
  sampler: TrackFrameSampler,
  elevSampler: TrackElevationSampler,
): SleighFlightPath {
  const totalLength = sampler.totalLength
  const segments = Math.max(3, Math.round(totalLength / FLIGHT_KNOT_SPACING_METERS))
  const knots: THREE.Vector3[] = []
  for (let i = 0; i <= segments; i++) {
    const d = (totalLength * i) / segments
    const frame = sampler.sampleAt(d)
    const weave = 4.5 * Math.sin(d / 46)
    const railZ = Math.max(0, elevSampler.sampleAt(d).metroZ)
    knots.push(
      new THREE.Vector3(
        frame.x + frame.nx * weave,
        frame.y + frame.ny * weave,
        railZ + CHRISTMAS_SLEIGH_ALTITUDE_METERS + 1.3 * Math.sin(d / 33),
      ),
    )
  }
  const curve = new THREE.CatmullRomCurve3(knots, false, 'catmullrom', 0.5)
  const endA = new THREE.Vector3()
  const endB = new THREE.Vector3()

  const positionAt = (distMeters: number, target: THREE.Vector3): THREE.Vector3 => {
    const clamped = Math.max(0, Math.min(totalLength, distMeters))
    curve.getPoint(totalLength > 0 ? clamped / totalLength : 0, target)
    const overshoot = distMeters - clamped
    if (overshoot !== 0) {
      const atEnd = overshoot > 0
      curve.getPoint(atEnd ? 1 - 1 / segments : 0, endA)
      curve.getPoint(atEnd ? 1 : 1 / segments, endB)
      const span = Math.max(0.001, Math.hypot(endB.x - endA.x, endB.y - endA.y))
      target.x += ((endB.x - endA.x) / span) * overshoot
      target.y += ((endB.y - endA.y) / span) * overshoot
    }
    return target
  }

  return { curve, totalLength, positionAt }
}

export type SleighPassSample = {
  /** Metres ahead of the focused train. */
  ahead: number
  /** Extra height for the swoop in and the climb out. */
  climb: number
  opacity: number
}

/**
 * One flypast for `phase` in 0..1. The sleigh always gains on the train, slowing alongside it, so
 * it never flies backwards; it enters behind the camera and leaves by climbing away.
 */
export function sampleSleighPass(phase: number): SleighPassSample {
  const p = Math.max(0, Math.min(1, phase))
  const eased = p + (0.65 * Math.sin(2 * Math.PI * p)) / (2 * Math.PI)
  const range = CHRISTMAS_SLEIGH_PASS_END_METERS - CHRISTMAS_SLEIGH_PASS_START_METERS
  const ahead = CHRISTMAS_SLEIGH_PASS_START_METERS + range * eased
  return {
    ahead,
    climb:
      20 * (1 - smoothstep(CHRISTMAS_SLEIGH_PASS_START_METERS, -15, ahead)) +
      34 * smoothstep(140, CHRISTMAS_SLEIGH_PASS_END_METERS, ahead),
    opacity:
      smoothstep(
        CHRISTMAS_SLEIGH_PASS_START_METERS,
        CHRISTMAS_SLEIGH_PASS_START_METERS + 35,
        ahead,
      ) *
      (1 -
        smoothstep(
          CHRISTMAS_SLEIGH_PASS_END_METERS - 55,
          CHRISTMAS_SLEIGH_PASS_END_METERS - 4,
          ahead,
        )),
  }
}

function buildSleighBodyGeometry(tracker: ThreeResourceTracker): THREE.BufferGeometry {
  const solids = createFestiveSolidBuilder()
  const red = 0xb3161b
  const gold = 0xe5b13a

  // Hull: a side profile in (y, z) extruded across x
  const hullPoints: [number, number][] = [
    [-1.35, 1.62],
    [-1.58, 1.0],
    [-1.3, 0.5],
    [-0.6, 0.38],
    [0.85, 0.4],
    [1.35, 0.66],
    [1.62, 1.2],
    [1.42, 1.22],
    [1.08, 0.86],
    [0.42, 0.8],
    [0.1, 1.02],
    [-0.68, 1.06],
    [-0.98, 1.66],
  ]
  const toCross = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(0, 0, 1),
    new THREE.Vector3(1, 0, 0),
  )
  const hull = new THREE.ExtrudeGeometry(
    new THREE.Shape(hullPoints.map(([y, z]) => new THREE.Vector2(y, z))),
    { depth: 1.24, bevelEnabled: false },
  )
  hull.translate(0, 0, -0.62)
  hull.applyMatrix4(toCross)
  solids.add(hull, red)

  for (const side of [-1, 1]) {
    const trim = hullPoints.slice(6).concat([hullPoints[0]!])
    for (let i = 1; i < trim.length; i++) {
      const [y0, z0] = trim[i - 1]!
      const [y1, z1] = trim[i]!
      solids.add(
        createRodGeometry([side * 0.63, y0, z0], [side * 0.63, y1, z1], 0.05, 0.05, 4),
        gold,
        { glow: 0.2 },
      )
    }
    const runner = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.56, -1.75, 0.1),
      new THREE.Vector3(side * 0.56, -1.2, 0.03),
      new THREE.Vector3(side * 0.56, 0.9, 0.03),
      new THREE.Vector3(side * 0.56, 1.75, 0.2),
      new THREE.Vector3(side * 0.56, 2.1, 0.62),
      new THREE.Vector3(side * 0.56, 1.86, 0.92),
    ])
    solids.add(new THREE.TubeGeometry(runner, 16, 0.05, 5), gold, { glow: 0.2 })
    for (const y of [-0.95, 0, 0.85]) {
      solids.add(createRodGeometry([side * 0.56, y, 0.04], [side * 0.5, y, 0.46], 0.035), gold)
    }
    // Reins run along the outside of the team
    solids.add(
      createRodGeometry([side * 0.26, 0.55, 1.32], [side * 0.68, 3.4, 1.28], 0.022, 0.022, 3),
      0x5a3a20,
    )
    solids.add(
      createRodGeometry([side * 0.68, 3.4, 1.28], [side * 0.68, 7.2, 1.28], 0.022, 0.022, 3),
      0x5a3a20,
    )
    solids.add(
      createRodGeometry([side * 0.68, 7.2, 1.28], [side * 0.2, 9.0, 1.28], 0.022, 0.022, 3),
      0x5a3a20,
    )
  }

  const ball = (
    x: number,
    y: number,
    z: number,
    rx: number,
    ry: number,
    rz: number,
    color: number,
  ) => {
    const sphere = new THREE.SphereGeometry(1, 9, 7)
    sphere.scale(rx, ry, rz)
    sphere.translate(x, y, z)
    solids.add(sphere, color)
  }

  // Santa
  ball(0, -0.08, 1.42, 0.38, 0.34, 0.46, 0xd4202a)
  const belt = new THREE.CylinderGeometry(0.39, 0.39, 0.09, 12)
  belt.rotateX(Math.PI / 2)
  belt.translate(0, -0.08, 1.33)
  solids.add(belt, 0x1d1a18)
  ball(0, -0.02, 1.98, 0.19, 0.19, 0.21, 0xeab38f)
  ball(0, 0.1, 1.84, 0.18, 0.13, 0.2, 0xf8f8f5)
  const brim = new THREE.CylinderGeometry(0.22, 0.22, 0.08, 10)
  brim.rotateX(Math.PI / 2)
  brim.translate(0, -0.03, 2.1)
  solids.add(brim, 0xf8f8f5)
  solids.add(createRodGeometry([0, -0.03, 2.13], [0, -0.3, 2.44], 0.19, 0.02, 9), 0xd4202a)
  ball(0, -0.33, 2.45, 0.075, 0.075, 0.075, 0xf8f8f5)
  for (const side of [-1, 1]) {
    solids.add(
      createRodGeometry([side * 0.33, -0.05, 1.62], [side * 0.25, 0.48, 1.34], 0.1),
      0xd4202a,
    )
    ball(side * 0.25, 0.54, 1.32, 0.1, 0.1, 0.1, 0xf8f8f5)
  }

  // Sack and presents behind the seat
  ball(0, -0.98, 1.72, 0.52, 0.42, 0.52, 0x7a4a26)
  const present = (x: number, y: number, z: number, size: number, box: number, ribbon: number) => {
    const cube = new THREE.BoxGeometry(size, size, size)
    cube.translate(x, y, z)
    solids.add(cube, box)
    const band = new THREE.BoxGeometry(size * 1.04, size * 0.2, size * 1.04)
    band.translate(x, y, z)
    solids.add(band, ribbon, { glow: 0.15 })
  }
  present(-0.3, -0.92, 2.2, 0.34, 0x1f8a4c, 0xffd45e)
  present(0.26, -1.04, 2.24, 0.3, 0x2f6fd0, 0xffffff)
  present(0.02, -0.74, 2.28, 0.24, 0xe9e4da, 0xd4202a)

  return solids.build(tracker)
}

/** One reindeer facing +Y with hooves at z = 0. Legs are tagged for the GPU gallop. */
function buildReindeerGeometry(tracker: ThreeResourceTracker): THREE.BufferGeometry {
  const solids = createFestiveSolidBuilder({ legs: true })
  const coat = 0x8a5a34
  const dark = 0x5b3a22
  const cream = 0xe8d9bd

  const body = new THREE.CapsuleGeometry(0.27, 0.8, 3, 9)
  body.scale(0.92, 1, 1.08)
  body.translate(0, 0, 1.12)
  solids.add(body, coat)
  solids.add(createRodGeometry([0, 0.5, 1.22], [0, 0.82, 1.68], 0.17, 0.11, 7), coat)
  const chest = new THREE.SphereGeometry(0.2, 7, 5)
  chest.translate(0, 0.52, 1.16)
  solids.add(chest, cream)
  solids.add(createRodGeometry([0, 0.74, 1.76], [0, 1.2, 1.62], 0.14, 0.075, 7), coat)
  const nose = new THREE.SphereGeometry(0.065, 6, 5)
  nose.translate(0, 1.22, 1.62)
  solids.add(nose, 0x2a1a12)
  const tail = new THREE.SphereGeometry(0.1, 6, 5)
  tail.translate(0, -0.7, 1.26)
  solids.add(tail, cream)
  const harness = new THREE.CylinderGeometry(0.31, 0.31, 0.1, 10, 1)
  harness.translate(0, 0.22, 1.12)
  solids.add(harness, 0xc21f26, { glow: 0.1 })

  for (const side of [-1, 1]) {
    solids.add(
      createRodGeometry([side * 0.08, 0.74, 1.84], [side * 0.24, 0.66, 1.9], 0.05, 0.02, 4),
      coat,
    )
    const base: [number, number, number] = [side * 0.07, 0.78, 1.86]
    const mid: [number, number, number] = [side * 0.27, 0.62, 2.16]
    solids.add(createRodGeometry(base, mid, 0.034, 0.028, 4), cream)
    solids.add(createRodGeometry(mid, [side * 0.24, 0.74, 2.5], 0.028, 0.014, 4), cream)
    solids.add(createRodGeometry(mid, [side * 0.42, 0.5, 2.4], 0.026, 0.014, 4), cream)
    solids.add(
      createRodGeometry([side * 0.16, 0.71, 2.0], [side * 0.18, 0.92, 2.18], 0.024, 0.012, 4),
      cream,
    )
    for (const hipY of [-0.42, 0.42]) {
      // Diagonal pairs swing together
      const leg = [hipY, side * hipY > 0 ? 0 : Math.PI] as const
      const x = side * 0.15
      solids.add(createRodGeometry([x, hipY, 1.0], [x, hipY, 0.1], 0.075, 0.042, 5), coat, { leg })
      solids.add(createRodGeometry([x, hipY, 0.1], [x, hipY, 0], 0.05, 0.055, 5), dark, { leg })
    }
  }
  return solids.build(tracker)
}

/** Team positions relative to the sleigh; the last one is Rudolph. */
export const SLEIGH_TEAM_LAYOUT: readonly (readonly [number, number])[] = [
  [-0.45, 3.3],
  [0.45, 3.3],
  [-0.45, 5.2],
  [0.45, 5.2],
  [-0.45, 7.1],
  [0.45, 7.1],
  [0, 9.0],
]
/** Moves the pivot to the middle of the team, so it turns around its own center. */
const TEAM_CENTER_Y = 4
const DEER_BASE_Z = 0.28

const TRAIL_VERTEX_SHADER = /* glsl */ `
  attribute vec4 aTrail; // x, z spread; age offset; seed
  uniform float uTime;
  uniform vec2 uViewport;
  uniform float uOpacity;
  varying float vAlpha;
  varying float vSeed;
  void main() {
    float age = fract(uTime * (0.24 + aTrail.w * 0.14) + aTrail.z);
    vec3 p = vec3(
      aTrail.x * (0.35 + age * 1.6),
      ${(-TEAM_CENTER_Y - 1.4).toFixed(2)} - age * 17.0,
      0.9 + aTrail.y * (0.4 + age * 1.5) - age * age * 3.2
    );
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    float focal = length(vec3(projectionMatrix[0][1], projectionMatrix[1][1], projectionMatrix[2][1]));
    float px = focal * 0.5 * uViewport.y / max(1e-6, gl_Position.w);
    gl_PointSize = clamp((0.2 + aTrail.w * 0.22) * px, 1.6, 22.0);
    float twinkle = 0.6 + 0.4 * sin(uTime * (5.0 + aTrail.w * 6.0) + aTrail.w * 40.0);
    vAlpha = uOpacity * twinkle * smoothstep(0.0, 0.06, age) * pow(1.0 - age, 1.4);
    vSeed = aTrail.w;
  }
`

const TRAIL_FRAGMENT_SHADER = /* glsl */ `
  varying float vAlpha;
  varying float vSeed;
  void main() {
    float r = length(gl_PointCoord - vec2(0.5)) * 2.0;
    if (r >= 1.0 || vAlpha < 0.01) discard;
    vec3 color = mix(vec3(1.0, 0.79, 0.36), vec3(0.93, 0.97, 1.0), step(0.55, vSeed));
    float shape = pow(1.0 - r, 1.6);
    gl_FragColor = vec4(color * shape, shape * 0.55) * vAlpha;
  }
`

export type ChristmasSleighUpdateParams = {
  timeSec: number
  dtSec: number
  frameOrigin: FestiveFrameOrigin
  frameMetres: number
  focus?: FestiveFocus
  reducedMotion: boolean
  /** False while the surface world is hidden (tunnels); the next flypast then starts afresh. */
  surfaceVisible: boolean
}

export type ChristmasSleighSystem = {
  group: THREE.Group
  update: (params: ChristmasSleighUpdateParams) => void
  dispose: () => void
  readonly state: {
    visible: boolean
    opacity: number
    aheadMeters: number
    trackDistMeters: number
    legIndex: number
    direction: 1 | -1
  }
}

export function createChristmasSleigh(options: {
  tracker: ThreeResourceTracker
  frame: FestiveFrameUniforms
  legs: readonly FestiveLeg[]
  compact: boolean
}): ChristmasSleighSystem {
  const { tracker, frame, legs, compact } = options
  const group = new THREE.Group()
  group.name = 'christmas-sleigh'
  group.rotation.order = 'ZXY'
  group.visible = false

  const gallop = { value: 0 }
  const bodyMat = createFestiveSolidMaterial(tracker, frame, { fadeable: true })
  const deerMat = createFestiveSolidMaterial(tracker, frame, { fadeable: true, gallop })
  const body = new THREE.Mesh(buildSleighBodyGeometry(tracker), bodyMat)
  body.position.y = -TEAM_CENTER_Y
  const deer = new THREE.InstancedMesh(
    buildReindeerGeometry(tracker),
    deerMat,
    SLEIGH_TEAM_LAYOUT.length,
  )
  const placement = new THREE.Matrix4()
  SLEIGH_TEAM_LAYOUT.forEach(([x, y], i) => {
    deer.setMatrixAt(i, placement.makeTranslation(x, y - TEAM_CENTER_Y, DEER_BASE_Z))
  })
  deer.computeBoundingSphere()

  const lamps = createFestiveLightBuilder()
  const [leadX, leadY] = SLEIGH_TEAM_LAYOUT[SLEIGH_TEAM_LAYOUT.length - 1]!
  lamps.add(leadX, leadY - TEAM_CENTER_Y + 1.27, DEER_BASE_Z + 1.62, 0xff2a1f, 0.13, 0.1)
  for (const side of [-1, 1]) {
    lamps.add(side * 0.5, 1.66 - TEAM_CENTER_Y, 1.26, 0xffcf70, 0.11, 0.3 + side * 0.1)
    for (let i = 0; i < 7; i++) {
      const color = [0xffc83d, 0xff3b30, 0x35c759][i % 3]!
      lamps.add(side * 0.68, -1.25 - TEAM_CENTER_Y + i * 0.4, 0.62, color, 0.045, (i * 0.37) % 1)
    }
  }
  const lampMat = createFestiveLightMaterial(tracker, frame, [500, 640])
  const lampMesh = createFestiveLightMesh(lamps.build(tracker), lampMat, 'christmas-sleigh-lamps')

  const trailCount = compact
    ? CHRISTMAS_SLEIGH_TRAIL_COMPACT_PARTICLES
    : CHRISTMAS_SLEIGH_TRAIL_PARTICLES
  const random = createFestiveRandom(2512)
  const trailData = new Float32Array(trailCount * 4)
  for (let i = 0; i < trailCount; i++) {
    trailData.set([random() * 2 - 1, random() * 2 - 1, random(), random()], i * 4)
  }
  const trailGeo = tracker.trackGeo(new THREE.BufferGeometry())
  trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(trailCount * 3), 3))
  trailGeo.setAttribute('aTrail', new THREE.BufferAttribute(trailData, 4))
  const trailOpacity = { value: 0 }
  const trail = new THREE.Points(
    trailGeo,
    tracker.trackMat(
      new THREE.ShaderMaterial({
        name: 'christmas-sleigh-trail',
        vertexShader: TRAIL_VERTEX_SHADER,
        fragmentShader: TRAIL_FRAGMENT_SHADER,
        transparent: true,
        premultipliedAlpha: true,
        depthWrite: false,
        uniforms: { uTime: frame.uTime, uViewport: frame.uViewport, uOpacity: trailOpacity },
      }),
    ),
  )
  trail.name = 'christmas-sleigh-trail'
  trail.frustumCulled = false
  trail.renderOrder = 24
  group.add(body, deer, lampMesh, trail)

  const paths = new Map<number, SleighFlightPath>()
  const pathFor = (index: number): SleighFlightPath => {
    let path = paths.get(index)
    if (!path) {
      const leg = legs[index]!
      path = buildSleighFlightPath(leg.frameSampler!, leg.elevSampler!)
      paths.set(index, path)
    }
    return path
  }

  let legIndex = -1
  let direction: 1 | -1 = 1
  let focusDist = 0
  let elapsed = 0
  let ahead = CHRISTMAS_SLEIGH_PASS_START_METERS
  let trackDist = 0
  let climb = 0
  let presence = 1
  let retiring = false
  let speed = 14
  let pitch = 0
  let bank = 0
  let settled = false
  let framingShift = 0
  let disposed = false
  const position = new THREE.Vector3()
  const nose = new THREE.Vector3()
  const further = new THREE.Vector3()

  const projectOnLeg = (index: number, params: ChristmasSleighUpdateParams) => {
    const leg = legs[index]
    if (!leg?.frameSampler || !leg.elevSampler || leg.frameSampler.totalLength < 60)
      return undefined
    const focus = params.focus!
    const toLeg = params.frameMetres / leg.metres
    const x = focus.x * toLeg + (params.frameOrigin.x - leg.anchor.x) / leg.metres
    const y = focus.y * toLeg + (leg.anchor.y - params.frameOrigin.y) / leg.metres
    return leg.frameSampler.projectPoint(x, y)
  }

  const findLeg = (params: ChristmasSleighUpdateParams) => {
    let best = -1
    let bestSq = LEG_CAPTURE_RADIUS_METERS ** 2
    let bestDist = 0
    for (let i = 0; i < legs.length; i++) {
      const hit = projectOnLeg(i, params)
      if (hit && hit.distSq < bestSq) {
        best = i
        bestSq = hit.distSq
        bestDist = hit.distMeters
      }
    }
    return { index: best, distMeters: bestDist }
  }

  const startPass = (atLeg: number, atDist: number, atDirection: 1 | -1) => {
    legIndex = atLeg
    focusDist = atDist
    direction = atDirection
    elapsed = 0
    presence = 1
    retiring = false
    settled = false
  }

  const hide = () => {
    group.visible = false
    legIndex = -1
    retiring = false
  }

  return {
    group,
    get state() {
      return {
        visible: group.visible,
        opacity: bodyMat.opacity,
        aheadMeters: ahead,
        trackDistMeters: trackDist,
        legIndex,
        direction,
      }
    },
    update(params) {
      if (disposed) return
      const { dtSec, reducedMotion, focus } = params
      if (!focus || !params.surfaceVisible) {
        hide()
        return
      }

      // Follow the leg the focused train is on; search the others only when it leaves this one.
      let hit = legIndex >= 0 ? projectOnLeg(legIndex, params) : undefined
      let nextLeg = legIndex
      if (!hit || hit.distSq > 30 * 30) {
        const found = findLeg(params)
        if (found.index < 0) {
          hide()
          return
        }
        nextLeg = found.index
        hit = { distMeters: found.distMeters, distSq: 0 }
      }
      const heading = legs[nextLeg]!.frameSampler!.sampleAt(hit.distMeters)
      const rad = (focus.bearing * Math.PI) / 180
      const nextDirection = Math.sin(rad) * heading.dx + Math.cos(rad) * heading.dy >= 0 ? 1 : -1

      if (legIndex < 0) {
        startPass(nextLeg, hit.distMeters, nextDirection)
      } else if (
        nextLeg !== legIndex ||
        nextDirection !== direction ||
        Math.abs(hit.distMeters - focusDist) > JUMP_METERS
      ) {
        // The train reversed or the view moved elsewhere: finish flying on, then start again there.
        retiring = true
      } else if (!retiring) {
        focusDist = hit.distMeters
      }

      let opacity: number
      if (retiring) {
        presence = reducedMotion ? 0 : Math.max(0, presence - dtSec / 0.6)
        trackDist += direction * speed * dtSec
        opacity = bodyMat.opacity > 0 ? Math.min(bodyMat.opacity, presence) : 0
        if (presence <= 0 || !group.visible) {
          startPass(nextLeg, hit.distMeters, nextDirection)
          group.visible = false
          bodyMat.opacity = 0
          return
        }
      } else {
        const portrait = frame.uViewport.value.x < frame.uViewport.value.y * 0.9
        // Only re-frame while unseen, so rotating a phone never makes the sleigh jump
        if (!group.visible) framingShift = portrait ? CHRISTMAS_SLEIGH_PORTRAIT_SHIFT_METERS : 0
        let nextAhead: number
        if (reducedMotion) {
          nextAhead = CHRISTMAS_SLEIGH_REDUCED_AHEAD_METERS + framingShift
          climb = 0
          opacity = 1
        } else {
          elapsed = (elapsed + dtSec) % (CHRISTMAS_SLEIGH_PASS_SEC + CHRISTMAS_SLEIGH_GAP_SEC)
          const pass = sampleSleighPass(elapsed / CHRISTMAS_SLEIGH_PASS_SEC)
          nextAhead = pass.ahead + framingShift
          climb = pass.climb
          opacity = pass.opacity
        }
        const nextDist = focusDist + direction * nextAhead
        if (settled && nextAhead >= ahead && dtSec > 0) {
          speed = Math.max(3, Math.min(60, Math.abs(nextDist - trackDist) / dtSec))
        }
        ahead = nextAhead
        trackDist = nextDist
      }

      bodyMat.opacity = opacity
      deerMat.opacity = opacity
      lampMat.uniforms.uOpacity.value = opacity
      trail.visible = !reducedMotion
      trailOpacity.value = opacity
      group.visible = opacity > 0.01
      if (!group.visible) {
        settled = false
        return
      }

      const leg = legs[legIndex]!
      const path = pathFor(legIndex)
      path.positionAt(trackDist, position)
      path.positionAt(trackDist + direction * 5, nose)
      path.positionAt(trackDist + direction * 22, further)
      const dx = nose.x - position.x
      const dy = nose.y - position.y
      const run = Math.max(0.001, Math.hypot(dx, dy))
      const yaw = Math.atan2(-dx, dy)

      let targetPitch = 0
      let targetBank = 0
      if (!reducedMotion) {
        const gain = sampleSleighPass((elapsed + 0.1) / CHRISTMAS_SLEIGH_PASS_SEC)
        const climbRate = retiring ? 0 : (gain.climb - climb) / 0.1
        targetPitch = Math.atan2(nose.z - position.z, run) + Math.atan2(climbRate, speed)
        const turn = Math.atan2(
          dx * (further.y - nose.y) - dy * (further.x - nose.x),
          dx * (further.x - nose.x) + dy * (further.y - nose.y),
        )
        targetBank = Math.max(-0.38, Math.min(0.38, -turn * 1.7))
      }
      targetPitch = Math.max(-0.42, Math.min(0.42, targetPitch))
      pitch = settled ? dampScalar(pitch, targetPitch, 4, dtSec) : targetPitch
      bank = settled ? dampScalar(bank, targetBank, 3, dtSec) : targetBank
      settled = true
      if (!reducedMotion) gallop.value = (gallop.value + dtSec * 8.5) % (Math.PI * 2)

      const toFrame = leg.metres / params.frameMetres
      group.position.set(
        (leg.anchor.x - params.frameOrigin.x) / params.frameMetres + position.x * toFrame,
        (params.frameOrigin.y - leg.anchor.y) / params.frameMetres + position.y * toFrame,
        (position.z + climb) * toFrame,
      )
      group.scale.setScalar(CHRISTMAS_SLEIGH_SCALE * toFrame)
      group.rotation.set(pitch, bank, yaw)
    },
    dispose() {
      if (disposed) return
      disposed = true
      group.removeFromParent()
      group.clear()
      deer.dispose()
      paths.clear()
    },
  }
}
