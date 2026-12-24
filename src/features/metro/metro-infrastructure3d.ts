import * as THREE from 'three'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import {
  createAvenueTreeCanopyGeometry,
  createTreeTrunkGeometry,
  type TrackFrameSample,
  type TrackFrameSampler,
} from './metro-environment3d.ts'
import type { ElevationSample, TrackElevationSampler } from './metro-elevation.ts'
import { METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS } from './metro-track-geometry.ts'

export type InfrastructureMaterials = {
  roadGround: THREE.MeshStandardMaterial
  roadFlyover: THREE.MeshStandardMaterial
  roadMedianCurb: THREE.MeshStandardMaterial
  barrier: THREE.MeshStandardMaterial
  railBar: THREE.MeshStandardMaterial
  concreteDeck: THREE.MeshStandardMaterial
  concreteGirder: THREE.MeshStandardMaterial
  concretePier: THREE.MeshStandardMaterial
  pierCapAccent: THREE.MeshStandardMaterial
  parapet: THREE.MeshStandardMaterial
  pole: THREE.MeshStandardMaterial
  lampGlow: THREE.MeshStandardMaterial
  underShadow: THREE.MeshBasicMaterial
  avenueCanopy: THREE.MeshStandardMaterial
  avenueTrunk: THREE.MeshStandardMaterial
  gantrySign: THREE.MeshStandardMaterial
}

export function createConcreteSurfaceTexture(): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([210, 214, 218, 255]), 1, 1, THREE.RGBAFormat)
    tex.needsUpdate = true
    return tex
  }
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#e7eaed'
    ctx.fillRect(0, 0, 256, 256)

    // Subtle aggregate speckling & formwork grain
    let s = 0x51a7b3c1
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0
      return s / 4294967296
    }
    for (let i = 0; i < 950; i++) {
      const x = rand() * 256
      const y = rand() * 256
      const sz = 1 + rand() * 2.2
      ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.14)' : 'rgba(90,100,110,0.11)'
      ctx.fillRect(x, y, sz, sz)
    }

    // Precast segmental box-girder joint lines
    ctx.fillStyle = 'rgba(72, 82, 92, 0.16)'
    for (const y of [0, 64, 128, 192]) {
      ctx.fillRect(0, y, 256, 2)
    }
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)'
    for (const y of [2, 66, 130, 194]) {
      ctx.fillRect(0, y, 256, 1)
    }
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 4
  return tex
}

export function createRoadSurfaceTexture(options: {
  lanesPerSide: number
  isDark: boolean
  hasCenterMedianMark: boolean
}): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([55, 62, 70, 255]), 1, 1, THREE.RGBAFormat)
    tex.needsUpdate = true
    return tex
  }
  const { lanesPerSide, isDark, hasCenterMedianMark } = options
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (ctx) {
    // Base asphalt with subtle aggregate grain
    ctx.fillStyle = isDark ? '#1e2730' : '#3d454e'
    ctx.fillRect(0, 0, 256, 256)

    // Subtle longitudinal wear bands
    ctx.fillStyle = isDark ? 'rgba(12, 17, 23, 0.28)' : 'rgba(25, 30, 36, 0.16)'
    const half = 128
    const laneCount = Math.max(1, lanesPerSide)
    const laneW = (half - 14) / laneCount
    for (let side of [-1, 1]) {
      for (let l = 0; l < laneCount; l++) {
        const cx = half + side * (10 + (l + 0.5) * laneW)
        ctx.fillRect(cx - laneW * 0.26, 0, laneW * 0.52, 256)
      }
    }

    // Outer shoulder white solid lines
    ctx.fillStyle = isDark ? '#9aa7b4' : '#e6ebf0'
    ctx.fillRect(10, 0, 4, 256)
    ctx.fillRect(242, 0, 4, 256)

    // Center yellow edge lines flanking median
    if (hasCenterMedianMark) {
      ctx.fillStyle = isDark ? '#b8942e' : '#eab938'
      ctx.fillRect(118, 0, 3, 256)
      ctx.fillRect(135, 0, 3, 256)
    }

    // Dashed white lane dividers
    ctx.fillStyle = isDark ? '#b2bec9' : '#f2f5f7'
    for (let l = 1; l < laneCount; l++) {
      const lx = Math.round(half - 10 - l * laneW)
      const rx = Math.round(half + 10 + l * laneW)
      for (const y of [16, 144]) {
        ctx.fillRect(lx - 2, y, 4, 68)
        ctx.fillRect(rx - 2, y, 4, 68)
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 4
  return tex
}

export function createInfrastructureMaterials(
  tracker: ThreeResourceTracker,
  initialMode: RideLightingMode,
): {
  materials: InfrastructureMaterials
  applyLighting: (mode: RideLightingMode) => void
} {
  const isDark = initialMode === 'night'
  // Share one 256×256 road texture between ground arterial and elevated flyover materials
  const roadTex = tracker.trackTex(
    createRoadSurfaceTexture({ lanesPerSide: 2, isDark: false, hasCenterMedianMark: true }),
  )
  const concreteTex = tracker.trackTex(createConcreteSurfaceTexture())

  const materials: InfrastructureMaterials = {
    roadGround: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: roadTex,
        color: isDark ? 0x62707d : 0xd5dbe0,
        roughness: 0.92,
        metalness: 0.04,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    ),
    roadFlyover: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: roadTex,
        color: isDark ? 0x707e8c : 0xe4e8ec,
        roughness: 0.88,
        metalness: 0.05,
      }),
    ),
    roadMedianCurb: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: concreteTex,
        color: isDark ? 0x4b5763 : 0xbec5cc,
        roughness: 0.86,
      }),
    ),
    barrier: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: concreteTex,
        color: isDark ? 0x576674 : 0xdbe0e5,
        roughness: 0.82,
      }),
    ),
    railBar: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? 0x8695a3 : 0x5c6873,
        metalness: 0.62,
        roughness: 0.36,
      }),
    ),
    concreteDeck: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: concreteTex,
        color: isDark ? 0x465664 : 0xd2d7dc,
        roughness: 0.84,
      }),
    ),
    concreteGirder: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: concreteTex,
        color: isDark ? 0x364451 : 0xb8c0c7,
        roughness: 0.88,
      }),
    ),
    concretePier: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: concreteTex,
        color: isDark ? 0x42515f : 0xc7cdd3,
        roughness: 0.85,
      }),
    ),
    pierCapAccent: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? 0x5a4c45 : 0xcf8458,
        roughness: 0.78,
      }),
    ),
    parapet: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: concreteTex,
        color: isDark ? 0x546574 : 0xe2e6ea,
        roughness: 0.76,
      }),
    ),
    pole: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? 0x2c3844 : 0x626f7b,
        metalness: 0.5,
        roughness: 0.48,
      }),
    ),
    lampGlow: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xfff2d2,
        emissive: 0xffd27a,
        emissiveIntensity: isDark ? 1.85 : initialMode === 'sunset' ? 1.15 : 0.1,
      }),
    ),
    underShadow: tracker.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x09111a,
        transparent: true,
        opacity: isDark ? 0.12 : initialMode === 'sunset' ? 0.18 : 0.22,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
    ),
    avenueCanopy: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? 0x1e3829 : 0x467e48,
        roughness: 0.88,
        flatShading: true,
      }),
    ),
    avenueTrunk: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? 0x2d2620 : 0x5c4a3a,
        roughness: 0.92,
      }),
    ),
    gantrySign: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? 0x164a36 : 0x167a4c,
        emissive: isDark ? 0x0a261c : 0x000000,
        roughness: 0.55,
      }),
    ),
  }

  const applyLighting = (mode: RideLightingMode) => {
    if (mode === 'day') {
      materials.roadGround.color.setHex(0xd5dbe0)
      materials.roadFlyover.color.setHex(0xe4e8ec)
      materials.roadMedianCurb.color.setHex(0xbec5cc)
      materials.barrier.color.setHex(0xdbe0e5)
      materials.railBar.color.setHex(0x5c6873)
      materials.concreteDeck.color.setHex(0xd2d7dc)
      materials.concreteGirder.color.setHex(0xb8c0c7)
      materials.concretePier.color.setHex(0xc7cdd3)
      materials.pierCapAccent.color.setHex(0xcf8458)
      materials.parapet.color.setHex(0xe2e6ea)
      materials.pole.color.setHex(0x626f7b)
      materials.lampGlow.emissiveIntensity = 0.08
      materials.underShadow.opacity = 0.22
      materials.avenueCanopy.color.setHex(0x467e48)
      materials.avenueTrunk.color.setHex(0x5c4a3a)
      materials.gantrySign.color.setHex(0x167a4c)
      materials.gantrySign.emissive.setHex(0x000000)
    } else if (mode === 'sunset') {
      materials.roadGround.color.setHex(0xb8b2b8)
      materials.roadFlyover.color.setHex(0xc9c3c7)
      materials.roadMedianCurb.color.setHex(0xa39da4)
      materials.barrier.color.setHex(0xc4bec4)
      materials.railBar.color.setHex(0x7c8590)
      materials.concreteDeck.color.setHex(0xbcb8be)
      materials.concreteGirder.color.setHex(0xa19da6)
      materials.concretePier.color.setHex(0xb0acb4)
      materials.pierCapAccent.color.setHex(0xbe7a58)
      materials.parapet.color.setHex(0xcfc8ce)
      materials.pole.color.setHex(0x525762)
      materials.lampGlow.emissiveIntensity = 1.15
      materials.underShadow.opacity = 0.18
      materials.avenueCanopy.color.setHex(0x375f39)
      materials.avenueTrunk.color.setHex(0x493b30)
      materials.gantrySign.color.setHex(0x186c45)
      materials.gantrySign.emissive.setHex(0x072014)
    } else {
      materials.roadGround.color.setHex(0x5e6b78)
      materials.roadFlyover.color.setHex(0x6a7886)
      materials.roadMedianCurb.color.setHex(0x45525e)
      materials.barrier.color.setHex(0x536270)
      materials.railBar.color.setHex(0x8a99a8)
      materials.concreteDeck.color.setHex(0x42515f)
      materials.concreteGirder.color.setHex(0x33404c)
      materials.concretePier.color.setHex(0x404e5c)
      materials.pierCapAccent.color.setHex(0x6c5144)
      materials.parapet.color.setHex(0x546574)
      materials.pole.color.setHex(0x2a3540)
      materials.lampGlow.emissiveIntensity = 1.9
      materials.underShadow.opacity = 0.11
      materials.avenueCanopy.color.setHex(0x1e3829)
      materials.avenueTrunk.color.setHex(0x2d2620)
      materials.gantrySign.color.setHex(0x164a36)
      materials.gantrySign.emissive.setHex(0x0c3422)
    }
  }

  return { materials, applyLighting }
}

/**
 * Samples a track polyline adaptively — keeping dense spacing on curves, ramps, and
 * elevation knots while coalescing collinear constant-grade points to reduce vertex memory.
 */
export function sampleInfrastructureFrames(
  sampler: TrackFrameSampler,
  elevSampler: TrackElevationSampler,
  stepMeters = 10,
): { frame: TrackFrameSample; elev: ElevationSample }[] {
  const total = sampler.totalLength
  const distSet = new Set<number>([0, total])
  for (let d = stepMeters; d < total; d += stepMeters) {
    distSet.add(d)
  }
  for (const knot of elevSampler.knots) {
    if (knot.distMeters > 0 && knot.distMeters < total) {
      distSet.add(knot.distMeters)
    }
  }
  const sorted = [...distSet].sort((a, b) => a - b)
  const raw = sorted.map((d) => ({
    frame: sampler.sampleAt(d),
    elev: elevSampler.sampleAt(d),
  }))
  if (raw.length <= 2) return raw

  // Adaptive simplification: merge collinear constant-grade samples up to 4× stepMeters
  const maxSpan = stepMeters * 4
  const kept: typeof raw = [raw[0]!]
  for (let i = 1; i < raw.length - 1; i++) {
    const prev = kept[kept.length - 1]!
    const curr = raw[i]!
    const next = raw[i + 1]!
    const span = next.frame.distMeters - prev.frame.distMeters
    let dAngle = curr.frame.angle - prev.frame.angle
    while (dAngle > Math.PI) dAngle -= Math.PI * 2
    while (dAngle < -Math.PI) dAngle += Math.PI * 2
    let dAngleNext = next.frame.angle - curr.frame.angle
    while (dAngleNext > Math.PI) dAngleNext -= Math.PI * 2
    while (dAngleNext < -Math.PI) dAngleNext += Math.PI * 2
    const dzMetro = Math.abs(curr.elev.metroZ - prev.elev.metroZ) + Math.abs(next.elev.metroZ - curr.elev.metroZ)
    const prevFly = prev.elev.roadFlyoverZ ?? -1
    const currFly = curr.elev.roadFlyoverZ ?? -1
    const nextFly = next.elev.roadFlyoverZ ?? -1
    const dzFly = Math.abs(currFly - prevFly) + Math.abs(nextFly - currFly)
    const structChanged =
      curr.elev.structure !== prev.elev.structure ||
      next.elev.structure !== curr.elev.structure ||
      (prevFly > 0) !== (currFly > 0) ||
      (currFly > 0) !== (nextFly > 0)

    if (
      span <= maxSpan &&
      !structChanged &&
      Math.abs(dAngle) < 0.025 &&
      Math.abs(dAngleNext) < 0.025 &&
      dzMetro < 0.06 &&
      dzFly < 0.06
    ) {
      continue
    }
    kept.push(curr)
  }
  kept.push(raw[raw.length - 1]!)
  return kept
}

/**
 * Builds a variable-Z textured or untextured ribbon along sampled track frames.
 */
export function buildVariableZRibbon(
  samples: readonly { frame: TrackFrameSample; z: number }[],
  leftOffset: number,
  rightOffset: number,
  uvRepeatMeters = 14,
): THREE.BufferGeometry | null {
  if (samples.length < 2) return null
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const d0 = samples[0]!.frame.distMeters
  for (let i = 0; i < samples.length; i++) {
    const { frame, z } = samples[i]!
    const lx = frame.x + frame.nx * leftOffset
    const ly = frame.y + frame.ny * leftOffset
    const rx = frame.x + frame.nx * rightOffset
    const ry = frame.y + frame.ny * rightOffset

    positions.push(lx, ly, z, rx, ry, z)
    normals.push(0, 0, 1, 0, 0, 1)
    const v = (frame.distMeters - d0) / uvRepeatMeters
    uvs.push(0, v, 1, v)

    if (i > 0) {
      const base = (i - 1) * 2
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2)
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  geo.computeBoundingSphere()
  return geo
}

/**
 * Builds a variable-Z tapered concrete box-girder spine (supports both metro U/box girders
 * and winged road flyover superstructures).
 */
export function buildVariableZBoxGirder(
  samples: readonly { frame: TrackFrameSample; zTop: number; zBot: number }[],
  topHalfW: number,
  botHalfW: number,
): THREE.BufferGeometry | null {
  if (samples.length < 2) return null
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const pushQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    nx: number,
    ny: number,
    nz: number,
    v0: number,
    v1: number,
  ) => {
    const base = positions.length / 3
    positions.push(...a, ...b, ...c, ...d)
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz)
    uvs.push(0, v0, 1, v0, 1, v1, 0, v1)
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }

  const dStart = samples[0]!.frame.distMeters
  for (let i = 0; i < samples.length - 1; i++) {
    const s0 = samples[i]!
    const s1 = samples[i + 1]!
    const f0 = s0.frame
    const f1 = s1.frame
    if (s0.zTop - s0.zBot < 0.08 && s1.zTop - s1.zBot < 0.08) continue

    const v0 = (f0.distMeters - dStart) / 10
    const v1 = (f1.distMeters - dStart) / 10

    const t0L: [number, number, number] = [f0.x - f0.nx * topHalfW, f0.y - f0.ny * topHalfW, s0.zTop]
    const t0R: [number, number, number] = [f0.x + f0.nx * topHalfW, f0.y + f0.ny * topHalfW, s0.zTop]
    const t1L: [number, number, number] = [f1.x - f1.nx * topHalfW, f1.y - f1.ny * topHalfW, s1.zTop]
    const t1R: [number, number, number] = [f1.x + f1.nx * topHalfW, f1.y + f1.ny * topHalfW, s1.zTop]

    const b0L: [number, number, number] = [f0.x - f0.nx * botHalfW, f0.y - f0.ny * botHalfW, s0.zBot]
    const b0R: [number, number, number] = [f0.x + f0.nx * botHalfW, f0.y + f0.ny * botHalfW, s0.zBot]
    const b1L: [number, number, number] = [f1.x - f1.nx * botHalfW, f1.y - f1.ny * botHalfW, s1.zBot]
    const b1R: [number, number, number] = [f1.x + f1.nx * botHalfW, f1.y + f1.ny * botHalfW, s1.zBot]

    pushQuad(b0L, t0L, t1L, b1L, -f0.nx * 0.84, -f0.ny * 0.84, -0.54, v0, v1)
    pushQuad(t0R, b0R, b1R, t1R, f0.nx * 0.84, f0.ny * 0.84, -0.54, v0, v1)
    pushQuad(b0R, b0L, b1L, b1R, 0, 0, -1, v0, v1)
  }

  if (indices.length === 0) return null
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  geo.computeBoundingSphere()
  return geo
}

/**
 * Builds a variable-Z continuous concrete parapet / crash barrier / median curb wall.
 */
export function buildVariableZWall(
  samples: readonly { frame: TrackFrameSample; zBase: number }[],
  lateralOffset: number,
  halfThick: number,
  height: number,
): THREE.BufferGeometry | null {
  if (samples.length < 2) return null
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const pushQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    nx: number,
    ny: number,
    nz: number,
    v0: number,
    v1: number,
  ) => {
    const base = positions.length / 3
    positions.push(...a, ...b, ...c, ...d)
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz)
    uvs.push(0, v0, 1, v0, 1, v1, 0, v1)
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }

  const offL = lateralOffset - halfThick
  const offR = lateralOffset + halfThick
  const dStart = samples[0]!.frame.distMeters

  for (let i = 0; i < samples.length - 1; i++) {
    const s0 = samples[i]!
    const s1 = samples[i + 1]!
    const f0 = s0.frame
    const f1 = s1.frame
    const v0 = (f0.distMeters - dStart) / 10
    const v1 = (f1.distMeters - dStart) / 10

    const b0L: [number, number, number] = [f0.x + f0.nx * offL, f0.y + f0.ny * offL, s0.zBase]
    const b0R: [number, number, number] = [f0.x + f0.nx * offR, f0.y + f0.ny * offR, s0.zBase]
    const t0L: [number, number, number] = [b0L[0], b0L[1], s0.zBase + height]
    const t0R: [number, number, number] = [b0R[0], b0R[1], s0.zBase + height]

    const b1L: [number, number, number] = [f1.x + f1.nx * offL, f1.y + f1.ny * offL, s1.zBase]
    const b1R: [number, number, number] = [f1.x + f1.nx * offR, f1.y + f1.ny * offR, s1.zBase]
    const t1L: [number, number, number] = [b1L[0], b1L[1], s1.zBase + height]
    const t1R: [number, number, number] = [b1R[0], b1R[1], s1.zBase + height]

    // Top cap
    pushQuad(t0L, t0R, t1R, t1L, 0, 0, 1, v0, v1)
    // Left face
    pushQuad(b0L, t0L, t1L, b1L, -f0.nx, -f0.ny, 0, v0, v1)
    // Right face
    pushQuad(t0R, b0R, b1R, t1R, f0.nx, f0.ny, 0, v0, v1)
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  geo.computeBoundingSphere()
  return geo
}

/**
 * Builds a chamfered concrete column geometry of unit height (1.0m centered on z=0)
 * for non-uniform vertical scaling via InstancedMesh matrices.
 */
function createChamferedColumnGeo(widthX: number, depthY: number): THREE.BufferGeometry {
  const hw = widthX * 0.5
  const hd = depthY * 0.5
  const ch = Math.min(hw, hd) * 0.34
  const shape = new THREE.Shape()
  shape.moveTo(-hw + ch, -hd)
  shape.lineTo(hw - ch, -hd)
  shape.lineTo(hw, -hd + ch)
  shape.lineTo(hw, hd - ch)
  shape.lineTo(hw - ch, hd)
  shape.lineTo(-hw + ch, hd)
  shape.lineTo(-hw, hd - ch)
  shape.lineTo(-hw, -hd + ch)
  shape.closePath()

  const geo = new THREE.ExtrudeGeometry(shape, { depth: 1.0, bevelEnabled: false })
  geo.translate(0, 0, -0.5)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

/**
 * Builds a flared concrete hammerhead pier cap with haunched underside shoulders
 * (origin at bottom center z=0, rising to heightH).
 */
function createHammerheadCapGeo(
  topWidthX: number,
  botWidthX: number,
  depthY: number,
  heightH: number,
): THREE.BufferGeometry {
  const shape = new THREE.Shape()
  const hTop = topWidthX * 0.5
  const hBot = botWidthX * 0.5
  const haunchH = heightH * 0.55

  // Profile in X-Z plane, then extruded along Y and rotated so Z is vertical
  shape.moveTo(-hBot, 0)
  shape.lineTo(hBot, 0)
  shape.lineTo(hTop, haunchH)
  shape.lineTo(hTop, heightH)
  shape.lineTo(-hTop, heightH)
  shape.lineTo(-hTop, haunchH)
  shape.closePath()

  const geo = new THREE.ExtrudeGeometry(shape, { depth: depthY, bevelEnabled: false })
  geo.translate(0, 0, -depthY * 0.5)
  geo.rotateX(Math.PI / 2)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

export type SharedPierGeometries = {
  plinthStd: THREE.BufferGeometry
  plinthDouble: THREE.BufferGeometry
  colStd: THREE.BufferGeometry
  colLower: THREE.BufferGeometry
  colUpper: THREE.BufferGeometry
  capMetro: THREE.BufferGeometry
  capRoadWing: THREE.BufferGeometry
  capAccentCollar: THREE.BufferGeometry
  flyoverPoleMast: THREE.BufferGeometry
  flyoverPoleArm: THREE.BufferGeometry
  flyoverPoleHead: THREE.BufferGeometry
  avenueCanopy: THREE.BufferGeometry
  avenueTrunk: THREE.BufferGeometry
  gantryPost: THREE.BufferGeometry
  gantryBeam: THREE.BufferGeometry
  gantryPanel: THREE.BufferGeometry
}

export function createSharedPierGeometries(tracker: ThreeResourceTracker): SharedPierGeometries {
  const flyoverPoleMast = tracker.trackGeo(new THREE.CylinderGeometry(0.07, 0.11, 5.2, 8))
  flyoverPoleMast.rotateX(Math.PI / 2)
  const gantryPost = tracker.trackGeo(new THREE.CylinderGeometry(0.14, 0.18, 4.6, 8))
  gantryPost.rotateX(Math.PI / 2)

  return {
    plinthStd: tracker.trackGeo(createChamferedColumnGeo(2.55, 2.15)),
    plinthDouble: tracker.trackGeo(createChamferedColumnGeo(3.1, 2.55)),
    colStd: tracker.trackGeo(createChamferedColumnGeo(1.72, 1.38)),
    colLower: tracker.trackGeo(createChamferedColumnGeo(2.3, 1.78)),
    colUpper: tracker.trackGeo(createChamferedColumnGeo(1.72, 1.36)),
    capMetro: tracker.trackGeo(createHammerheadCapGeo(8.4, 2.4, 1.56, 0.96)),
    capRoadWing: tracker.trackGeo(createHammerheadCapGeo(11.6, 2.5, 1.78, 1.18)),
    capAccentCollar: tracker.trackGeo(new THREE.BoxGeometry(8.52, 1.62, 0.24)),
    flyoverPoleMast,
    flyoverPoleArm: tracker.trackGeo(new THREE.BoxGeometry(1.15, 0.09, 0.09)),
    flyoverPoleHead: tracker.trackGeo(new THREE.BoxGeometry(0.42, 0.22, 0.09)),
    avenueCanopy: tracker.trackGeo(createAvenueTreeCanopyGeometry()),
    avenueTrunk: tracker.trackGeo(createTreeTrunkGeometry()),
    gantryPost,
    gantryBeam: tracker.trackGeo(new THREE.BoxGeometry(1.0, 0.26, 0.28)),
    gantryPanel: tracker.trackGeo(new THREE.BoxGeometry(4.2, 0.12, 1.15)),
  }
}

/**
 * Splits a sampled frame sequence into contiguous spans matching a predicate.
 */
function splitSpans<T>(
  items: readonly T[],
  pred: (item: T) => boolean,
): T[][] {
  const spans: T[][] = []
  let current: T[] = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    if (pred(item)) {
      current.push(item)
    } else if (current.length > 0) {
      if (current.length >= 2) spans.push(current)
      current = []
    }
  }
  if (current.length >= 2) spans.push(current)
  return spans
}

/**
 * Builds ground-level arterial roads, elevated 4-lane road flyovers, elevated metro viaducts,
 * underground portal troughs, and connected single/double-decker pier assemblies for one corridor.
 */
export function buildCorridorInfrastructure(params: {
  group: THREE.Group
  tracker: ThreeResourceTracker
  materials: InfrastructureMaterials
  pierGeos: SharedPierGeometries
  sampler: TrackFrameSampler
  elevSampler: TrackElevationSampler
  nearAnyStation: (d: number, pad: number) => boolean
  compact: boolean
}): void {
  const {
    group,
    tracker,
    materials,
    pierGeos,
    sampler,
    elevSampler,
    nearAnyStation,
    compact,
  } = params

  const samples = sampleInfrastructureFrames(sampler, elevSampler, compact ? 12 : 9)
  if (samples.length < 2) return

  // 1. Ground-level arterial road + raised median beneath elevated & double-decker spans
  const groundSpans = splitSpans(samples, (s) => s.elev.metroZ > 1.8)
  for (const span of groundSpans) {
    const maxRoadW = span.reduce((m, s) => Math.max(m, s.elev.roadWidthMeters), 16)
    const hasFlyover = span.some(
      (s) => s.elev.roadFlyoverZ !== undefined && s.elev.roadFlyoverZ > 2.0,
    )
    const groundHalfW = hasFlyover ? Math.max(13.2, maxRoadW * 0.78) : Math.max(9.2, maxRoadW * 0.6)
    const roadRibbon = buildVariableZRibbon(
      span.map((s) => ({ frame: s.frame, z: 0.035 })),
      -groundHalfW,
      groundHalfW,
      16,
    )
    if (roadRibbon) group.add(new THREE.Mesh(tracker.trackGeo(roadRibbon), materials.roadGround))

    const medianCurb = buildVariableZWall(
      span.map((s) => ({ frame: s.frame, zBase: 0.035 })),
      0,
      1.18,
      0.24,
    )
    if (medianCurb) group.add(new THREE.Mesh(tracker.trackGeo(medianCurb), materials.roadMedianCurb))

    for (const side of [-1, 1]) {
      const outerCurb = buildVariableZWall(
        span.map((s) => ({ frame: s.frame, zBase: 0.02 })),
        side * (groundHalfW + 0.35),
        0.35,
        0.14,
      )
      if (outerCurb) group.add(new THREE.Mesh(tracker.trackGeo(outerCurb), materials.barrier))
    }

    // Soft under-deck shadow band cast onto ground arterial road
    const groundShadowHalfW = hasFlyover ? Math.max(7.2, maxRoadW * 0.44) : 4.55
    const groundShadowRibbon = buildVariableZRibbon(
      span.map((s) => ({ frame: s.frame, z: 0.044 })),
      -groundShadowHalfW,
      groundShadowHalfW,
      16,
    )
    if (groundShadowRibbon) {
      group.add(new THREE.Mesh(tracker.trackGeo(groundShadowRibbon), materials.underShadow))
    }
  }

  // Corridor boulevard avenue trees along elevated ground arterials
  const avenueTrees: { x: number; y: number; angle: number; scale: number }[] = []
  const treeStep = compact ? 64 : 44
  for (let d = 24; d < sampler.totalLength - 24; d += treeStep) {
    if (nearAnyStation(d, 38)) continue
    const e = elevSampler.sampleAt(d)
    if (e.metroZ <= 1.8) continue
    const hasFly = e.roadFlyoverZ !== undefined && e.roadFlyoverZ > 2.0
    const groundHalfW = hasFly
      ? Math.max(13.2, e.roadWidthMeters * 0.78)
      : Math.max(9.2, e.roadWidthMeters * 0.6)
    const f = sampler.sampleAt(d)
    for (const side of [-1, 1] as const) {
      const lat = side * (groundHalfW + 2.35)
      avenueTrees.push({
        x: f.x + f.nx * lat,
        y: f.y + f.ny * lat,
        angle: ((d * 0.37 + side) % (Math.PI * 2)),
        scale: 0.78 + ((Math.round(d + side * 7) % 5) * 0.08),
      })
    }
  }
  if (avenueTrees.length > 0) {
    const dummy = new THREE.Object3D()
    const trunkInst = new THREE.InstancedMesh(
      pierGeos.avenueTrunk,
      materials.avenueTrunk,
      avenueTrees.length,
    )
    const canopyInst = new THREE.InstancedMesh(
      pierGeos.avenueCanopy,
      materials.avenueCanopy,
      avenueTrees.length,
    )
    for (let i = 0; i < avenueTrees.length; i++) {
      const t = avenueTrees[i]!
      dummy.position.set(t.x, t.y, 0)
      dummy.rotation.set(0, 0, t.angle)
      dummy.scale.setScalar(t.scale)
      dummy.updateMatrix()
      trunkInst.setMatrixAt(i, dummy.matrix)
      canopyInst.setMatrixAt(i, dummy.matrix)
    }
    trunkInst.instanceMatrix.needsUpdate = true
    canopyInst.instanceMatrix.needsUpdate = true
    trunkInst.computeBoundingSphere()
    canopyInst.computeBoundingSphere()
    group.add(trunkInst, canopyInst)
  }

  // 2. First elevated level: 4-lane road flyover + NJ crash barriers + winged box girder + lamps
  const flyoverSpans = splitSpans(
    samples,
    (s) => s.elev.roadFlyoverZ !== undefined && s.elev.roadFlyoverZ > 0.1,
  )
  const flyoverPoleSites: { x: number; y: number; z: number; side: number; angle: number }[] = []

  for (const span of flyoverSpans) {
    const avgRoadHalfW =
      span.reduce((sum, s) => sum + s.elev.roadWidthMeters, 0) / span.length * 0.5
    const deckHalfW = Math.max(7.2, avgRoadHalfW)

    // Top asphalt road deck (split cleanly around central median so texture aligns with 2+2 lanes)
    const roadDeck = buildVariableZRibbon(
      span.map((s) => ({ frame: s.frame, z: s.elev.roadFlyoverZ ?? 0.08 })),
      -deckHalfW + 0.45,
      deckHalfW - 0.45,
      16,
    )
    if (roadDeck) group.add(new THREE.Mesh(tracker.trackGeo(roadDeck), materials.roadFlyover))

    // Winged concrete box-girder soffit where flyover clears ground
    const girderGeo = buildVariableZBoxGirder(
      span.map((s) => {
        const rz = s.elev.roadFlyoverZ ?? 0.08
        const depth = rz > 2.2 ? 1.48 : Math.max(0.16, rz * 0.65)
        return {
          frame: s.frame,
          zTop: rz - 0.04,
          zBot: Math.max(0.02, rz - depth),
        }
      }),
      deckHalfW,
      Math.min(3.3, deckHalfW * 0.38),
    )
    if (girderGeo) group.add(new THREE.Mesh(tracker.trackGeo(girderGeo), materials.concreteGirder))

    // Central median barrier & outer concrete New Jersey crash barriers + steel railing
    const medianWall = buildVariableZWall(
      span.map((s) => ({ frame: s.frame, zBase: s.elev.roadFlyoverZ ?? 0.08 })),
      0,
      0.52,
      0.78,
    )
    if (medianWall) group.add(new THREE.Mesh(tracker.trackGeo(medianWall), materials.barrier))

    for (const side of [-1, 1]) {
      const njWall = buildVariableZWall(
        span.map((s) => ({ frame: s.frame, zBase: s.elev.roadFlyoverZ ?? 0.08 })),
        side * (deckHalfW - 0.24),
        0.26,
        0.72,
      )
      if (njWall) group.add(new THREE.Mesh(tracker.trackGeo(njWall), materials.barrier))

      const topRail = buildVariableZWall(
        span.map((s) => ({ frame: s.frame, zBase: (s.elev.roadFlyoverZ ?? 0.08) + 0.72 })),
        side * (deckHalfW - 0.22),
        0.05,
        0.28,
      )
      if (topRail) group.add(new THREE.Mesh(tracker.trackGeo(topRail), materials.railBar))
    }

    // Soft shadow band cast by upper 16m double-track metro viaduct onto the 8m flyover asphalt deck
    const flyoverShadowRibbon = buildVariableZRibbon(
      span.map((s) => ({ frame: s.frame, z: (s.elev.roadFlyoverZ ?? 0.08) + 0.02 })),
      -4.35,
      4.35,
      16,
    )
    if (flyoverShadowRibbon) {
      group.add(new THREE.Mesh(tracker.trackGeo(flyoverShadowRibbon), materials.underShadow))
    }

    // Collect flyover streetlamp positions on elevated flyover span
    const spanStart = span[0]!.frame.distMeters
    const spanEnd = span[span.length - 1]!.frame.distMeters
    const poleStep = compact ? 54 : 38
    for (let d = spanStart + 18; d < spanEnd - 18; d += poleStep) {
      const e = elevSampler.sampleAt(d)
      if (e.roadFlyoverZ === undefined || e.roadFlyoverZ < 2.2) continue
      const f = sampler.sampleAt(d)
      for (const side of [-1, 1] as const) {
        flyoverPoleSites.push({
          x: f.x + f.nx * side * (deckHalfW - 0.26),
          y: f.y + f.ny * side * (deckHalfW - 0.26),
          z: e.roadFlyoverZ + 0.72,
          side,
          angle: f.angle,
        })
      }
    }

    // Overhead highway directional sign gantries on elevated flyover approaches
    const gantrySites: { x: number; y: number; z: number; w: number; angle: number; nx: number; ny: number }[] = []
    for (let d = spanStart + 120; d < spanEnd - 100; d += 320) {
      if (nearAnyStation(d, 48)) continue
      const e = elevSampler.sampleAt(d)
      if (e.roadFlyoverZ === undefined || e.roadFlyoverZ < 4.5 || e.metroZ - e.roadFlyoverZ < 5.5) continue
      const f = sampler.sampleAt(d)
      gantrySites.push({
        x: f.x,
        y: f.y,
        z: e.roadFlyoverZ,
        w: deckHalfW * 2 - 0.6,
        angle: f.angle,
        nx: f.nx,
        ny: f.ny,
      })
    }
    if (gantrySites.length > 0) {
      const gDummy = new THREE.Object3D()
      const gPostInst = new THREE.InstancedMesh(
        pierGeos.gantryPost,
        materials.pole,
        gantrySites.length * 2,
      )
      const gBeamInst = new THREE.InstancedMesh(
        pierGeos.gantryBeam,
        materials.pole,
        gantrySites.length,
      )
      const gPanelInst = new THREE.InstancedMesh(
        pierGeos.gantryPanel,
        materials.gantrySign,
        gantrySites.length * 2,
      )
      for (let i = 0; i < gantrySites.length; i++) {
        const g = gantrySites[i]!
        gDummy.rotation.set(0, 0, g.angle)
        gDummy.scale.setScalar(1)
        const halfSpan = g.w * 0.5
        for (let sIdx = 0; sIdx < 2; sIdx++) {
          const side = sIdx === 0 ? -1 : 1
          gDummy.position.set(g.x + g.nx * side * halfSpan, g.y + g.ny * side * halfSpan, g.z + 2.3)
          gDummy.updateMatrix()
          gPostInst.setMatrixAt(i * 2 + sIdx, gDummy.matrix)

          gDummy.position.set(
            g.x + g.nx * side * (halfSpan * 0.52),
            g.y + g.ny * side * (halfSpan * 0.52),
            g.z + 4.45,
          )
          gDummy.updateMatrix()
          gPanelInst.setMatrixAt(i * 2 + sIdx, gDummy.matrix)
        }
        gDummy.position.set(g.x, g.y, g.z + 4.45)
        gDummy.scale.set(g.w, 1, 1)
        gDummy.updateMatrix()
        gBeamInst.setMatrixAt(i, gDummy.matrix)
      }
      for (const inst of [gPostInst, gBeamInst, gPanelInst]) {
        inst.instanceMatrix.needsUpdate = true
        inst.computeBoundingSphere()
      }
      group.add(gPostInst, gBeamInst, gPanelInst)
    }
  }

  if (flyoverPoleSites.length > 0) {
    const dummy = new THREE.Object3D()
    const mastInst = new THREE.InstancedMesh(
      pierGeos.flyoverPoleMast,
      materials.pole,
      flyoverPoleSites.length,
    )
    const armInst = new THREE.InstancedMesh(
      pierGeos.flyoverPoleArm,
      materials.pole,
      flyoverPoleSites.length,
    )
    const headInst = new THREE.InstancedMesh(
      pierGeos.flyoverPoleHead,
      materials.lampGlow,
      flyoverPoleSites.length,
    )
    for (let i = 0; i < flyoverPoleSites.length; i++) {
      const p = flyoverPoleSites[i]!
      dummy.rotation.set(0, 0, p.angle)
      dummy.scale.setScalar(1)

      dummy.position.set(p.x, p.y, p.z + 2.6)
      dummy.updateMatrix()
      mastInst.setMatrixAt(i, dummy.matrix)

      const cosA = Math.cos(p.angle)
      const sinA = Math.sin(p.angle)
      dummy.position.set(p.x - p.side * 0.5 * cosA, p.y - p.side * 0.5 * sinA, p.z + 5.15)
      dummy.updateMatrix()
      armInst.setMatrixAt(i, dummy.matrix)

      dummy.position.set(p.x - p.side * 0.96 * cosA, p.y - p.side * 0.96 * sinA, p.z + 5.08)
      dummy.updateMatrix()
      headInst.setMatrixAt(i, dummy.matrix)
    }
    mastInst.instanceMatrix.needsUpdate = true
    armInst.instanceMatrix.needsUpdate = true
    headInst.instanceMatrix.needsUpdate = true
    mastInst.computeBoundingSphere()
    armInst.computeBoundingSphere()
    headInst.computeBoundingSphere()
    group.add(mastInst, armInst, headInst)
  }

  // 3. Second elevated level: Double-track Metro viaduct deck + box girder + parapets + safety rails
  const elevatedMetroSpans = splitSpans(samples, (s) => s.elev.metroZ > 1.2)
  for (const span of elevatedMetroSpans) {
    const profileHalfW =
      (span.reduce((sum, s) => sum + s.elev.viaductWidthMeters, 0) / span.length) * 0.5
    const halfW = Math.max(METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS, profileHalfW)

    const deckRibbon = buildVariableZRibbon(
      span.map((s) => ({ frame: s.frame, z: s.elev.metroZ - 0.14 })),
      -halfW,
      halfW,
      12,
    )
    if (deckRibbon) group.add(new THREE.Mesh(tracker.trackGeo(deckRibbon), materials.concreteDeck))

    const girderGeo = buildVariableZBoxGirder(
      span.map((s) => {
        const mz = s.elev.metroZ
        const depth = mz > 3.0 ? 1.56 : Math.max(0.22, mz * 0.5)
        return {
          frame: s.frame,
          zTop: mz - 0.15,
          zBot: mz - depth,
        }
      }),
      halfW * 0.92,
      Math.max(2.05, halfW * 0.48),
    )
    if (girderGeo) group.add(new THREE.Mesh(tracker.trackGeo(girderGeo), materials.concreteGirder))

    // Viaduct outer parapets & safety rails stop cleanly at station platform ends
    const parapetSpans = splitSpans(span, (s) => !nearAnyStation(s.frame.distMeters, 27.5))
    for (const pSpan of parapetSpans) {
      for (const side of [-1, 1]) {
        const parapet = buildVariableZWall(
          pSpan.map((s) => ({ frame: s.frame, zBase: s.elev.metroZ - 0.14 })),
          side * (halfW - 0.14),
          0.16,
          0.72,
        )
        if (parapet) group.add(new THREE.Mesh(tracker.trackGeo(parapet), materials.parapet))

        const safetyRail = buildVariableZWall(
          pSpan.map((s) => ({ frame: s.frame, zBase: s.elev.metroZ + 0.58 })),
          side * (halfW - 0.14),
          0.045,
          0.26,
        )
        if (safetyRail) group.add(new THREE.Mesh(tracker.trackGeo(safetyRail), materials.railBar))
      }
    }
  }

  // 4. Underground double-track portal troughs (-4.5m < metroZ <= 1.2m) & at-grade shoulders
  const portalSpans = splitSpans(
    samples,
    (s) => s.elev.structure === 'underground' && s.elev.metroZ > -4.8 && s.elev.metroZ <= 1.2,
  )
  for (const span of portalSpans) {
    const minMetroZ = span.reduce((m, item) => Math.min(m, item.elev.metroZ), 0)
    for (const side of [-1, 1]) {
      const wall = buildVariableZWall(
        span.map((item) => ({ frame: item.frame, zBase: item.elev.metroZ - 0.2 })),
        side * (METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS + 0.1),
        0.24,
        Math.max(0.9, 1.4 - Math.min(0, minMetroZ)),
      )
      if (wall) group.add(new THREE.Mesh(tracker.trackGeo(wall), materials.concreteGirder))
    }
  }

  const atGradeSpans = splitSpans(
    samples,
    (s) => s.elev.structure === 'at_grade' || s.elev.structure === 'neutral',
  )
  for (const span of atGradeSpans) {
    for (const side of [-1, 1]) {
      const shoulder = buildVariableZWall(
        span.map((s) => ({ frame: s.frame, zBase: s.elev.metroZ - 0.05 })),
        side * 4.02,
        0.24,
        0.24,
      )
      if (shoulder) group.add(new THREE.Mesh(tracker.trackGeo(shoulder), materials.parapet))
    }
  }

  // 5. Supporting concrete piers & flared pier caps (Configuration A normal vs Configuration B double-decker)
  type StdPierSite = { x: number; y: number; angle: number; metroZ: number }
  type DoublePierSite = { x: number; y: number; angle: number; roadZ: number; metroZ: number }
  const stdPiers: StdPierSite[] = []
  const doublePiers: DoublePierSite[] = []

  const totalLen = sampler.totalLength
  let d = 16
  while (d < totalLen - 12) {
    const e = elevSampler.sampleAt(d)
    const step = Math.max(20, e.pillarSpacingMeters)
    if (!nearAnyStation(d, 29) && e.metroZ >= 2.8) {
      const f = sampler.sampleAt(d)
      if (e.roadFlyoverZ !== undefined && e.roadFlyoverZ >= 2.4 && e.metroZ - e.roadFlyoverZ >= 4.5) {
        doublePiers.push({
          x: f.x,
          y: f.y,
          angle: f.angle,
          roadZ: e.roadFlyoverZ,
          metroZ: e.metroZ,
        })
      } else {
        stdPiers.push({
          x: f.x,
          y: f.y,
          angle: f.angle,
          metroZ: e.metroZ,
        })
      }
    }
    d += step
  }

  const dummy = new THREE.Object3D()

  if (stdPiers.length > 0) {
    const plinthInst = new THREE.InstancedMesh(
      pierGeos.plinthStd,
      materials.concreteGirder,
      stdPiers.length,
    )
    const colInst = new THREE.InstancedMesh(
      pierGeos.colStd,
      materials.concretePier,
      stdPiers.length,
    )
    const capInst = new THREE.InstancedMesh(
      pierGeos.capMetro,
      materials.concreteDeck,
      stdPiers.length,
    )
    const collarInst = new THREE.InstancedMesh(
      pierGeos.capAccentCollar,
      materials.pierCapAccent,
      stdPiers.length,
    )

    for (let i = 0; i < stdPiers.length; i++) {
      const p = stdPiers[i]!
      const capBottomZ = p.metroZ - 2.32
      const shaftBottomZ = 0.48
      const shaftH = Math.max(0.5, capBottomZ - shaftBottomZ + 0.14)

      dummy.rotation.set(0, 0, p.angle)
      dummy.position.set(p.x, p.y, 0.28)
      dummy.scale.set(1, 1, 0.56)
      dummy.updateMatrix()
      plinthInst.setMatrixAt(i, dummy.matrix)

      dummy.position.set(p.x, p.y, shaftBottomZ + shaftH * 0.5)
      dummy.scale.set(1, 1, shaftH)
      dummy.updateMatrix()
      colInst.setMatrixAt(i, dummy.matrix)

      dummy.position.set(p.x, p.y, capBottomZ)
      dummy.scale.setScalar(1)
      dummy.updateMatrix()
      capInst.setMatrixAt(i, dummy.matrix)

      dummy.position.set(p.x, p.y, capBottomZ + 0.78)
      dummy.scale.setScalar(1)
      dummy.updateMatrix()
      collarInst.setMatrixAt(i, dummy.matrix)
    }
    for (const inst of [plinthInst, colInst, capInst, collarInst]) {
      inst.instanceMatrix.needsUpdate = true
      inst.computeBoundingSphere()
    }
    group.add(plinthInst, colInst, capInst, collarInst)
  }

  if (doublePiers.length > 0) {
    const plinthInst = new THREE.InstancedMesh(
      pierGeos.plinthDouble,
      materials.concreteGirder,
      doublePiers.length,
    )
    const lowerColInst = new THREE.InstancedMesh(
      pierGeos.colLower,
      materials.concretePier,
      doublePiers.length,
    )
    const lowerCapInst = new THREE.InstancedMesh(
      pierGeos.capRoadWing,
      materials.concreteDeck,
      doublePiers.length,
    )
    const upperColInst = new THREE.InstancedMesh(
      pierGeos.colUpper,
      materials.concretePier,
      doublePiers.length,
    )
    const upperCapInst = new THREE.InstancedMesh(
      pierGeos.capMetro,
      materials.concreteDeck,
      doublePiers.length,
    )
    const upperCollarInst = new THREE.InstancedMesh(
      pierGeos.capAccentCollar,
      materials.pierCapAccent,
      doublePiers.length,
    )

    for (let i = 0; i < doublePiers.length; i++) {
      const p = doublePiers[i]!
      const roadCapBottomZ = p.roadZ - 2.48
      const lowerShaftBottomZ = 0.56
      const lowerShaftH = Math.max(0.5, roadCapBottomZ - lowerShaftBottomZ + 0.16)

      const upperCapBottomZ = p.metroZ - 2.32
      const upperShaftBottomZ = p.roadZ - 0.35
      const upperShaftH = Math.max(0.5, upperCapBottomZ - upperShaftBottomZ + 0.14)

      dummy.rotation.set(0, 0, p.angle)

      dummy.position.set(p.x, p.y, 0.32)
      dummy.scale.set(1, 1, 0.64)
      dummy.updateMatrix()
      plinthInst.setMatrixAt(i, dummy.matrix)

      dummy.position.set(p.x, p.y, lowerShaftBottomZ + lowerShaftH * 0.5)
      dummy.scale.set(1, 1, lowerShaftH)
      dummy.updateMatrix()
      lowerColInst.setMatrixAt(i, dummy.matrix)

      dummy.position.set(p.x, p.y, roadCapBottomZ)
      dummy.scale.setScalar(1)
      dummy.updateMatrix()
      lowerCapInst.setMatrixAt(i, dummy.matrix)

      dummy.position.set(p.x, p.y, upperShaftBottomZ + upperShaftH * 0.5)
      dummy.scale.set(1, 1, upperShaftH)
      dummy.updateMatrix()
      upperColInst.setMatrixAt(i, dummy.matrix)

      dummy.position.set(p.x, p.y, upperCapBottomZ)
      dummy.scale.setScalar(1)
      dummy.updateMatrix()
      upperCapInst.setMatrixAt(i, dummy.matrix)

      dummy.position.set(p.x, p.y, upperCapBottomZ + 0.78)
      dummy.scale.setScalar(1)
      dummy.updateMatrix()
      upperCollarInst.setMatrixAt(i, dummy.matrix)
    }

    for (const inst of [
      plinthInst,
      lowerColInst,
      lowerCapInst,
      upperColInst,
      upperCapInst,
      upperCollarInst,
    ]) {
      inst.instanceMatrix.needsUpdate = true
      inst.computeBoundingSphere()
    }
    group.add(plinthInst, lowerColInst, lowerCapInst, upperColInst, upperCapInst, upperCollarInst)
  }
}

/**
 * Builds independent ground arterial roads or flyover ramp decks (e.g. Central Silk Board Ramps)
 * using the same procedural road, barrier, girder, and pier primitives.
 */
export function buildStandaloneRoadDeck(params: {
  group: THREE.Group
  tracker: ThreeResourceTracker
  materials: InfrastructureMaterials
  pierGeos: SharedPierGeometries
  sampler: TrackFrameSampler
  zAtDist: (d: number) => number
  widthMeters: number
  role: 'ground_arterial' | 'flyover_main' | 'flyover_ramp'
  hasCrashBarrier: boolean
  hasPiers: boolean
  pillarSpacingMeters?: number
  compact: boolean
}): void {
  const {
    group,
    tracker,
    materials,
    pierGeos,
    sampler,
    zAtDist,
    widthMeters,
    role,
    hasCrashBarrier,
    hasPiers,
    pillarSpacingMeters = 28,
    compact,
  } = params

  const totalLen = sampler.totalLength
  if (totalLen < 4) return

  const step = compact ? 14 : 10
  const samples: { frame: TrackFrameSample; z: number }[] = []
  for (let d = 0; d < totalLen; d += step) {
    samples.push({ frame: sampler.sampleAt(d), z: zAtDist(d) })
  }
  samples.push({ frame: sampler.sampleAt(totalLen), z: zAtDist(totalLen) })

  const halfW = widthMeters * 0.5
  const mat = role === 'ground_arterial' ? materials.roadGround : materials.roadFlyover
  const ribbon = buildVariableZRibbon(samples, -halfW, halfW, 16)
  if (ribbon) group.add(new THREE.Mesh(tracker.trackGeo(ribbon), mat))

  if (role === 'ground_arterial') {
    const median = buildVariableZWall(
      samples.map((s) => ({ frame: s.frame, zBase: s.z })),
      0,
      0.85,
      0.22,
    )
    if (median) group.add(new THREE.Mesh(tracker.trackGeo(median), materials.roadMedianCurb))
    return
  }

  const girderGeo = buildVariableZBoxGirder(
    samples.map((s) => ({
      frame: s.frame,
      zTop: s.z - 0.04,
      zBot: Math.max(0.02, s.z - (s.z > 2.0 ? 1.28 : Math.max(0.16, s.z * 0.6))),
    })),
    halfW * 0.96,
    Math.min(2.2, halfW * 0.42),
  )
  if (girderGeo) group.add(new THREE.Mesh(tracker.trackGeo(girderGeo), materials.concreteGirder))

  if (hasCrashBarrier) {
    for (const side of [-1, 1]) {
      const barrier = buildVariableZWall(
        samples.map((s) => ({ frame: s.frame, zBase: s.z })),
        side * (halfW - 0.22),
        0.22,
        0.7,
      )
      if (barrier) group.add(new THREE.Mesh(tracker.trackGeo(barrier), materials.barrier))

      const rail = buildVariableZWall(
        samples.map((s) => ({ frame: s.frame, zBase: s.z + 0.7 })),
        side * (halfW - 0.2),
        0.045,
        0.26,
      )
      if (rail) group.add(new THREE.Mesh(tracker.trackGeo(rail), materials.railBar))
    }
  }

  if (hasPiers) {
    const sites: { x: number; y: number; angle: number; z: number }[] = []
    for (let d = 18; d < totalLen - 16; d += pillarSpacingMeters) {
      const z = zAtDist(d)
      if (z < 2.5) continue
      const f = sampler.sampleAt(d)
      sites.push({ x: f.x, y: f.y, angle: f.angle, z })
    }
    if (sites.length > 0) {
      const dummy = new THREE.Object3D()
      const plinthInst = new THREE.InstancedMesh(
        pierGeos.plinthStd,
        materials.concreteGirder,
        sites.length,
      )
      const colInst = new THREE.InstancedMesh(
        pierGeos.colStd,
        materials.concretePier,
        sites.length,
      )
      const capInst = new THREE.InstancedMesh(
        pierGeos.capMetro,
        materials.concreteDeck,
        sites.length,
      )
      const capScaleX = Math.max(0.85, (widthMeters * 0.72) / 4.95)
      for (let i = 0; i < sites.length; i++) {
        const s = sites[i]!
        const capBottomZ = s.z - 2.12
        const shaftH = Math.max(0.5, capBottomZ - 0.48 + 0.14)

        dummy.rotation.set(0, 0, s.angle)
        dummy.position.set(s.x, s.y, 0.28)
        dummy.scale.set(1, 1, 0.56)
        dummy.updateMatrix()
        plinthInst.setMatrixAt(i, dummy.matrix)

        dummy.position.set(s.x, s.y, 0.48 + shaftH * 0.5)
        dummy.scale.set(1, 1, shaftH)
        dummy.updateMatrix()
        colInst.setMatrixAt(i, dummy.matrix)

        dummy.position.set(s.x, s.y, capBottomZ)
        dummy.scale.set(capScaleX, 1, 1)
        dummy.updateMatrix()
        capInst.setMatrixAt(i, dummy.matrix)
      }
      for (const inst of [plinthInst, colInst, capInst]) {
        inst.instanceMatrix.needsUpdate = true
        inst.computeBoundingSphere()
      }
      group.add(plinthInst, colInst, capInst)
    }
  }
}
