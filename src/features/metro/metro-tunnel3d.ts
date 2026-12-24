import * as THREE from 'three'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import {
  buildCurvedBandGeometry,
  type TrackFrameSample,
  type TrackFrameSampler,
} from './metro-environment3d.ts'
import type { ElevationSample, TrackElevationSampler } from './metro-elevation.ts'
import type {
  MetroStationInfraSpec,
  TunnelProfileSpec,
} from './metro-infrastructure.types.ts'
import {
  METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS,
  METRO_PLATFORM_INNER_OFFSET_METERS,
  METRO_PLATFORM_OUTER_OFFSET_METERS,
} from './metro-track-geometry.ts'

export type TunnelCutawayMode = 'enclosed' | 'chase' | 'cutaway'

export const DEFAULT_TUNNEL_PROFILE: TunnelProfileSpec = {
  crossSection: 'twin_arch',
  interiorHeightMeters: 5.4,
  interiorHalfWidthMeters: 4.9,
  wallThicknessMeters: 0.55,
  lightSpacingMeters: 24,
  hasCenterDivider: true,
  portalHeadwallHeightMeters: 1.35,
}

/** Rail elevation thresholds dividing the 4 transition zones (m relative to ground z = 0). */
export const TUNNEL_Z_EMBANKMENT_MAX = 2.8
export const TUNNEL_Z_EMBANKMENT_MIN = 0.45
export const TUNNEL_Z_PORTAL_CROSSING = -4.6
export const TUNNEL_Z_DEEP_BUILDING_CLEAR = -5.0

export type TunnelMaterials = {
  invert: THREE.MeshStandardMaterial
  wallLower: THREE.MeshStandardMaterial
  wallUpperCutaway: THREE.MeshStandardMaterial
  roofCutaway: THREE.MeshStandardMaterial
  cutRimAccent: THREE.MeshBasicMaterial
  portalConcrete: THREE.MeshStandardMaterial
  portalFascia: THREE.MeshStandardMaterial
  collar: THREE.MeshStandardMaterial
  walkway: THREE.MeshStandardMaterial
  divider: THREE.MeshStandardMaterial
  stationWall: THREE.MeshStandardMaterial
  stationRoofCutaway: THREE.MeshStandardMaterial
  transferShaft: THREE.MeshStandardMaterial
  ledStrip: THREE.MeshStandardMaterial
  stationLed: THREE.MeshStandardMaterial
  guardrail: THREE.MeshStandardMaterial
}

export type TunnelMaterialController = {
  materials: TunnelMaterials
  applyLighting: (mode: RideLightingMode) => void
  setCutawayMode: (mode: TunnelCutawayMode) => void
}

export type TunnelSharedGeometries = {
  dividerPier: THREE.BufferGeometry
  ledFixture: THREE.BufferGeometry
  stationColumn: THREE.BufferGeometry
  transferShaftGeo: THREE.BufferGeometry
}

export function createTunnelConcreteTexture(): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([140, 146, 152, 255]), 1, 1, THREE.RGBAFormat)
    tex.needsUpdate = true
    return tex
  }
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#9aa3ac'
    ctx.fillRect(0, 0, 256, 256)

    // Aggregate speckle for realistic bored precast concrete lining
    let s = 0x2f6e9a1b
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0
      return s / 4294967296
    }
    for (let i = 0; i < 1200; i++) {
      const x = rand() * 256
      const y = rand() * 256
      const sz = 1 + rand() * 2.4
      ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(24,30,36,0.16)'
      ctx.fillRect(x, y, sz, sz)
    }

    // Precast TBM segmental ring joints
    ctx.fillStyle = 'rgba(20, 26, 32, 0.34)'
    for (let y = 0; y < 256; y += 32) {
      ctx.fillRect(0, y, 256, 2)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.06)'
      ctx.fillRect(0, y + 2, 256, 1)
      ctx.fillStyle = 'rgba(20, 26, 32, 0.34)'
    }

    // Staggered circumferential segment bolts/seams
    for (let row = 0; row < 8; row++) {
      const y = row * 32
      const xOff = (row % 2) * 32
      for (let x = xOff; x < 256; x += 64) {
        ctx.fillRect(x, y, 1.5, 32)
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 4
  return tex
}

export function createTunnelTileTexture(): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([205, 210, 215, 255]), 1, 1, THREE.RGBAFormat)
    tex.needsUpdate = true
    return tex
  }
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#cfd5db'
    ctx.fillRect(0, 0, 256, 128)
    // Lower dark dado plinth band
    ctx.fillStyle = '#475461'
    ctx.fillRect(0, 96, 256, 32)
    ctx.fillStyle = '#2f3a44'
    ctx.fillRect(0, 94, 256, 3)
    // Subtle architectural ceramic wall panel grid
    ctx.fillStyle = 'rgba(55, 68, 80, 0.16)'
    for (let x = 0; x < 256; x += 32) {
      ctx.fillRect(x, 0, 1, 128)
    }
    for (let y = 0; y < 96; y += 24) {
      ctx.fillRect(0, y, 256, 1)
    }
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.anisotropy = 4
  return tex
}

export function createTunnelMaterials(
  tracker: ThreeResourceTracker,
  initialMode: RideLightingMode,
): TunnelMaterialController {
  const liningTex = tracker.trackTex(createTunnelConcreteTexture())
  const tileTex = tracker.trackTex(createTunnelTileTexture())
  const isDark = initialMode === 'night'

  const materials: TunnelMaterials = {
    invert: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: liningTex,
        color: isDark ? 0x26313c : 0x5d6770,
        roughness: 0.9,
        side: THREE.DoubleSide,
      }),
    ),
    wallLower: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: liningTex,
        color: isDark ? 0x3b4856 : 0x6f7a84,
        roughness: 0.86,
        side: THREE.DoubleSide,
      }),
    ),
    wallUpperCutaway: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: liningTex,
        color: isDark ? 0x35424f : 0x636e78,
        roughness: 0.85,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    ),
    roofCutaway: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: liningTex,
        color: isDark ? 0x2c3844 : 0x525d68,
        roughness: 0.88,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    ),
    cutRimAccent: tracker.trackMat(
      new THREE.MeshBasicMaterial({
        color: isDark ? 0x6fb8d6 : 0x3a6a82,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    ),
    portalConcrete: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: liningTex,
        color: isDark ? 0x455463 : 0xc4cbd1,
        roughness: 0.84,
      }),
    ),
    portalFascia: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? 0x1b2936 : 0x243442,
        roughness: 0.65,
      }),
    ),
    collar: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? 0x111921 : 0x2e363e,
        roughness: 0.94,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
    ),
    walkway: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? 0x44515e : 0x9aa4ad,
        roughness: 0.82,
      }),
    ),
    divider: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: liningTex,
        color: isDark ? 0x3b4855 : 0x7c868f,
        roughness: 0.84,
      }),
    ),
    stationWall: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: tileTex,
        color: isDark ? 0x8d9aa6 : 0xe8edf1,
        roughness: 0.72,
        side: THREE.DoubleSide,
      }),
    ),
    stationRoofCutaway: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: liningTex,
        color: isDark ? 0x3a4957 : 0xbcc4cc,
        roughness: 0.78,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    ),
    transferShaft: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: liningTex,
        color: isDark ? 0x526170 : 0x9aa7b3,
        roughness: 0.78,
        transparent: true,
        opacity: 0.62,
      }),
    ),
    ledStrip: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xeef6ff,
        emissive: 0xcbe4ff,
        emissiveIntensity: 1.55,
        roughness: 0.3,
      }),
    ),
    stationLed: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf7fbff,
        emissive: 0xe3f1ff,
        emissiveIntensity: 1.9,
        roughness: 0.25,
      }),
    ),
    guardrail: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: isDark ? 0x7d8d9c : 0x566471,
        metalness: 0.62,
        roughness: 0.36,
      }),
    ),
  }

  let currentCutaway: TunnelCutawayMode = 'cutaway'

  const setCutawayMode = (mode: TunnelCutawayMode) => {
    currentCutaway = mode
    if (mode === 'enclosed') {
      materials.wallUpperCutaway.transparent = false
      materials.wallUpperCutaway.opacity = 1.0
      materials.wallUpperCutaway.depthWrite = true
      materials.roofCutaway.transparent = false
      materials.roofCutaway.opacity = 1.0
      materials.roofCutaway.depthWrite = true
      materials.stationRoofCutaway.transparent = false
      materials.stationRoofCutaway.opacity = 1.0
      materials.stationRoofCutaway.depthWrite = true
      materials.cutRimAccent.opacity = 0.0
    } else if (mode === 'chase') {
      materials.wallUpperCutaway.transparent = true
      materials.wallUpperCutaway.opacity = 0.52
      materials.wallUpperCutaway.depthWrite = false
      materials.roofCutaway.transparent = true
      materials.roofCutaway.opacity = 0.26
      materials.roofCutaway.depthWrite = false
      materials.stationRoofCutaway.transparent = true
      materials.stationRoofCutaway.opacity = 0.22
      materials.stationRoofCutaway.depthWrite = false
      materials.cutRimAccent.opacity = 0.32
    } else {
      materials.wallUpperCutaway.transparent = true
      materials.wallUpperCutaway.opacity = 0.22
      materials.wallUpperCutaway.depthWrite = false
      materials.roofCutaway.transparent = true
      materials.roofCutaway.opacity = 0.14
      materials.roofCutaway.depthWrite = false
      materials.stationRoofCutaway.transparent = true
      materials.stationRoofCutaway.opacity = 0.14
      materials.stationRoofCutaway.depthWrite = false
      materials.cutRimAccent.opacity = 0.58
    }
    materials.wallUpperCutaway.needsUpdate = true
    materials.roofCutaway.needsUpdate = true
    materials.stationRoofCutaway.needsUpdate = true
  }

  const applyLighting = (mode: RideLightingMode) => {
    if (mode === 'day') {
      materials.invert.color.setHex(0x5d6770)
      materials.wallLower.color.setHex(0x6f7a84)
      materials.wallUpperCutaway.color.setHex(0x636e78)
      materials.roofCutaway.color.setHex(0x525d68)
      materials.portalConcrete.color.setHex(0xc4cbd1)
      materials.portalFascia.color.setHex(0x243442)
      materials.collar.color.setHex(0x2e363e)
      materials.walkway.color.setHex(0x9aa4ad)
      materials.divider.color.setHex(0x7c868f)
      materials.stationWall.color.setHex(0xe8edf1)
      materials.stationRoofCutaway.color.setHex(0xbcc4cc)
      materials.cutRimAccent.color.setHex(0x3a6a82)
      materials.ledStrip.emissiveIntensity = 1.45
      materials.stationLed.emissiveIntensity = 1.75
    } else if (mode === 'sunset') {
      materials.invert.color.setHex(0x454f59)
      materials.wallLower.color.setHex(0x58636e)
      materials.wallUpperCutaway.color.setHex(0x4d5863)
      materials.roofCutaway.color.setHex(0x3f4954)
      materials.portalConcrete.color.setHex(0xa8a4aa)
      materials.portalFascia.color.setHex(0x202b36)
      materials.collar.color.setHex(0x222930)
      materials.walkway.color.setHex(0x7e8790)
      materials.divider.color.setHex(0x636d78)
      materials.stationWall.color.setHex(0xcfd4da)
      materials.stationRoofCutaway.color.setHex(0x98a0a8)
      materials.cutRimAccent.color.setHex(0x5aa4c2)
      materials.ledStrip.emissiveIntensity = 1.65
      materials.stationLed.emissiveIntensity = 1.9
    } else {
      materials.invert.color.setHex(0x26313c)
      materials.wallLower.color.setHex(0x3b4856)
      materials.wallUpperCutaway.color.setHex(0x35424f)
      materials.roofCutaway.color.setHex(0x2c3844)
      materials.portalConcrete.color.setHex(0x455463)
      materials.portalFascia.color.setHex(0x1b2936)
      materials.collar.color.setHex(0x111921)
      materials.walkway.color.setHex(0x44515e)
      materials.divider.color.setHex(0x3b4855)
      materials.stationWall.color.setHex(0x8d9aa6)
      materials.stationRoofCutaway.color.setHex(0x3a4957)
      materials.cutRimAccent.color.setHex(0x6fb8d6)
      materials.ledStrip.emissiveIntensity = 1.9
      materials.stationLed.emissiveIntensity = 2.15
    }
    setCutawayMode(currentCutaway)
  }

  setCutawayMode('cutaway')
  return { materials, applyLighting, setCutawayMode }
}

export function createTunnelSharedGeometries(
  tracker: ThreeResourceTracker,
): TunnelSharedGeometries {
  return {
    dividerPier: tracker.trackGeo(new THREE.BoxGeometry(0.32, 2.8, 1.0)),
    ledFixture: tracker.trackGeo(new THREE.BoxGeometry(0.18, 2.2, 0.08)),
    stationColumn: tracker.trackGeo(new THREE.BoxGeometry(0.55, 0.55, 1.0)),
    transferShaftGeo: tracker.trackGeo(new THREE.BoxGeometry(3.2, 6.2, 1.0)),
  }
}

function splitSpans<T>(items: readonly T[], pred: (item: T) => boolean): T[][] {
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
 * Extrudes an open polyline cross-section `[latOffset, zOffsetRelativeToMetroZ][]`
 * smoothly along sampled track frames into a single merged BufferGeometry.
 */
function buildProfileShellGeometry(
  samples: readonly { frame: TrackFrameSample; metroZ: number }[],
  profile: readonly [number, number][],
  uvLenScale = 12,
): THREE.BufferGeometry | null {
  if (samples.length < 2 || profile.length < 2) return null
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const ringCount = profile.length
  const d0 = samples[0]!.frame.distMeters

  for (let i = 0; i < samples.length; i++) {
    const { frame, metroZ } = samples[i]!
    const v = (frame.distMeters - d0) / uvLenScale
    for (let j = 0; j < ringCount; j++) {
      const [lat, zOff] = profile[j]!
      positions.push(frame.x + frame.nx * lat, frame.y + frame.ny * lat, metroZ + zOff)

      const prev = profile[Math.max(0, j - 1)]!
      const next = profile[Math.min(ringCount - 1, j + 1)]!
      const dLat = next[0] - prev[0]
      const dZ = next[1] - prev[1]
      // Approximate inward normal perpendicular to profile tangent
      const nLat = -dZ
      const nZ = dLat
      const nLen = Math.hypot(nLat, nZ) || 1
      const wLat = nLat / nLen
      const wZ = nZ / nLen
      normals.push(frame.nx * wLat, frame.ny * wLat, wZ)
      uvs.push(j / (ringCount - 1), v)
    }
  }

  for (let i = 0; i < samples.length - 1; i++) {
    const row0 = i * ringCount
    const row1 = (i + 1) * ringCount
    for (let j = 0; j < ringCount - 1; j++) {
      const a = row0 + j
      const b = row0 + j + 1
      const c = row1 + j + 1
      const d = row1 + j
      indices.push(a, b, c, a, c, d)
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
 * Builds a sloped side wall connecting a per-sample `zBot` up to `zTop`.
 * Fixes the constant-minMetroZ trough wall bug so ramp walls taper smoothly to ground.
 */
function buildSlopedWallGeometry(
  samples: readonly {
    frame: TrackFrameSample
    zBot: number
    zTop: number
  }[],
  innerOffset: number,
  outerOffset: number,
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

  const d0 = samples[0]!.frame.distMeters
  const lo = Math.min(innerOffset, outerOffset)
  const hi = Math.max(innerOffset, outerOffset)

  for (let i = 0; i < samples.length - 1; i++) {
    const s0 = samples[i]!
    const s1 = samples[i + 1]!
    if (s0.zTop - s0.zBot < 0.04 && s1.zTop - s1.zBot < 0.04) continue
    const f0 = s0.frame
    const f1 = s1.frame
    const v0 = (f0.distMeters - d0) / 10
    const v1 = (f1.distMeters - d0) / 10

    const b0L: [number, number, number] = [f0.x + f0.nx * lo, f0.y + f0.ny * lo, s0.zBot]
    const b0R: [number, number, number] = [f0.x + f0.nx * hi, f0.y + f0.ny * hi, s0.zBot]
    const t0L: [number, number, number] = [b0L[0], b0L[1], s0.zTop]
    const t0R: [number, number, number] = [b0R[0], b0R[1], s0.zTop]

    const b1L: [number, number, number] = [f1.x + f1.nx * lo, f1.y + f1.ny * lo, s1.zBot]
    const b1R: [number, number, number] = [f1.x + f1.nx * hi, f1.y + f1.ny * hi, s1.zBot]
    const t1L: [number, number, number] = [b1L[0], b1L[1], s1.zTop]
    const t1R: [number, number, number] = [b1R[0], b1R[1], s1.zTop]

    pushQuad(t0L, t0R, t1R, t1L, 0, 0, 1, v0, v1)
    pushQuad(b0L, t0L, t1L, b1L, -f0.nx, -f0.ny, 0, v0, v1)
    pushQuad(t0R, b0R, b1R, t1R, f0.nx, f0.ny, 0, v0, v1)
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
 * Generates an architectural concrete tunnel portal headwall with beveled wing walls
 * framing the exact double-track opening (`2 * halfW` wide × `interiorH` tall).
 */
function buildPortalHeadwall(params: {
  group: THREE.Group
  tracker: ThreeResourceTracker
  materials: TunnelMaterials
  frame: TrackFrameSample
  metroZ: number
  profile: TunnelProfileSpec
  outwardSign: 1 | -1
}): void {
  const { group, tracker, materials, frame, metroZ, profile, outwardSign } = params
  const halfW = profile.interiorHalfWidthMeters
  const wallT = profile.wallThicknessMeters
  const innerH = profile.interiorHeightMeters
  const headTopZ = Math.max(profile.portalHeadwallHeightMeters, metroZ + innerH + 1.1)
  const portalGroup = new THREE.Group()
  portalGroup.position.set(frame.x, frame.y, 0)
  portalGroup.rotation.z = frame.angle

  const faceThick = 1.4
  const wingLen = 10.5
  const totalOuterW = halfW + wallT + 1.25
  const totalWallH = headTopZ - (metroZ - 0.25)

  // Left & right thick portal jamb pillars flanking the opening
  const jambGeo = tracker.trackGeo(new THREE.BoxGeometry(wallT + 1.25, faceThick, totalWallH))
  for (const side of [-1, 1] as const) {
    const jamb = new THREE.Mesh(jambGeo, materials.portalConcrete)
    jamb.position.set(
      side * (halfW + (wallT + 1.25) * 0.5),
      0,
      metroZ - 0.25 + totalWallH * 0.5,
    )
    portalGroup.add(jamb)

    // Beveled wing walls extending outward along the open ramp
    const wingH = Math.max(1.2, headTopZ - (metroZ - 0.2))
    const wingGeo = tracker.trackGeo(new THREE.BoxGeometry(wallT + 0.3, wingLen, wingH))
    const wing = new THREE.Mesh(wingGeo, materials.portalConcrete)
    wing.position.set(
      side * (halfW + (wallT + 0.3) * 0.5),
      outwardSign * (wingLen * 0.5 + faceThick * 0.5 - 0.1),
      metroZ - 0.2 + wingH * 0.5,
    )
    portalGroup.add(wing)
  }

  // Overhead portal lintel wall rising cleanly to surface parapet
  const lintelBotZ = metroZ + innerH - 0.05
  const lintelH = Math.max(1.05, headTopZ - lintelBotZ)
  const lintelGeo = tracker.trackGeo(
    new THREE.BoxGeometry(totalOuterW * 2, faceThick + 0.16, lintelH),
  )
  const lintel = new THREE.Mesh(lintelGeo, materials.portalConcrete)
  lintel.position.set(0, 0, lintelBotZ + lintelH * 0.5)
  portalGroup.add(lintel)

  // Dark architectural portal fascia stripe framing the tunnel mouth
  const fasciaGeo = tracker.trackGeo(
    new THREE.BoxGeometry(halfW * 2 + 0.8, faceThick + 0.34, 0.52),
  )
  const fascia = new THREE.Mesh(fasciaGeo, materials.portalFascia)
  fascia.position.set(0, outwardSign * 0.04, lintelBotZ + 0.26)
  portalGroup.add(fascia)

  // Top parapet cap across headwall width
  const capGeo = tracker.trackGeo(new THREE.BoxGeometry(totalOuterW * 2 + 0.35, faceThick + 0.45, 0.28))
  const cap = new THREE.Mesh(capGeo, materials.walkway)
  cap.position.set(0, 0, headTopZ + 0.14)
  portalGroup.add(cap)

  group.add(portalGroup)
}

function buildRoofProfile(
  halfW: number,
  innerH: number,
  crossSection: 'twin_arch' | 'box',
): [number, number][] {
  const splitZ = 2.35
  if (crossSection === 'box') {
    return [
      [-halfW, splitZ],
      [-halfW, innerH],
      [halfW, innerH],
      [halfW, splitZ],
    ]
  }
  // Smooth twin-track segmental concrete arch crown
  const pts: [number, number][] = [[-halfW, splitZ]]
  const wallTopZ = innerH - 1.35
  pts.push([-halfW, wallTopZ])
  const steps = 10
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const theta = Math.PI * (1 - t)
    const x = Math.cos(theta) * halfW
    const z = wallTopZ + Math.sin(theta) * 1.35
    pts.push([x, z])
  }
  pts.push([halfW, wallTopZ])
  pts.push([halfW, splitZ])
  return pts
}

/**
 * Builds complete Zone 2 (retained approach embankment), Zone 3 (sloped open U-trough ramp),
 * Zone 4 (portal headwalls + ground cutout collar), and continuous double-track tunnel shells
 * with emergency walkways, center divider piers, and instanced LED lighting.
 */
export function buildCorridorTunnels(params: {
  group: THREE.Group
  tracker: ThreeResourceTracker
  materials: TunnelMaterials
  sharedGeos: TunnelSharedGeometries
  sampler: TrackFrameSampler
  elevSampler: TrackElevationSampler
  samples: readonly { frame: TrackFrameSample; elev: ElevationSample }[]
  nearAnyStation: (d: number, pad: number) => boolean
  compact: boolean
}): { tunnelMeshCount: number; portalCount: number } {
  const {
    group,
    tracker,
    materials,
    sharedGeos,
    sampler,
    elevSampler,
    samples,
    nearAnyStation,
    compact,
  } = params

  if (samples.length < 2 || !elevSampler.hasUnderground) {
    return { tunnelMeshCount: 0, portalCount: 0 }
  }

  const profile = elevSampler.tunnelProfile ?? DEFAULT_TUNNEL_PROFILE
  const halfW = profile.interiorHalfWidthMeters
  const wallT = profile.wallThicknessMeters
  const innerH = profile.interiorHeightMeters
  const lowerSplitZ = 2.35
  let tunnelMeshCount = 0
  let portalCount = 0

  // ── Zone 2: Retained Approach Embankment (0.45m < metroZ < 2.8m) ──
  // Eliminates the floating viaduct gap between piers (metroZ >= 2.8m) and open ramp trough.
  const embankmentSpans = splitSpans(
    samples,
    (s) => s.elev.metroZ > TUNNEL_Z_EMBANKMENT_MIN && s.elev.metroZ < TUNNEL_Z_EMBANKMENT_MAX,
  )
  for (const span of embankmentSpans) {
    const embHalfW = Math.max(METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS, halfW * 0.94)
    const wallSamples = span.map((s) => ({
      frame: s.frame,
      zBot: 0.0,
      zTop: Math.max(0.08, s.elev.metroZ - 0.1),
    }))
    for (const side of [-1, 1] as const) {
      const inner = side * (embHalfW - wallT * 0.8)
      const outer = side * embHalfW
      const geo = buildSlopedWallGeometry(wallSamples, inner, outer)
      if (geo) {
        const mesh = new THREE.Mesh(tracker.trackGeo(geo), materials.portalConcrete)
        group.add(mesh)
        tunnelMeshCount++
      }
    }
  }

  // ── Zone 3: Open U-Trough Portal Ramp (-4.6m < metroZ <= 0.45m) ──
  const rampSpans = splitSpans(
    samples,
    (s) =>
      s.elev.structure === 'underground' &&
      s.elev.metroZ > TUNNEL_Z_PORTAL_CROSSING &&
      s.elev.metroZ <= TUNNEL_Z_EMBANKMENT_MIN,
  )
  for (const span of rampSpans) {
    // Concrete trough floor slab
    const floorGeo = buildProfileShellGeometry(
      span.map((s) => ({ frame: s.frame, metroZ: s.elev.metroZ })),
      [
        [-(halfW + wallT * 0.5), -0.14],
        [halfW + wallT * 0.5, -0.14],
      ],
    )
    if (floorGeo) {
      group.add(new THREE.Mesh(tracker.trackGeo(floorGeo), materials.invert))
      tunnelMeshCount++
    }

    // Per-sample sloped retaining walls rising cleanly to z = 0.35m parapet above ground
    const troughSamples = span.map((s) => ({
      frame: s.frame,
      zBot: s.elev.metroZ - 0.22,
      zTop: 0.35,
    }))
    for (const side of [-1, 1] as const) {
      const inner = side * halfW
      const outer = side * (halfW + wallT)
      const wallGeo = buildSlopedWallGeometry(troughSamples, inner, outer)
      if (wallGeo) {
        group.add(new THREE.Mesh(tracker.trackGeo(wallGeo), materials.portalConcrete))
        tunnelMeshCount++
      }

      // Steel safety guardrail perched along ground parapet edge
      const railGeo = buildSlopedWallGeometry(
        span.map((s) => ({ frame: s.frame, zBot: 0.35, zTop: 0.68 })),
        side * (halfW + wallT * 0.45),
        side * (halfW + wallT * 0.58),
      )
      if (railGeo) {
        group.add(new THREE.Mesh(tracker.trackGeo(railGeo), materials.guardrail))
        tunnelMeshCount++
      }
    }

    // Dark recessed surface cutout collar flanking ramp opening at z = 0.04m
    const collarSamples = span
      .filter((s) => s.elev.metroZ <= 0.12)
      .map((s) => ({ frame: s.frame, metroZ: 0.04 }))
    if (collarSamples.length >= 2) {
      for (const side of [-1, 1] as const) {
        const collarGeo = buildProfileShellGeometry(collarSamples, [
          [side * (halfW + wallT), 0],
          [side * (halfW + wallT + 1.15), 0],
        ])
        if (collarGeo) {
          group.add(new THREE.Mesh(tracker.trackGeo(collarGeo), materials.collar))
          tunnelMeshCount++
        }
      }
    }
  }

  // ── Zone 4: Portal Headwalls at exact metroZ = -4.6m crossings ──
  for (let i = 0; i < samples.length - 1; i++) {
    const s0 = samples[i]!
    const s1 = samples[i + 1]!
    const z0 = s0.elev.metroZ
    const z1 = s1.elev.metroZ
    const crossedDown = z0 > TUNNEL_Z_PORTAL_CROSSING && z1 <= TUNNEL_Z_PORTAL_CROSSING
    const crossedUp = z0 <= TUNNEL_Z_PORTAL_CROSSING && z1 > TUNNEL_Z_PORTAL_CROSSING
    if (!crossedDown && !crossedUp) continue
    if (s0.elev.structure !== 'underground' && s1.elev.structure !== 'underground') continue

    const t = Math.abs(z1 - z0) > 1e-4 ? (TUNNEL_Z_PORTAL_CROSSING - z0) / (z1 - z0) : 0.5
    const crossDist =
      s0.frame.distMeters + (s1.frame.distMeters - s0.frame.distMeters) * Math.max(0, Math.min(1, t))
    const crossFrame = sampler.sampleAt(crossDist)
    const crossElev = elevSampler.sampleAt(crossDist)
    buildPortalHeadwall({
      group,
      tracker,
      materials,
      frame: crossFrame,
      metroZ: crossElev.metroZ,
      profile,
      outwardSign: crossedDown ? -1 : 1,
    })
    portalCount++
  }

  // ── Closed Double-Track Tunnel Core (metroZ <= -4.6m, outside station boxes) ──
  const closedSpans = splitSpans(
    samples,
    (s) =>
      s.elev.metroZ <= TUNNEL_Z_PORTAL_CROSSING + 0.15 &&
      !nearAnyStation(s.frame.distMeters, 27.5),
  )

  const roofProfile = buildRoofProfile(halfW, innerH, profile.crossSection)
  const invertProfile: [number, number][] = [
    [-halfW, -0.15],
    [halfW, -0.15],
  ]
  const leftLowerWall: [number, number][] = [
    [-halfW, -0.15],
    [-halfW, lowerSplitZ],
  ]
  const rightLowerWall: [number, number][] = [
    [halfW, lowerSplitZ],
    [halfW, -0.15],
  ]
  const dividerSites: { x: number; y: number; z: number; h: number; angle: number }[] = []
  const ledSites: { x: number; y: number; z: number; angle: number }[] = []
  const lightStep = compact ? Math.max(36, profile.lightSpacingMeters * 1.5) : profile.lightSpacingMeters

  for (const span of closedSpans) {
    const shellSamples = span.map((s) => ({ frame: s.frame, metroZ: s.elev.metroZ }))

    const invertGeo = buildProfileShellGeometry(shellSamples, invertProfile)
    if (invertGeo) {
      const m = new THREE.Mesh(tracker.trackGeo(invertGeo), materials.invert)
      m.renderOrder = 1
      group.add(m)
      tunnelMeshCount++
    }

    for (const wallProf of [leftLowerWall, rightLowerWall]) {
      const lwGeo = buildProfileShellGeometry(shellSamples, wallProf)
      if (lwGeo) {
        const m = new THREE.Mesh(tracker.trackGeo(lwGeo), materials.wallLower)
        m.renderOrder = 1
        group.add(m)
        tunnelMeshCount++
      }
    }

    // Upper cutaway arch/box roof + subtle cut-section rim accents
    const roofGeo = buildProfileShellGeometry(shellSamples, roofProfile)
    if (roofGeo) {
      const m = new THREE.Mesh(tracker.trackGeo(roofGeo), materials.roofCutaway)
      m.renderOrder = 3
      group.add(m)
      tunnelMeshCount++
    }

    for (const side of [-1, 1] as const) {
      // Architectural cut-plane rim highlighting the tunnel section edge
      const rimGeo = buildProfileShellGeometry(shellSamples, [
        [side * (halfW - 0.04), lowerSplitZ - 0.05],
        [side * (halfW + 0.14), lowerSplitZ + 0.05],
      ])
      if (rimGeo) {
        const rim = new THREE.Mesh(tracker.trackGeo(rimGeo), materials.cutRimAccent)
        rim.renderOrder = 4
        group.add(rim)
      }

      // Emergency concrete evacuation walkway along outer tunnel wall (above 750V third rail)
      const walkGeo = buildProfileShellGeometry(shellSamples, [
        [side * 3.92, 0.88],
        [side * (halfW - 0.02), 0.88],
        [side * (halfW - 0.02), -0.15],
        [side * 3.92, -0.15],
      ])
      if (walkGeo) {
        group.add(new THREE.Mesh(tracker.trackGeo(walkGeo), materials.walkway))
        tunnelMeshCount++
      }
    }

    // Collect instanced twin-bore center divider piers & LED ceiling light fixtures
    const spanStart = span[0]!.frame.distMeters
    const spanEnd = span[span.length - 1]!.frame.distMeters
    if (profile.hasCenterDivider) {
      for (let d = spanStart + 16; d < spanEnd - 12; d += 32) {
        if (nearAnyStation(d, 30)) continue
        const f = sampler.sampleAt(d)
        const e = elevSampler.sampleAt(d)
        dividerSites.push({
          x: f.x,
          y: f.y,
          z: e.metroZ + innerH * 0.45,
          h: innerH * 0.9,
          angle: f.angle,
        })
      }
    }

    for (let d = spanStart + 8; d < spanEnd - 6; d += lightStep) {
      const f = sampler.sampleAt(d)
      const e = elevSampler.sampleAt(d)
      for (const side of [-1, 1] as const) {
        ledSites.push({
          x: f.x + f.nx * side * 2.1,
          y: f.y + f.ny * side * 2.1,
          z: e.metroZ + innerH - 0.36,
          angle: f.angle,
        })
      }
    }
  }

  const dummy = new THREE.Object3D()
  if (dividerSites.length > 0) {
    const divInst = new THREE.InstancedMesh(
      sharedGeos.dividerPier,
      materials.divider,
      dividerSites.length,
    )
    for (let i = 0; i < dividerSites.length; i++) {
      const p = dividerSites[i]!
      dummy.position.set(p.x, p.y, p.z)
      dummy.rotation.set(0, 0, p.angle)
      dummy.scale.set(1, 1, p.h)
      dummy.updateMatrix()
      divInst.setMatrixAt(i, dummy.matrix)
    }
    divInst.instanceMatrix.needsUpdate = true
    divInst.computeBoundingSphere()
    group.add(divInst)
  }

  if (ledSites.length > 0) {
    const ledInst = new THREE.InstancedMesh(
      sharedGeos.ledFixture,
      materials.ledStrip,
      ledSites.length,
    )
    for (let i = 0; i < ledSites.length; i++) {
      const l = ledSites[i]!
      dummy.position.set(l.x, l.y, l.z)
      dummy.rotation.set(0, 0, l.angle)
      dummy.scale.setScalar(1)
      dummy.updateMatrix()
      ledInst.setMatrixAt(i, dummy.matrix)
    }
    ledInst.instanceMatrix.needsUpdate = true
    ledInst.computeBoundingSphere()
    group.add(ledInst)
  }

  return { tunnelMeshCount, portalCount }
}

/**
 * Builds an enclosed underground station box replacing open-air elevated canopies,
 * external portal piers, and roof billboards. Honors `platformLayout` ('side' | 'island').
 */
export function buildUndergroundStationBox(params: {
  stationGroup: THREE.Group
  detailGroup: THREE.Group
  tracker: ThreeResourceTracker
  materials: TunnelMaterials
  sharedGeos: TunnelSharedGeometries
  samples: readonly TrackFrameSample[]
  centerSample: TrackFrameSample
  stationZ: number
  stationSpec?: MetroStationInfraSpec
  platformMat: THREE.Material
  edgeMat: THREE.Material
  tactileMat: THREE.Material
  signMatFront: THREE.Material
  signPlaneGeo: THREE.BufferGeometry
  roofSignGeo: THREE.BufferGeometry
  roofSignCoreGeo: THREE.BufferGeometry
  sharedSignBackMat: THREE.Material
  pillarMat: THREE.Material
}): void {
  const {
    stationGroup,
    detailGroup,
    tracker,
    materials,
    sharedGeos,
    samples,
    centerSample,
    stationZ,
    stationSpec,
    platformMat,
    edgeMat,
    tactileMat,
    signMatFront,
    signPlaneGeo,
    roofSignGeo,
    roofSignCoreGeo,
    sharedSignBackMat,
    pillarMat,
  } = params

  if (samples.length < 2) return
  const platInner = METRO_PLATFORM_INNER_OFFSET_METERS
  const platOuter = METRO_PLATFORM_OUTER_OFFSET_METERS
  const ceilingH = stationSpec?.ceilingClearanceMeters ?? 5.6
  const layout = stationSpec?.platformLayout ?? 'side'
  const wallX = platOuter + 0.18
  const boxHalfW = layout === 'island' ? 5.6 : wallX

  // Concrete station box invert / floor slab spanning full width beneath tracks & platforms
  const invertGeo = buildCurvedBandGeometry(
    samples,
    -boxHalfW - 0.35,
    boxHalfW + 0.35,
    stationZ - 0.32,
    stationZ - 0.02,
    1,
  )
  if (invertGeo) {
    const invertMesh = new THREE.Mesh(tracker.trackGeo(invertGeo), materials.invert)
    invertMesh.renderOrder = 1
    stationGroup.add(invertMesh)
  }

  // Platforms (side platforms match ±2.1m tracks; island option kept parameterized safely)
  if (layout === 'island') {
    const islandGeo = buildCurvedBandGeometry(samples, -1.6, 1.6, stationZ, stationZ + 1.06, 1)
    if (islandGeo) stationGroup.add(new THREE.Mesh(tracker.trackGeo(islandGeo), platformMat))
  } else {
    for (const side of [-1, 1] as const) {
      const platGeo = buildCurvedBandGeometry(
        samples,
        platInner,
        platOuter,
        stationZ,
        stationZ + 1.06,
        side,
      )
      if (platGeo) stationGroup.add(new THREE.Mesh(tracker.trackGeo(platGeo), platformMat))

      const edgeGeo = buildCurvedBandGeometry(
        samples,
        platInner - 0.03,
        platInner + 0.24,
        stationZ + 1.04,
        stationZ + 1.1,
        side,
      )
      if (edgeGeo) stationGroup.add(new THREE.Mesh(tracker.trackGeo(edgeGeo), edgeMat))

      const tactileGeo = buildCurvedBandGeometry(
        samples,
        platInner + 0.28,
        platInner + 0.56,
        stationZ + 1.05,
        stationZ + 1.09,
        side,
      )
      if (tactileGeo) stationGroup.add(new THREE.Mesh(tracker.trackGeo(tactileGeo), tactileMat))

      // Line-identity colored accent band running along station wall
      const wallAccentGeo = buildCurvedBandGeometry(
        samples,
        platOuter - 0.04,
        platOuter + 0.06,
        stationZ + 2.85,
        stationZ + 3.22,
        side,
      )
      if (wallAccentGeo) stationGroup.add(new THREE.Mesh(tracker.trackGeo(wallAccentGeo), edgeMat))

      // Bright always-on neutral-white underground station LED ceiling strips
      const ledStripGeo = buildCurvedBandGeometry(
        samples.slice(1, -1),
        platInner + 1.2,
        platInner + 1.55,
        stationZ + ceilingH - 0.34,
        stationZ + ceilingH - 0.22,
        side,
      )
      if (ledStripGeo) {
        stationGroup.add(new THREE.Mesh(tracker.trackGeo(ledStripGeo), materials.stationLed))
      }

      // Flush-mounted bilingual station nameboards along underground platform back walls
      const midCount = samples.length
      for (const idx of [Math.floor(midCount * 0.25), Math.floor(midCount * 0.75)]) {
        const s = samples[Math.max(0, Math.min(midCount - 1, idx))]!
        const wx = s.x + s.nx * side * (platOuter - 0.08)
        const wy = s.y + s.ny * side * (platOuter - 0.08)
        const board = new THREE.Mesh(signPlaneGeo, signMatFront)
        board.position.set(wx, wy, stationZ + 2.65)
        board.rotation.order = 'ZXY'
        board.rotation.z = s.angle + (side > 0 ? -Math.PI / 2 : Math.PI / 2)
        board.rotation.x = Math.PI / 2
        detailGroup.add(board)
      }
    }
  }

  // Architectural tiled underground station box walls
  const shellSamples = samples.map((s) => ({ frame: s, metroZ: stationZ }))
  for (const side of [-1, 1] as const) {
    const wallProf: [number, number][] = [
      [side * boxHalfW, -0.18],
      [side * boxHalfW, ceilingH],
    ]
    const wGeo = buildProfileShellGeometry(shellSamples, wallProf, 14)
    if (wGeo) {
      const wm = new THREE.Mesh(tracker.trackGeo(wGeo), materials.stationWall)
      wm.renderOrder = 1
      stationGroup.add(wm)
    }
  }

  // Cutaway station box end-headwalls tying wide station box back into the tunnel shell
  for (const endIdx of [0, samples.length - 1] as const) {
    const endS = samples[endIdx]!
    const endGroup = new THREE.Group()
    endGroup.position.set(endS.x, endS.y, stationZ)
    endGroup.rotation.z = endS.angle
    const sideWingW = Math.max(0.5, boxHalfW - DEFAULT_TUNNEL_PROFILE.interiorHalfWidthMeters + 0.25)
    const wingGeo = tracker.trackGeo(new THREE.BoxGeometry(sideWingW, 0.55, ceilingH + 0.2))
    for (const side of [-1, 1] as const) {
      const wing = new THREE.Mesh(wingGeo, materials.portalConcrete)
      wing.position.set(side * (boxHalfW - sideWingW * 0.5), 0, ceilingH * 0.5 - 0.1)
      endGroup.add(wing)
    }
    stationGroup.add(endGroup)
  }

  // Interior structural station columns placed safely on the back half of side platforms
  if (layout === 'side') {
    const colIndices = [
      Math.floor(samples.length * 0.2),
      Math.floor(samples.length * 0.5),
      Math.floor(samples.length * 0.8),
    ]
    const colSites: TrackFrameSample[] = colIndices.map(
      (idx) => samples[Math.max(0, Math.min(samples.length - 1, idx))]!,
    )
    const dummy = new THREE.Object3D()
    const colInst = new THREE.InstancedMesh(
      sharedGeos.stationColumn,
      pillarMat,
      colSites.length * 2,
    )
    let cIdx = 0
    for (const s of colSites) {
      for (const side of [-1, 1] as const) {
        dummy.position.set(
          s.x + s.nx * side * (platOuter - 1.05),
          s.y + s.ny * side * (platOuter - 1.05),
          stationZ + 1.06 + (ceilingH - 1.06) * 0.5,
        )
        dummy.rotation.set(0, 0, s.angle)
        dummy.scale.set(1, 1, ceilingH - 1.06)
        dummy.updateMatrix()
        colInst.setMatrixAt(cIdx++, dummy.matrix)
      }
    }
    colInst.instanceMatrix.needsUpdate = true
    colInst.computeBoundingSphere()
    stationGroup.add(colInst)
  }

  // Translucent cutaway coffered ceiling slab (opaque in Front/Window, translucent in Chase/Orbit)
  const ceilingGeo = buildCurvedBandGeometry(
    samples,
    -boxHalfW - 0.2,
    boxHalfW + 0.2,
    stationZ + ceilingH - 0.2,
    stationZ + ceilingH + 0.22,
    1,
  )
  if (ceilingGeo) {
    const ceilMesh = new THREE.Mesh(tracker.trackGeo(ceilingGeo), materials.stationRoofCutaway)
    ceilMesh.renderOrder = 3
    stationGroup.add(ceilMesh)
  }

  // Suspended cutaway rim highlight around station roof perimeter
  for (const side of [-1, 1] as const) {
    const rimGeo = buildCurvedBandGeometry(
      samples,
      boxHalfW - 0.08,
      boxHalfW + 0.24,
      stationZ + ceilingH - 0.04,
      stationZ + ceilingH + 0.26,
      side,
    )
    if (rimGeo) {
      const rim = new THREE.Mesh(tracker.trackGeo(rimGeo), materials.cutRimAccent)
      rim.renderOrder = 4
      stationGroup.add(rim)
    }
  }

  // Suspended underground concourse station header sign (positioned cleanly inside ceiling soffit, no sky billboard)
  const rx = centerSample.x
  const ry = centerSample.y
  const headerZ = stationZ + ceilingH - 1.02
  const signOut = new THREE.Mesh(roofSignGeo, signMatFront)
  signOut.position.set(rx + centerSample.nx * 0.04, ry + centerSample.ny * 0.04, headerZ)
  signOut.rotation.order = 'ZXY'
  signOut.rotation.z = centerSample.angle + Math.PI / 2
  signOut.rotation.x = Math.PI / 2
  signOut.scale.set(0.86, 0.56, 1)
  stationGroup.add(signOut)

  const signIn = new THREE.Mesh(roofSignGeo, signMatFront)
  signIn.position.set(rx - centerSample.nx * 0.04, ry - centerSample.ny * 0.04, headerZ)
  signIn.rotation.order = 'ZXY'
  signIn.rotation.z = centerSample.angle - Math.PI / 2
  signIn.rotation.x = Math.PI / 2
  signIn.scale.set(0.86, 0.56, 1)
  stationGroup.add(signIn)

  const signCore = new THREE.Mesh(roofSignCoreGeo, sharedSignBackMat)
  signCore.position.set(rx, ry, headerZ)
  signCore.rotation.z = centerSample.angle
  signCore.scale.set(1, 0.86, 0.56)
  stationGroup.add(signCore)

  // Vertical interchange transfer shaft cue for stacked multi-level underground stations (e.g. Majestic lower tier)
  if (stationSpec?.levelIndex !== undefined && stationSpec.levelIndex > 0) {
    const shaftH = 7.4
    const shaftDummy = new THREE.Object3D()
    const shaftInst = new THREE.InstancedMesh(
      sharedGeos.transferShaftGeo,
      materials.transferShaft,
      2,
    )
    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const side = sIdx === 0 ? -1 : 1
      shaftDummy.position.set(
        centerSample.x + centerSample.nx * side * (boxHalfW + 1.85),
        centerSample.y + centerSample.ny * side * (boxHalfW + 1.85),
        stationZ + ceilingH + shaftH * 0.5 - 0.5,
      )
      shaftDummy.rotation.set(0, 0, centerSample.angle)
      shaftDummy.scale.set(1, 1, shaftH)
      shaftDummy.updateMatrix()
      shaftInst.setMatrixAt(sIdx, shaftDummy.matrix)
    }
    shaftInst.instanceMatrix.needsUpdate = true
    shaftInst.computeBoundingSphere()
    stationGroup.add(shaftInst)
  }
}
