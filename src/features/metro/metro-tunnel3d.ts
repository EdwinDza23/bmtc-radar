import * as THREE from 'three'
import { createMeshBatcher, type ThreeResourceTracker } from '../../core/ride3d-utils.ts'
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

export const DEFAULT_TUNNEL_PROFILE: TunnelProfileSpec = {
  crossSection: 'twin_arch',
  interiorHeightMeters: 5.4,
  interiorHalfWidthMeters: 4.9,
  wallThicknessMeters: 0.55,
  lightSpacingMeters: 24,
  portalHeadwallHeightMeters: 1.35,
}

/** Rail elevation thresholds dividing the 4 transition zones (m relative to ground z = 0). */
export const TUNNEL_Z_EMBANKMENT_MAX = 2.8
export const TUNNEL_Z_EMBANKMENT_MIN = 0.45
export const TUNNEL_Z_PORTAL_CROSSING = -4.6
export const TUNNEL_Z_DEEP_BUILDING_CLEAR = -5.0

export type TunnelMaterials = {
  invert: THREE.MeshStandardMaterial
  /** Walls and roof, drawn from inside only: solid around the train, open to a camera above. */
  lining: THREE.MeshStandardMaterial
  /** Depth-only ground over closed tunnels, so surface views never see through the street. */
  groundLid: THREE.MeshBasicMaterial
  portalConcrete: THREE.MeshStandardMaterial
  portalFascia: THREE.MeshStandardMaterial
  walkway: THREE.MeshStandardMaterial
  stationWall: THREE.MeshStandardMaterial
  stationRoof: THREE.MeshStandardMaterial
  ledStrip: THREE.MeshStandardMaterial
  stationLed: THREE.MeshStandardMaterial
  guardrail: THREE.MeshStandardMaterial
}

export type TunnelMaterialController = {
  materials: TunnelMaterials
  applyLighting: (mode: RideLightingMode) => void
}

export type TunnelSharedGeometries = {
  ledFixture: THREE.BufferGeometry
  stationColumn: THREE.BufferGeometry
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
    ctx.fillStyle = '#cdd3d9'
    ctx.fillRect(0, 0, 256, 256)

    // Aggregate speckle for realistic bored precast concrete lining
    let s = 0x2f6e9a1b
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0
      return s / 4294967296
    }
    for (let i = 0; i < 260; i++) {
      const x = rand() * 256
      const y = rand() * 256
      const sz = 1 + rand() * 2.4
      ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.1)' : 'rgba(24,30,36,0.07)'
      ctx.fillRect(x, y, sz, sz)
    }

    // Precast TBM segmental ring joints
    ctx.fillStyle = 'rgba(20, 26, 32, 0.24)'
    for (let y = 0; y < 256; y += 32) {
      ctx.fillRect(0, y, 256, 2)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.06)'
      ctx.fillRect(0, y + 2, 256, 1)
      ctx.fillStyle = 'rgba(20, 26, 32, 0.24)'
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

  // Tunnel interiors never see daylight, so their finishes are the same in every lighting mode.
  const materials: TunnelMaterials = {
    invert: tracker.trackMat(
      new THREE.MeshStandardMaterial({ map: liningTex, color: 0x4c555e, roughness: 0.92 }),
    ),
    lining: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: liningTex,
        color: 0xc9d0d6,
        roughness: 0.86,
        side: THREE.BackSide,
      }),
    ),
    groundLid: tracker.trackMat(new THREE.MeshBasicMaterial({ colorWrite: false })),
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
    walkway: tracker.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xa3adb6, roughness: 0.82 }),
    ),
    stationWall: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: tileTex,
        color: 0xf2f5f8,
        roughness: 0.72,
        side: THREE.BackSide,
      }),
    ),
    stationRoof: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        map: liningTex,
        color: 0xd3dae0,
        roughness: 0.8,
        side: THREE.BackSide,
      }),
    ),
    ledStrip: tracker.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xeef6ff,
        emissive: 0xcbe4ff,
        emissiveIntensity: 1.6,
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

  const applyLighting = (mode: RideLightingMode) => {
    const [concrete, fascia] =
      mode === 'day'
        ? [0xc4cbd1, 0x243442]
        : mode === 'sunset'
          ? [0xa8a4aa, 0x202b36]
          : [0x455463, 0x1b2936]
    materials.portalConcrete.color.setHex(concrete)
    materials.portalFascia.color.setHex(fascia)
  }

  return { materials, applyLighting }
}

export function createTunnelSharedGeometries(
  tracker: ThreeResourceTracker,
): TunnelSharedGeometries {
  return {
    ledFixture: tracker.trackGeo(new THREE.BoxGeometry(0.18, 2.2, 0.08)),
    stationColumn: tracker.trackGeo(new THREE.BoxGeometry(0.55, 0.55, 1.0)),
  }
}

type TunnelSample = { frame: TrackFrameSample; elev: ElevationSample }

/**
 * Splits track samples into the spans matching `pred`, adding a sample at each exact boundary so
 * neighbouring structures meet (samples alone are up to 36 m apart and would leave open gaps).
 */
function spansWhere(
  samples: readonly TunnelSample[],
  sampler: TrackFrameSampler,
  elevSampler: TrackElevationSampler,
  pred: (elev: ElevationSample, distMeters: number) => boolean,
): TunnelSample[][] {
  const at = (d: number): TunnelSample => ({
    frame: sampler.sampleAt(d),
    elev: elevSampler.sampleAt(d),
  })
  const boundary = (insideDist: number, outsideDist: number): TunnelSample => {
    let inside = insideDist
    let outside = outsideDist
    for (let i = 0; i < 12; i++) {
      const mid = (inside + outside) / 2
      if (pred(elevSampler.sampleAt(mid), mid)) inside = mid
      else outside = mid
    }
    return at(inside)
  }
  const spans: TunnelSample[][] = []
  let current: TunnelSample[] | undefined
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!
    const d = s.frame.distMeters
    const prev = samples[i - 1]
    if (pred(s.elev, d)) {
      if (!current) {
        current = prev ? [boundary(d, prev.frame.distMeters)] : []
        spans.push(current)
      }
      current.push(s)
    } else if (current) {
      current.push(boundary(prev!.frame.distMeters, d))
      current = undefined
    }
  }
  return spans.filter((span) => span.length >= 2)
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
  const girth = [0]
  for (let j = 1; j < ringCount; j++) {
    const [a, b] = [profile[j - 1]!, profile[j]!]
    girth.push(girth[j - 1]! + Math.hypot(b[0] - a[0], b[1] - a[1]))
  }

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
      // Front-face normal; profiles drawn left to right over the track therefore face outward
      const nLat = -dZ
      const nZ = dLat
      const nLen = Math.hypot(nLat, nZ) || 1
      const wLat = nLat / nLen
      const wZ = nZ / nLen
      normals.push(frame.nx * wLat, frame.ny * wLat, wZ)
      uvs.push(girth[j]! / girth[ringCount - 1]!, v)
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

/** Solid wall across the track with an opening that exactly matches the tunnel lining. */
function buildTunnelMouthGeometry(
  profile: TunnelProfileSpec,
  halfWidth: number,
  bottom: number,
  top: number,
  thickness: number,
): THREE.BufferGeometry {
  const wall = new THREE.Shape([
    new THREE.Vector2(-halfWidth, bottom),
    new THREE.Vector2(halfWidth, bottom),
    new THREE.Vector2(halfWidth, top),
    new THREE.Vector2(-halfWidth, top),
  ])
  wall.holes.push(
    new THREE.Path(
      buildLiningProfile(
        profile.interiorHalfWidthMeters,
        profile.interiorHeightMeters,
        profile.crossSection,
      ).map(([x, z]) => new THREE.Vector2(x, z)),
    ),
  )
  const geo = new THREE.ExtrudeGeometry(wall, { depth: thickness, bevelEnabled: false })
  geo.translate(0, 0, -thickness / 2)
  geo.rotateX(Math.PI / 2)
  // Extruded UVs are in metres; one texture tile spans 8 m
  const uv = geo.getAttribute('uv')
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 8, uv.getY(i) / 8)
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

  const mouth = new THREE.Mesh(
    tracker.trackGeo(
      buildTunnelMouthGeometry(profile, totalOuterW, -0.25, headTopZ - metroZ, faceThick),
    ),
    materials.portalConcrete,
  )
  mouth.position.z = metroZ
  portalGroup.add(mouth)

  for (const side of [-1, 1] as const) {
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

  // Dark architectural portal fascia stripe framing the tunnel mouth
  const fasciaGeo = tracker.trackGeo(
    new THREE.BoxGeometry(halfW * 2 + 0.8, faceThick + 0.34, 0.52),
  )
  const fascia = new THREE.Mesh(fasciaGeo, materials.portalFascia)
  fascia.position.set(0, outwardSign * 0.04, metroZ + innerH + 0.21)
  portalGroup.add(fascia)

  // Top parapet cap across headwall width
  const capGeo = tracker.trackGeo(new THREE.BoxGeometry(totalOuterW * 2 + 0.35, faceThick + 0.45, 0.28))
  const cap = new THREE.Mesh(capGeo, materials.walkway)
  cap.position.set(0, 0, headTopZ + 0.14)
  portalGroup.add(cap)

  group.add(portalGroup)
}

function buildLiningProfile(
  halfW: number,
  innerH: number,
  crossSection: 'twin_arch' | 'box',
): [number, number][] {
  if (crossSection === 'box') {
    return [
      [-halfW, -0.15],
      [-halfW, innerH],
      [halfW, innerH],
      [halfW, -0.15],
    ]
  }
  // Smooth twin-track segmental concrete arch crown
  const crown = 1.35
  const pts: [number, number][] = [[-halfW, -0.15]]
  const steps = 10
  for (let i = 0; i <= steps; i++) {
    const theta = Math.PI * (1 - i / steps)
    pts.push([Math.cos(theta) * halfW, innerH - crown + Math.sin(theta) * crown])
  }
  pts.push([halfW, -0.15])
  return pts
}

/**
 * Builds complete Zone 2 (retained approach embankment), Zone 3 (sloped open U-trough ramp),
 * Zone 4 (portal headwalls + ground cutout collar), and continuous double-track tunnel shells
 * with emergency walkways and instanced LED lighting.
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
  let tunnelMeshCount = 0
  let portalCount = 0

  // ── Zone 2: Retained Approach Embankment (0.45m < metroZ < 2.8m) ──
  // Eliminates the floating viaduct gap between piers (metroZ >= 2.8m) and open ramp trough.
  const embankmentSpans = spansWhere(
    samples,
    sampler,
    elevSampler,
    (e) => e.metroZ > TUNNEL_Z_EMBANKMENT_MIN && e.metroZ < TUNNEL_Z_EMBANKMENT_MAX,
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
  const rampSpans = spansWhere(
    samples,
    sampler,
    elevSampler,
    (e) =>
      e.structure === 'underground' &&
      e.metroZ > TUNNEL_Z_PORTAL_CROSSING &&
      e.metroZ <= TUNNEL_Z_EMBANKMENT_MIN,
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
  const closedSpans = spansWhere(
    samples,
    sampler,
    elevSampler,
    (e, d) => e.metroZ <= TUNNEL_Z_PORTAL_CROSSING && !nearAnyStation(d, 27.9),
  )
  for (const span of spansWhere(
    samples,
    sampler,
    elevSampler,
    (e) => e.metroZ <= TUNNEL_Z_PORTAL_CROSSING,
  )) {
    const lidGeo = buildProfileShellGeometry(
      span.map((s) => ({ frame: s.frame, metroZ: -0.02 })),
      [
        [-9.6, 0],
        [9.6, 0],
      ],
    )
    if (lidGeo) {
      const lid = new THREE.Mesh(tracker.trackGeo(lidGeo), materials.groundLid)
      lid.renderOrder = -5
      group.add(lid)
    }
  }

  const liningProfile = buildLiningProfile(halfW, innerH, profile.crossSection)
  const invertProfile: [number, number][] = [
    [-halfW, -0.15],
    [halfW, -0.15],
  ]
  const ledSites: { x: number; y: number; z: number; angle: number }[] = []
  const lightStep = compact ? Math.max(36, profile.lightSpacingMeters * 1.5) : profile.lightSpacingMeters

  for (const span of closedSpans) {
    const shellSamples = span.map((s) => ({ frame: s.frame, metroZ: s.elev.metroZ }))
    const batch = createMeshBatcher(group, tracker)
    batch.add(buildProfileShellGeometry(shellSamples, invertProfile), materials.invert)
    batch.add(buildProfileShellGeometry(shellSamples, liningProfile), materials.lining)
    // Emergency evacuation walkways along both outer walls (above the 750V third rail)
    batch.add(
      buildProfileShellGeometry(shellSamples, [
        [-(halfW - 0.02), 0.88],
        [-3.92, 0.88],
        [-3.92, -0.15],
      ]),
      materials.walkway,
    )
    batch.add(
      buildProfileShellGeometry(shellSamples, [
        [3.92, -0.15],
        [3.92, 0.88],
        [halfW - 0.02, 0.88],
      ]),
      materials.walkway,
    )
    tunnelMeshCount += batch.flush()

    const spanStart = span[0]!.frame.distMeters
    const spanEnd = span[span.length - 1]!.frame.distMeters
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
  stationZ: number
  stationSpec?: MetroStationInfraSpec
  platformMat: THREE.Material
  edgeMat: THREE.Material
  tactileMat: THREE.Material
  signMatFront: THREE.Material
  signPlaneGeo: THREE.BufferGeometry
  pillarMat: THREE.Material
}): void {
  const {
    stationGroup,
    detailGroup,
    tracker,
    materials,
    sharedGeos,
    samples,
    stationZ,
    stationSpec,
    platformMat,
    edgeMat,
    tactileMat,
    signMatFront,
    signPlaneGeo,
    pillarMat,
  } = params

  if (samples.length < 2) return
  const platInner = METRO_PLATFORM_INNER_OFFSET_METERS
  const platOuter = METRO_PLATFORM_OUTER_OFFSET_METERS
  const ceilingH = stationSpec?.ceilingClearanceMeters ?? 5.6
  const layout = stationSpec?.platformLayout ?? 'side'
  const wallX = platOuter + 0.18
  const boxHalfW = layout === 'island' ? 5.6 : wallX

  const batch = createMeshBatcher(stationGroup, tracker)
  const band = (inner: number, outer: number, z0: number, z1: number, side: 1 | -1) =>
    buildCurvedBandGeometry(samples, inner, outer, stationZ + z0, stationZ + z1, side)

  // Concrete floor slab spanning full width beneath tracks & platforms
  batch.add(band(-boxHalfW - 0.35, boxHalfW + 0.35, -0.32, -0.02, 1), materials.invert)

  // Platforms (side platforms match ±2.1m tracks; island option kept parameterized safely)
  if (layout === 'island') {
    batch.add(band(-1.6, 1.6, 0, 1.06, 1), platformMat)
  } else {
    for (const side of [-1, 1] as const) {
      batch.add(band(platInner, platOuter, 0, 1.06, side), platformMat)
      batch.add(band(platInner - 0.03, platInner + 0.24, 1.04, 1.1, side), edgeMat)
      batch.add(band(platInner + 0.28, platInner + 0.56, 1.05, 1.09, side), tactileMat)
      // Line-identity colored accent band running along station wall
      batch.add(band(platOuter - 0.04, platOuter + 0.06, 3.42, 3.62, side), edgeMat)
      // Bright always-on neutral-white LED ceiling strips
      batch.add(
        band(platInner + 1.2, platInner + 1.55, ceilingH - 0.12, ceilingH - 0.02, side),
        materials.stationLed,
      )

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

  // Tiled side walls and ceiling, single-sided so the platforms stay visible from above
  const shellSamples = samples.map((s) => ({ frame: s, metroZ: stationZ }))
  const wallBottom = -0.18
  for (const wallProfile of [
    [
      [-boxHalfW, wallBottom],
      [-boxHalfW, ceilingH],
    ],
    [
      [boxHalfW, ceilingH],
      [boxHalfW, wallBottom],
    ],
  ] as [number, number][][]) {
    const wallGeo = buildProfileShellGeometry(shellSamples, wallProfile, 14)
    if (!wallGeo) continue
    // Tile texture runs along the wall with its dark dado at platform level
    const pos = wallGeo.getAttribute('position')
    const uv = wallGeo.getAttribute('uv')
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getY(i), (pos.getZ(i) - stationZ - wallBottom) / (ceilingH - wallBottom))
    }
    batch.add(wallGeo, materials.stationWall)
  }
  batch.add(
    buildProfileShellGeometry(shellSamples, [
      [-boxHalfW, ceilingH],
      [boxHalfW, ceilingH],
    ]),
    materials.stationRoof,
  )
  batch.flush()

  // End walls tie the wide station box into the tunnel mouth
  const endWallGeo = tracker.trackGeo(
    buildTunnelMouthGeometry(
      DEFAULT_TUNNEL_PROFILE,
      boxHalfW,
      -0.2,
      Math.max(ceilingH, DEFAULT_TUNNEL_PROFILE.interiorHeightMeters) + 0.1,
      0.55,
    ),
  )
  for (const endS of [samples[0]!, samples[samples.length - 1]!]) {
    const endWall = new THREE.Mesh(endWallGeo, materials.portalConcrete)
    endWall.position.set(endS.x, endS.y, stationZ)
    endWall.rotation.z = endS.angle
    stationGroup.add(endWall)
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
}
