import * as THREE from 'three'
import type { MercatorCoordinate } from 'maplibre-gl'
import { createThreeResourceTracker, type ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import type { TrackElevationSampler } from '../metro/metro-elevation.ts'
import type { TrackFrameSample, TrackFrameSampler } from '../metro/metro-environment3d.ts'
import {
  METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS,
  METRO_TRACK_HALF_SPACING_METERS,
} from '../metro/metro-track-geometry.ts'
import {
  CHRISTMAS_TRACK_SNOW_ACCUMULATE_SEC,
  CHRISTMAS_TRACK_SNOW_BERM_RECOVERY_SEC,
  CHRISTMAS_TRACK_SNOW_CHUNK_METERS,
  CHRISTMAS_TRACK_SNOW_FIELD_SIZE,
  CHRISTMAS_TRACK_SNOW_FIELD_SIZE_COMPACT,
  CHRISTMAS_TRACK_SNOW_FIELD_STEP_SEC,
  CHRISTMAS_TRACK_SNOW_LIGHTING,
  CHRISTMAS_TRACK_SNOW_RECOVERY_SEC,
  CHRISTMAS_TRACK_SNOW_SCATTER_COMPACT_PARTICLES,
  CHRISTMAS_TRACK_SNOW_SCATTER_MAX_PARTICLES,
  CHRISTMAS_TRACK_SNOW_SCATTER_REDUCED_PARTICLES,
  CHRISTMAS_TRACK_SNOW_VISIBLE_COMPACT_METERS,
  CHRISTMAS_TRACK_SNOW_VISIBLE_METERS,
  CHRISTMAS_TRACK_SNOW_WAKE_DECAY_SEC,
  CHRISTMAS_TRACK_SNOW_WINDOW_METERS,
  CHRISTMAS_TRAIN_BERM_OUTER_RADIUS_METERS,
  CHRISTMAS_TRAIN_CAR_HALF_LENGTH_METERS,
  CHRISTMAS_TRAIN_CAR_HALF_WIDTH_METERS,
  CHRISTMAS_TRAIN_PLOW_LEAD_METERS,
} from './christmas-config.ts'

export type TrackSnowTrainCarInput = {
  lat: number
  lon: number
  bearing: number
  zMeters: number
  /** Optional pre-projected local X/Y meters relative to `frameOrigin` to avoid redundant projection. */
  localX?: number
  localY?: number
  /** Approximate forward speed in m/s (optional; derived from displacement when omitted). */
  speedMps?: number
  /** Stable identifier used to track velocity and lead/rear position across frames. */
  carKey: string
  /** True for the leading car in the consist's direction of travel. */
  isLead?: boolean
}

export type TrackSnowFieldSample = {
  /** 0 = untouched snow, 1 = fully cleared by passing train. */
  clear: number
  /** 0 = flat, 1 = plowed snow berm pushed beside train flanks. */
  berm: number
  /** 0 = calm, 1 = freshly disturbed powder wake. */
  wake: number
}

export type TrackSnowLegRegistration = {
  id: string
  group: THREE.Group
  anchor: MercatorCoordinate
  metres: number
  sampler: TrackFrameSampler
  elevSampler: TrackElevationSampler
  stationCenters: readonly number[]
}

/** Contiguous index range of a snow ribbon and the leg-local circle that contains it. */
export type TrackSnowChunk = {
  start: number
  count: number
  x: number
  y: number
  radius: number
}

export type TrackSnowMeshEntry = {
  id: string
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  anchor: MercatorCoordinate
  metres: number
  setVisible: (visible: boolean) => void
}

export type ChristmasTrackSnowOptions = {
  /** Optional external resource tracker; when omitted, an owned tracker is created and disposed on `dispose()`. */
  tracker?: ThreeResourceTracker
  /** Initial lighting preset. */
  lighting?: RideLightingMode
  /** Enables reduced-motion limits (fewer scatter particles, gentler dynamics). */
  reducedMotion?: boolean
  /** Enables compact/low-performance budgets (smaller heightfield & ribbon tessellation). */
  compact?: boolean
  /** Initial accumulation fraction in [0, 1]. Defaults to 0 so snow builds naturally. */
  initialAccumulation?: number
  /** Override heightfield resolution per side (power-of-two recommended). */
  fieldSize?: number
  /** Override sliding window world span in meters. */
  windowMeters?: number
  /** Seconds to accumulate from 0 to 1 when snowfall intensity is 1. */
  accumulateSec?: number
  /** Seconds for cleared path to recover from 1 to 0 when snowfall intensity is 1. */
  recoverySec?: number
  /** Deterministic PRNG seed for scatter spray variation. */
  seed?: number
}

export type ChristmasTrackSnowUpdateParams = {
  /** Elapsed time in seconds (monotonic). */
  timeSec: number
  /** Frame delta time in seconds. */
  dtSec: number
  /** Floating Mercator origin for the current render frame. */
  frameOrigin: MercatorCoordinate
  /** `frameOrigin.meterInMercatorCoordinateUnits()`. */
  frameMetres: number
  /** Active lighting mode. */
  lighting: RideLightingMode
  /** Whether snowfall is actively falling (synced with Phase 1 `christmas-snow3d.ts`). */
  snowfallActive: boolean
  /** Normalized snowfall intensity [0, 1]. */
  snowfallIntensity?: number
  /** Current reduced-motion flag. */
  reducedMotion?: boolean
  /** Active visible train cars (converted via `frameOrigin` without touching tracking logic). */
  cars: readonly TrackSnowTrainCarInput[]
  /** Drawing buffer height in pixels, for the size of scatter particles. */
  viewportHeight?: number
  /** Coordinate helper converting [lon, lat] to local meters relative to `frameOrigin`. */
  projectLonLat: (lon: number, lat: number) => { x: number; y: number }
}

export type ChristmasTrackSnowSystem = {
  /** Scatter particles group (added to worldGroup so it renders in frameOrigin space). */
  scatterGroup: THREE.Group
  scatterPoints: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>
  /** Snow ribbon of every registered leg. */
  readonly meshes: readonly THREE.Mesh[]
  /** Heightfield DataTexture shared across all registered leg snow ribbons. */
  fieldTexture: THREE.DataTexture
  /** Builds and attaches a snow ribbon mesh following a Metro corridor leg. */
  registerLeg: (leg: TrackSnowLegRegistration) => TrackSnowMeshEntry | null
  /** Advances accumulation, displacement, recovery, scatter particles, and shader uniforms. */
  update: (params: ChristmasTrackSnowUpdateParams) => void
  /** Samples the displacement heightfield at a fixed snow-grid meter position (for testing/diagnostics). */
  sampleFieldAtGridPos: (gx: number, gy: number) => TrackSnowFieldSample
  /** Current snow accumulation level in [0, 1]. */
  readonly accumulation: number
  /** Total count of scatter particles emitted over the lifetime of this system. */
  readonly emittedScatterCount: number
  /** Whether the system has been disposed. */
  readonly isDisposed: boolean
  /** Shows or hides all track snow meshes and scatter particles. */
  setVisible: (visible: boolean) => void
  /** Clears accumulated snow & displacement state while keeping GPU buffers allocated. */
  reset: () => void
  /** Deterministically disposes owned GPU resources (or detaches when external tracker is used). */
  dispose: () => void
  readonly stats: {
    fieldSize: number
    fieldMemoryBytes: number
    windowMeters: number
    cellSizeMeters: number
    registeredLegs: number
    maxScatterParticles: number
    activeScatterBudget: number
    totalVertices: number
  }
}

const TRACK_SNOW_VERTEX_SHADER = /* glsl */ `
  attribute float aLat;
  attribute float aArcDist;
  attribute float aExposure;

  uniform sampler2D uFieldTex;
  uniform vec2 uWindowCenter;
  uniform float uWindowMeters;
  uniform vec3 uLegToGrid;
  uniform float uAccumulation;
  uniform float uMaxSnowHeight;

  varying float vCoverage;
  varying float vClear;
  varying float vBerm;
  varying float vWake;
  varying float vArcDist;
  varying float vLat;
  varying float vExposure;

  float hashDrift(float arcDist, float lat) {
    float n1 = sin(arcDist * 0.17 + lat * 0.85) * 0.5 + 0.5;
    float n2 = cos(arcDist * 0.061 - lat * 0.43 + 1.7) * 0.5 + 0.5;
    return 0.82 + 0.34 * (n1 * 0.6 + n2 * 0.4);
  }

  void main() {
    vec2 gridPos = position.xy * uLegToGrid.z + uLegToGrid.xy;
    vec2 rel = gridPos - uWindowCenter;
    float halfWin = uWindowMeters * 0.5;
    float edgeDist = max(abs(rel.x), abs(rel.y));
    float windowFade = 1.0 - smoothstep(halfWin * 0.78, halfWin * 0.96, edgeDist);

    // Toroidal wrap UV matches world-locked CPU ring buffer with zero array copy / trail drift
    vec2 uv = fract(gridPos / uWindowMeters);
    vec3 fieldSample = texture2D(uFieldTex, uv).rgb * windowFade;

    float clearAmt = fieldSample.r;
    float bermAmt = fieldSample.g;
    float wakeAmt = fieldSample.b;

    float drift = hashDrift(aArcDist, aLat);
    float baseAccum = uAccumulation * aExposure * drift;

    // Slight crown over the central divider plinth (-0.36..+0.36m) separating GO & RETURN tracks
    float absLat = abs(aLat);
    float plinthMask = 1.0 - smoothstep(0.30, 0.58, absLat);
    float effectiveClear = clearAmt * mix(0.95, 0.16, plinthMask);

    // Subtle groove around steel rail heads (±2.1 ± 0.72m) so rails emerge cleanly through light snow
    float relTrack = abs(absLat - ${METRO_TRACK_HALF_SPACING_METERS.toFixed(2)});
    float railDist = abs(relTrack - 0.72);
    float railGroove = mix(0.28, 1.0, smoothstep(0.03, 0.18, railDist));
    // Protect central divider ridge from rail groove
    railGroove = mix(railGroove, 1.0, plinthMask);

    float residualSnow = baseAccum * (1.0 - effectiveClear);
    float bermSnow = bermAmt * uAccumulation * aExposure * 0.95;
    float coverage = clamp(residualSnow * railGroove + bermSnow * 0.85, 0.0, 1.35);

    vec3 displaced = position;
    float snowLift =
      residualSnow * mix(uMaxSnowHeight * 0.82, uMaxSnowHeight * 1.15, plinthMask) * railGroove +
      bermSnow * 0.11;
    // Keep zero-coverage snow flush so dry tracks never float or clip
    displaced.z += snowLift * smoothstep(0.0, 0.08, coverage);

    vCoverage = coverage;
    vClear = effectiveClear;
    vBerm = bermAmt * windowFade;
    vWake = wakeAmt * windowFade;
    vArcDist = aArcDist;
    vLat = aLat;
    vExposure = aExposure;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`

const TRACK_SNOW_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSnowColor;
  uniform vec3 uShadowTint;
  uniform vec3 uSparkleColor;
  uniform float uOpacity;
  uniform float uSparkleIntensity;
  uniform float uTime;

  varying float vCoverage;
  varying float vClear;
  varying float vBerm;
  varying float vWake;
  varying float vArcDist;
  varying float vLat;
  varying float vExposure;

  float grain(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
  }

  // Interpolated between cells, so the snow has no visible blocks up close
  float smoothGrain(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(grain(cell), grain(cell + vec2(1.0, 0.0)), f.x),
      mix(grain(cell + vec2(0.0, 1.0)), grain(cell + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    if (vCoverage < 0.02 || vExposure < 0.01) discard;

    // Subtle wind-packed shading + cool blue undertone in cleared ruts & beside berms
    float ridgeShade = smoothstep(0.05, 0.75, vBerm);
    float rutShade = smoothstep(0.15, 0.85, vClear) * (1.0 - ridgeShade);
    float n = smoothGrain(vec2(vArcDist * 2.2, vLat * 3.1));
    float micro = (n - 0.5) * 0.05;

    vec3 col = mix(uShadowTint, uSnowColor, clamp(0.45 + vCoverage * 0.45 + ridgeShade * 0.2 - rutShade * 0.25 + micro, 0.0, 1.0));

    // Crisp subtle glint on freshly disturbed snow crystals
    vec2 sparklePos = vec2(vArcDist * 4.7, vLat * 5.3);
    float sparkleHash = grain(floor(sparklePos));
    float sparkleDot = 1.0 - smoothstep(0.12, 0.5, length(fract(sparklePos) - 0.5));
    float sparkleWave = pow(max(0.0, sin(uTime * 2.4 + sparkleHash * 42.0)), 14.0);
    float sparkleMask = smoothstep(0.92, 0.995, sparkleHash) * (0.28 + 0.72 * vWake);
    col += uSparkleColor * sparkleWave * sparkleMask * sparkleDot * uSparkleIntensity;

    float featheredAlpha = smoothstep(0.02, 0.34, vCoverage) * uOpacity;
    if (featheredAlpha < 0.015) discard;
    gl_FragColor = vec4(col, featheredAlpha);
  }
`

const SCATTER_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aOrigin;
  attribute vec3 aVelocity;
  attribute float aSpawnTime;
  attribute float aLife;
  attribute float aSize;
  attribute float aSeed;

  uniform float uTime;
  uniform vec3 uGridToFrame;
  uniform float uGravity;
  uniform float uDrag;
  uniform float uViewportHeight;

  varying float vAlpha;
  varying float vSeed;

  void main() {
    float age = uTime - aSpawnTime;
    if (aLife <= 0.0 || age < 0.0 || age >= aLife) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      vAlpha = 0.0;
      vSeed = 0.0;
      return;
    }

    float tNorm = age / aLife;
    // Exponential air drag approximation: integrated displacement of velocity with drag
    float dragFactor = (1.0 - exp(-uDrag * age)) / max(0.01, uDrag);
    vec3 offset = aVelocity * dragFactor;
    offset.z -= 0.5 * uGravity * age * age;
    offset.x += sin(age * 4.2 + aSeed * 6.28318) * 0.22 * tNorm;
    offset.y += cos(age * 3.8 + aSeed * 5.13) * 0.22 * tNorm;

    vec3 localPos = aOrigin + uGridToFrame + offset;
    vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(localPos, 1.0);
    gl_Position = clipPos;

    // Same metres-to-pixels conversion as the falling snow
    float focal = length(vec3(projectionMatrix[0][1], projectionMatrix[1][1], projectionMatrix[2][1]));
    float pxPerMeter = focal * 0.5 * uViewportHeight / max(1e-6, clipPos.w);
    float screenScale = max(1.0, uViewportHeight / 900.0);
    gl_PointSize = clamp(
      aSize * (1.0 + tNorm * 0.9) * 0.32 * pxPerMeter,
      1.5 * screenScale,
      13.0 * screenScale
    );

    vAlpha = smoothstep(0.0, 0.14, tNorm) * (1.0 - smoothstep(0.45, 1.0, tNorm));
    vSeed = aSeed;
  }
`

const SCATTER_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;

  varying float vAlpha;
  varying float vSeed;

  void main() {
    if (vAlpha < 0.01) discard;
    vec2 centered = gl_PointCoord - vec2(0.5);
    float r = length(centered);
    if (r > 0.5) discard;
    float soft = smoothstep(0.5, 0.06, r);
    float alpha = soft * vAlpha * uOpacity * (0.78 + 0.22 * vSeed);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(uColor, alpha);
  }
`

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function modPos(n: number, m: number): number {
  const r = n % m
  return r < 0 ? r + m : r
}

function normalizeAngleDelta(delta: number): number {
  let d = delta
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}

/**
 * Adaptively samples a corridor leg for snow ribbon geometry, keeping dense spacing on
 * curves, ramps, and station approaches while excluding underground tunnel interiors.
 */
function sampleSnowCrossSections(
  sampler: TrackFrameSampler,
  elevSampler: TrackElevationSampler,
  stationCenters: readonly number[],
  compact: boolean,
): { frame: TrackFrameSample; metroZ: number; exposure: number; halfWidth: number }[][] {
  const total = sampler.totalLength
  if (total < 1) return []

  const baseStep = compact ? 11 : 6.5
  const curveStep = compact ? 6.5 : 3.5
  const distSet = new Set<number>([0, total])

  for (let d = baseStep; d < total; d += baseStep) {
    distSet.add(d)
  }
  for (const knot of elevSampler.knots) {
    if (knot.distMeters > 0 && knot.distMeters < total) {
      distSet.add(knot.distMeters)
    }
  }
  // Ensure clean transition rows around station platform boundaries (±28m..±34m)
  for (const sc of stationCenters) {
    for (const off of [-34, -28, 0, 28, 34]) {
      const sd = sc + off
      if (sd > 0 && sd < total) distSet.add(sd)
    }
  }

  // Refine curved segments so the snow ribbon hugs curved viaducts & parapets smoothly
  const initialSorted = [...distSet].sort((a, b) => a - b)
  for (let i = 0; i < initialSorted.length - 1; i++) {
    const d0 = initialSorted[i]!
    const d1 = initialSorted[i + 1]!
    const span = d1 - d0
    if (span <= curveStep * 1.1) continue
    const f0 = sampler.sampleAt(d0)
    const f1 = sampler.sampleAt(d1)
    const turn = Math.abs(normalizeAngleDelta(f1.angle - f0.angle))
    const dz = Math.abs(elevSampler.sampleAt(d1).metroZ - elevSampler.sampleAt(d0).metroZ)
    if (turn > 0.025 || dz > 0.12) {
      const subs = Math.min(8, Math.ceil(span / curveStep))
      for (let s = 1; s < subs; s++) {
        distSet.add(d0 + (span * s) / subs)
      }
    }
  }

  const sorted = [...distSet].sort((a, b) => a - b)
  const openHalfW = METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS - 0.18 // 4.12m (snug inside ±4.3m parapets)
  const stationHalfW = 3.84 // clears inner platform walls at ±3.95m with zero clipping

  const spans: {
    frame: TrackFrameSample
    metroZ: number
    exposure: number
    halfWidth: number
  }[][] = []
  let current: { frame: TrackFrameSample; metroZ: number; exposure: number; halfWidth: number }[] =
    []

  for (let i = 0; i < sorted.length; i++) {
    const d = sorted[i]!
    const elev = elevSampler.sampleAt(d)
    const isUnderground = elev.structure === 'underground' && elev.metroZ < -1.1

    if (isUnderground || elev.metroZ < -1.25) {
      if (current.length >= 2) spans.push(current)
      current = []
      continue
    }

    // Smooth fade out entering tunnel portals (-1.2m -> +1.35m)
    const portalExposure =
      elev.structure === 'underground' ? 0.0 : smoothstep(-0.9, 1.35, elev.metroZ)

    // Station canopy shelter & width clamping inside side-platform bays (±28m core, ±34m transition)
    let minStDist = Infinity
    for (let sIdx = 0; sIdx < stationCenters.length; sIdx++) {
      const distToSt = Math.abs(d - stationCenters[sIdx]!)
      if (distToSt < minStDist) minStDist = distToSt
    }
    const stationBlend = 1.0 - smoothstep(26, 34, minStDist)
    const canopyExposure = 1.0 - stationBlend * 0.62 // light windblown dusting between canopies
    const halfWidth = openHalfW + (stationHalfW - openHalfW) * stationBlend

    current.push({
      frame: sampler.sampleAt(d),
      metroZ: elev.metroZ,
      exposure: portalExposure * canopyExposure,
      halfWidth,
    })
  }

  if (current.length >= 2) spans.push(current)
  return spans
}

/**
 * Computes the snug vertical resting offset for snow over the viaduct deck profile:
 * central plinth divider (+0.148m), ballast/sleeper bed (+0.095m), outer deck shoulder (+0.062m).
 */
function computeBaseSurfaceOffsetZ(absLat: number): number {
  const plinthFactor = 1.0 - smoothstep(0.32, 0.56, absLat)
  const shoulderFactor = smoothstep(3.62, 3.92, absLat)
  const bedZ = 0.095 * (1.0 - shoulderFactor) + 0.062 * shoulderFactor
  return bedZ * (1.0 - plinthFactor) + 0.148 * plinthFactor
}

/**
 * Builds a single merged, subdivided, curved snow ribbon `BufferGeometry` following the
 * leg's viaduct deck, double tracks, curves, ramps, and station platform edges while
 * excluding underground tunnel sections. `userData.chunks` lists its `TrackSnowChunk` ranges in
 * draw order, so distant track can be skipped without extra draw calls.
 */
export function buildTrackSnowRibbonGeometry(params: {
  sampler: TrackFrameSampler
  elevSampler: TrackElevationSampler
  stationCenters: readonly number[]
  compact?: boolean
}): THREE.BufferGeometry | null {
  const { sampler, elevSampler, stationCenters, compact = false } = params
  const spans = sampleSnowCrossSections(sampler, elevSampler, stationCenters, compact)
  if (spans.length === 0) return null

  const latSegs = compact ? 8 : 12
  const cols = latSegs + 1

  const positions: number[] = []
  const aLat: number[] = []
  const aArcDist: number[] = []
  const aExposure: number[] = []
  const indices: number[] = []
  const chunks: TrackSnowChunk[] = []

  // Rows are evenly close to the centerline, so row centers plus the half width bound a chunk
  const closeChunk = (rows: (typeof spans)[number], from: number, to: number, start: number) => {
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (let r = from; r <= to; r++) {
      const { x, y } = rows[r]!.frame
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
    chunks.push({
      start,
      count: indices.length - start,
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      radius: Math.hypot(maxX - minX, maxY - minY) / 2 + METRO_DOUBLE_TRACK_DECK_HALF_WIDTH_METERS,
    })
  }

  let baseVertex = 0
  for (let sp = 0; sp < spans.length; sp++) {
    const rows = spans[sp]!
    let chunkRow = 0
    let chunkStart = indices.length
    for (let r = 0; r < rows.length; r++) {
      const { frame, metroZ, exposure, halfWidth } = rows[r]!
      for (let c = 0; c < cols; c++) {
        const u = (c / latSegs) * 2 - 1 // -1..+1
        const lat = u * halfWidth
        const x = frame.x + frame.nx * lat
        const y = frame.y + frame.ny * lat
        const z = metroZ + computeBaseSurfaceOffsetZ(Math.abs(lat))

        positions.push(x, y, z)
        aLat.push(lat)
        aArcDist.push(frame.distMeters)
        aExposure.push(exposure)
      }

      if (r > 0) {
        const prevRow = baseVertex + (r - 1) * cols
        const currRow = baseVertex + r * cols
        for (let c = 0; c < latSegs; c++) {
          // Winding produces +Z outward normal matching buildVariableZRibbon convention
          const i0 = prevRow + c
          const i1 = prevRow + c + 1
          const i2 = currRow + c
          const i3 = currRow + c + 1
          indices.push(i0, i1, i2, i1, i3, i2)
        }
        const chunkLength = frame.distMeters - rows[chunkRow]!.frame.distMeters
        if (chunkLength >= CHRISTMAS_TRACK_SNOW_CHUNK_METERS || r === rows.length - 1) {
          closeChunk(rows, chunkRow, r, chunkStart)
          chunkRow = r
          chunkStart = indices.length
        }
      }
    }
    baseVertex += rows.length * cols
  }

  if (indices.length === 0) return null

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('aLat', new THREE.Float32BufferAttribute(aLat, 1))
  geo.setAttribute('aArcDist', new THREE.Float32BufferAttribute(aArcDist, 1))
  geo.setAttribute('aExposure', new THREE.Float32BufferAttribute(aExposure, 1))
  geo.setIndex(indices)
  geo.userData.chunks = chunks
  geo.computeBoundingSphere()
  return geo
}

/**
 * Creates the Phase 2 GPU shader-driven Metro track snow accumulation, train displacement,
 * and scatter particle system. Shares the host Metro 3D scene and WebGLRenderer — never
 * creates another renderer and keeps all state separate from tracking/routing logic.
 */
export function createChristmasTrackSnowSystem(
  options: ChristmasTrackSnowOptions = {},
): ChristmasTrackSnowSystem {
  const ownsTracker = !options.tracker
  const tracker = options.tracker ?? createThreeResourceTracker()
  const compact = Boolean(options.compact)
  const initialReduced = Boolean(options.reducedMotion)
  const initialLighting: RideLightingMode = options.lighting ?? 'day'
  const lightPreset = CHRISTMAS_TRACK_SNOW_LIGHTING[initialLighting]

  const fieldSize = Math.max(
    32,
    Math.min(
      512,
      Math.floor(
        options.fieldSize ??
          (compact ? CHRISTMAS_TRACK_SNOW_FIELD_SIZE_COMPACT : CHRISTMAS_TRACK_SNOW_FIELD_SIZE),
      ),
    ),
  )
  const windowMeters = Math.max(60, options.windowMeters ?? CHRISTMAS_TRACK_SNOW_WINDOW_METERS)
  const cellSizeMeters = windowMeters / fieldSize
  const invCellSize = 1 / cellSizeMeters
  const halfFieldCells = Math.floor(fieldSize / 2)

  const accumulateSec = Math.max(1, options.accumulateSec ?? CHRISTMAS_TRACK_SNOW_ACCUMULATE_SEC)
  const clearRecoverySec = Math.max(1, options.recoverySec ?? CHRISTMAS_TRACK_SNOW_RECOVERY_SEC)
  const bermRecoverySec = Math.max(1, CHRISTMAS_TRACK_SNOW_BERM_RECOVERY_SEC)
  const wakeDecaySec = Math.max(0.5, CHRISTMAS_TRACK_SNOW_WAKE_DECAY_SEC)
  const visibleMeters = compact
    ? CHRISTMAS_TRACK_SNOW_VISIBLE_COMPACT_METERS
    : CHRISTMAS_TRACK_SNOW_VISIBLE_METERS

  const fieldData = new Uint8Array(fieldSize * fieldSize * 4)
  for (let i = 3; i < fieldData.length; i += 4) {
    fieldData[i] = 255
  }

  const fieldTexture = tracker.trackTex(
    new THREE.DataTexture(
      fieldData,
      fieldSize,
      fieldSize,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    ),
  )
  fieldTexture.name = 'christmas-track-snow-field'
  fieldTexture.magFilter = THREE.LinearFilter
  fieldTexture.minFilter = THREE.LinearFilter
  fieldTexture.wrapS = THREE.RepeatWrapping
  fieldTexture.wrapT = THREE.RepeatWrapping
  fieldTexture.generateMipmaps = false
  fieldTexture.flipY = false
  fieldTexture.unpackAlignment = 1
  fieldTexture.needsUpdate = true

  // Shared uniform objects synchronized once per frame across all leg ribbons
  const sharedWindowCenter = new THREE.Vector2(0, 0)
  const sharedSnowColor = new THREE.Color(lightPreset.snowColor)
  const sharedShadowTint = new THREE.Color(lightPreset.shadowTint)
  const sharedSparkleColor = new THREE.Color(lightPreset.sparkleColor)
  const sharedAccumulation = { value: clamp01(options.initialAccumulation ?? 0) }
  const sharedTime = { value: 0 }
  const sharedOpacity = { value: lightPreset.opacity }
  const sharedSparkleIntensity = { value: lightPreset.sparkleIntensity }
  const sharedMaxSnowHeight = { value: 0.145 }

  // Scatter particle ring buffer (pure GPU motion after emission)
  const maxScatterParticles = compact
    ? CHRISTMAS_TRACK_SNOW_SCATTER_COMPACT_PARTICLES
    : CHRISTMAS_TRACK_SNOW_SCATTER_MAX_PARTICLES
  const resolveScatterBudget = (reduced: boolean) =>
    reduced
      ? Math.min(maxScatterParticles, CHRISTMAS_TRACK_SNOW_SCATTER_REDUCED_PARTICLES)
      : maxScatterParticles
  let activeScatterBudget = resolveScatterBudget(initialReduced)
  let scatterCursor = 0
  let emittedScatterCount = 0

  const scatterOrigins = new Float32Array(maxScatterParticles * 3)
  const scatterVelocities = new Float32Array(maxScatterParticles * 3)
  const scatterSpawnTimes = new Float32Array(maxScatterParticles)
  const scatterLives = new Float32Array(maxScatterParticles)
  const scatterSizes = new Float32Array(maxScatterParticles)
  const scatterSeeds = new Float32Array(maxScatterParticles)
  const dummyPos = new Float32Array(maxScatterParticles * 3)
  scatterSpawnTimes.fill(-1000)

  const scatterGeo = tracker.trackGeo(new THREE.BufferGeometry())
  scatterGeo.setAttribute('position', new THREE.BufferAttribute(dummyPos, 3))
  const originAttr = new THREE.BufferAttribute(scatterOrigins, 3)
  const velAttr = new THREE.BufferAttribute(scatterVelocities, 3)
  const spawnAttr = new THREE.BufferAttribute(scatterSpawnTimes, 1)
  const lifeAttr = new THREE.BufferAttribute(scatterLives, 1)
  const sizeAttr = new THREE.BufferAttribute(scatterSizes, 1)
  const seedAttr = new THREE.BufferAttribute(scatterSeeds, 1)
  scatterGeo.setAttribute('aOrigin', originAttr)
  scatterGeo.setAttribute('aVelocity', velAttr)
  scatterGeo.setAttribute('aSpawnTime', spawnAttr)
  scatterGeo.setAttribute('aLife', lifeAttr)
  scatterGeo.setAttribute('aSize', sizeAttr)
  scatterGeo.setAttribute('aSeed', seedAttr)
  scatterGeo.setDrawRange(0, activeScatterBudget)

  const gridToFrameVec = new THREE.Vector3(0, 0, 0)
  const scatterMat = tracker.trackMat(
    new THREE.ShaderMaterial({
      name: 'christmas-track-snow-scatter-material',
      vertexShader: SCATTER_VERTEX_SHADER,
      fragmentShader: SCATTER_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      uniforms: {
        uTime: sharedTime,
        uGridToFrame: { value: gridToFrameVec },
        uGravity: { value: 4.8 },
        uDrag: { value: 2.3 },
        uViewportHeight: { value: 900 },
        uColor: { value: sharedSnowColor.clone() },
        uOpacity: { value: 0.72 },
      },
    }),
  )

  const scatterPoints = new THREE.Points(scatterGeo, scatterMat)
  scatterPoints.name = 'christmas-track-snow-scatter-points'
  scatterPoints.frustumCulled = false
  scatterPoints.castShadow = false
  scatterPoints.receiveShadow = false
  scatterPoints.renderOrder = 22

  const scatterGroup = new THREE.Group()
  scatterGroup.name = 'christmas-track-snow-scatter-group'
  scatterGroup.add(scatterPoints)

  const rand = createMulberry32(options.seed ?? 20261226)
  const registeredLegs: {
    id: string
    group: THREE.Group
    mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    anchor: MercatorCoordinate
    metres: number
    legToGrid: THREE.Vector3
    chunks: readonly TrackSnowChunk[]
    vertexCount: number
  }[] = []
  let totalVertices = 0

  let gridAnchor: MercatorCoordinate | undefined
  let gridAnchorMetres = 1
  let lastCenterCellX: number | undefined
  let lastCenterCellY: number | undefined
  let lastLighting: RideLightingMode = initialLighting
  let lastReduced = initialReduced
  let accumulation = sharedAccumulation.value
  let disposed = false

  // Fractional byte accumulators ensure frame-rate-independent decay on Uint8Array heightfield
  let clearDecayAccum = 0
  let bermDecayAccum = 0
  let wakeDecayAccum = 0
  // The field advances in fixed steps: scanning and uploading it every frame costs far more
  let fieldClockSec: number = CHRISTMAS_TRACK_SNOW_FIELD_STEP_SEC
  let fieldHasMarks = false
  let fieldDirty = false

  // Per-car velocity memory (separated cleanly from tracking/routing logic)
  const carHistory = new Map<string, { gx: number; gy: number; timeSec: number }>()
  const seenCarKeys = new Set<string>()
  let scatterEmissionAccum = 0

  const clearCellIndex = (texIdx: number) => {
    const o = texIdx * 4
    fieldData[o] = 0
    fieldData[o + 1] = 0
    fieldData[o + 2] = 0
    fieldData[o + 3] = 255
  }

  const clearAllFieldCells = () => {
    for (let i = 0; i < fieldSize * fieldSize; i++) {
      clearCellIndex(i)
    }
    fieldTexture.needsUpdate = true
  }

  const scrollClearExitedCells = (newCx: number, newCy: number): boolean => {
    if (lastCenterCellX === undefined || lastCenterCellY === undefined) {
      lastCenterCellX = newCx
      lastCenterCellY = newCy
      return false
    }
    const dx = newCx - lastCenterCellX
    const dy = newCy - lastCenterCellY
    if (dx === 0 && dy === 0) return false

    // If focus jumped across most of the window (e.g., switching trains), clear cleanly
    if (Math.abs(dx) >= halfFieldCells || Math.abs(dy) >= halfFieldCells) {
      clearAllFieldCells()
      lastCenterCellX = newCx
      lastCenterCellY = newCy
      return true
    }

    if (dx > 0) {
      const start = lastCenterCellX + halfFieldCells
      for (let c = start; c < start + dx; c++) {
        const tx = modPos(c, fieldSize)
        for (let ty = 0; ty < fieldSize; ty++) {
          clearCellIndex(ty * fieldSize + tx)
        }
      }
    } else if (dx < 0) {
      const start = newCx - halfFieldCells
      for (let c = start; c < start - dx; c++) {
        const tx = modPos(c, fieldSize)
        for (let ty = 0; ty < fieldSize; ty++) {
          clearCellIndex(ty * fieldSize + tx)
        }
      }
    }

    if (dy > 0) {
      const start = lastCenterCellY + halfFieldCells
      for (let r = start; r < start + dy; r++) {
        const ty = modPos(r, fieldSize)
        const rowOff = ty * fieldSize
        for (let tx = 0; tx < fieldSize; tx++) {
          clearCellIndex(rowOff + tx)
        }
      }
    } else if (dy < 0) {
      const start = newCy - halfFieldCells
      for (let r = start; r < start - dy; r++) {
        const ty = modPos(r, fieldSize)
        const rowOff = ty * fieldSize
        for (let tx = 0; tx < fieldSize; tx++) {
          clearCellIndex(rowOff + tx)
        }
      }
    }

    lastCenterCellX = newCx
    lastCenterCellY = newCy
    return true
  }

  const stampCarFootprint = (
    gx: number,
    gy: number,
    bearingDeg: number,
    speedMps: number,
    isLead: boolean,
  ): boolean => {
    const rad = (bearingDeg * Math.PI) / 180
    const fwdX = Math.sin(rad)
    const fwdY = Math.cos(rad)
    const rightX = Math.cos(rad)
    const rightY = -Math.sin(rad)

    const movingFactor = clamp01(speedMps / 6.0)
    const leadExtra = isLead ? CHRISTMAS_TRAIN_PLOW_LEAD_METERS * (0.35 + 0.65 * movingFactor) : 0
    const halfLenFwd = CHRISTMAS_TRAIN_CAR_HALF_LENGTH_METERS + leadExtra
    const halfLenBack = CHRISTMAS_TRAIN_CAR_HALF_LENGTH_METERS
    const bermOuter = CHRISTMAS_TRAIN_BERM_OUTER_RADIUS_METERS
    const clearInner = CHRISTMAS_TRAIN_CAR_HALF_WIDTH_METERS - 0.14
    const clearOuter = CHRISTMAS_TRAIN_CAR_HALF_WIDTH_METERS + 0.22

    // World AABB of rotated car footprint
    const extent = Math.max(halfLenFwd, halfLenBack) + 1.0
    const minCellX = Math.floor((gx - extent) * invCellSize)
    const maxCellX = Math.ceil((gx + extent) * invCellSize)
    const minCellY = Math.floor((gy - extent) * invCellSize)
    const maxCellY = Math.ceil((gy + extent) * invCellSize)

    const winCenterCellX = lastCenterCellX ?? Math.round(gx * invCellSize)
    const winCenterCellY = lastCenterCellY ?? Math.round(gy * invCellSize)
    let dirty = false

    for (let cy = minCellY; cy <= maxCellY; cy++) {
      if (Math.abs(cy - winCenterCellY) >= halfFieldCells - 1) continue
      const wy = (cy + 0.5) * cellSizeMeters
      const dy = wy - gy
      const rowOff = modPos(cy, fieldSize) * fieldSize

      for (let cx = minCellX; cx <= maxCellX; cx++) {
        if (Math.abs(cx - winCenterCellX) >= halfFieldCells - 1) continue
        const wx = (cx + 0.5) * cellSizeMeters
        const dx = wx - gx

        const along = dx * fwdX + dy * fwdY
        if (along > halfLenFwd || along < -halfLenBack) continue

        const absLat = Math.abs(dx * rightX + dy * rightY)
        if (absLat > bermOuter) continue

        // Smooth longitudinal taper at nose plow and tail end
        const frontFade =
          along > CHRISTMAS_TRAIN_CAR_HALF_LENGTH_METERS - 0.8
            ? 1.0 - smoothstep(CHRISTMAS_TRAIN_CAR_HALF_LENGTH_METERS - 0.8, halfLenFwd, along)
            : 1.0
        const backFade =
          along < -CHRISTMAS_TRAIN_CAR_HALF_LENGTH_METERS + 0.8
            ? smoothstep(-halfLenBack, -CHRISTMAS_TRAIN_CAR_HALF_LENGTH_METERS + 0.8, along)
            : 1.0
        const longMask = frontFade * backFade
        if (longMask <= 0.01) continue

        // Center swept groove (R)
        const clearVal = (1.0 - smoothstep(clearInner, clearOuter, absLat)) * longMask

        // Side plowed berm ridge (G): bell curve peaking just outside car skirt, 0 at 2.35m
        // Keeps adjacent parallel track center (4.2m away) completely untouched
        let bermVal = 0
        if (absLat >= 1.25 && absLat <= bermOuter) {
          const u = (absLat - 1.25) / (bermOuter - 1.25) // 0..1
          const ridge = Math.sin(u * Math.PI)
          const plowBoost = isLead && along > 2.5 ? 1.25 : 1.0
          bermVal = clamp01(ridge * ridge * 0.92 * longMask * plowBoost)
        }

        // Fresh disturbed wake powder (B)
        let wakeVal = 0
        if (movingFactor > 0.08 && absLat >= 1.05 && absLat <= bermOuter) {
          const u = (absLat - 1.05) / (bermOuter - 1.05)
          wakeVal = clamp01(Math.sin(u * Math.PI) * longMask * (0.35 + 0.65 * movingFactor))
        }

        const o = (rowOff + modPos(cx, fieldSize)) * 4
        const cByte = Math.round(clearVal * 255)
        const bByte = Math.round(bermVal * 255)
        const wByte = Math.round(wakeVal * 255)

        if (cByte > fieldData[o]!) {
          fieldData[o] = cByte
          dirty = true
        }
        if (bByte > fieldData[o + 1]!) {
          fieldData[o + 1] = bByte
          dirty = true
        }
        if (wByte > fieldData[o + 2]!) {
          fieldData[o + 2] = wByte
          dirty = true
        }
      }
    }

    return dirty
  }

  const emitScatterParticle = (
    gx: number,
    gy: number,
    gz: number,
    vx: number,
    vy: number,
    vz: number,
    timeSec: number,
    life: number,
    size: number,
  ) => {
    const idx = scatterCursor % activeScatterBudget
    scatterCursor = (scatterCursor + 1) % activeScatterBudget

    const i3 = idx * 3
    scatterOrigins[i3] = gx
    scatterOrigins[i3 + 1] = gy
    scatterOrigins[i3 + 2] = gz
    scatterVelocities[i3] = vx
    scatterVelocities[i3 + 1] = vy
    scatterVelocities[i3 + 2] = vz
    scatterSpawnTimes[idx] = timeSec
    scatterLives[idx] = life
    scatterSizes[idx] = size
    scatterSeeds[idx] = rand()
    emittedScatterCount++
  }

  const decayField = (dtSec: number, snowfallIntensity: number): boolean => {
    // Only refill cleared paths & settle plowed berms while snowfall is actively falling
    const refillScale = snowfallIntensity > 0 ? Math.max(0.2, snowfallIntensity) : 0
    if (refillScale > 0) {
      clearDecayAccum += (dtSec / clearRecoverySec) * refillScale * 255
      bermDecayAccum += (dtSec / bermRecoverySec) * refillScale * 255
    }
    wakeDecayAccum += (dtSec / wakeDecaySec) * 255

    const cStep = Math.floor(clearDecayAccum)
    const bStep = Math.floor(bermDecayAccum)
    const wStep = Math.floor(wakeDecayAccum)
    if (cStep === 0 && bStep === 0 && wStep === 0) return false

    clearDecayAccum -= cStep
    bermDecayAccum -= bStep
    wakeDecayAccum -= wStep

    if (!fieldHasMarks) return false

    let dirty = false
    let marks = 0
    const totalLen = fieldSize * fieldSize * 4
    for (let i = 0; i < totalLen; i += 4) {
      if (cStep > 0 && fieldData[i]! > 0) {
        fieldData[i] = fieldData[i]! > cStep ? fieldData[i]! - cStep : 0
        dirty = true
      }
      if (bStep > 0 && fieldData[i + 1]! > 0) {
        fieldData[i + 1] = fieldData[i + 1]! > bStep ? fieldData[i + 1]! - bStep : 0
        dirty = true
      }
      if (wStep > 0 && fieldData[i + 2]! > 0) {
        fieldData[i + 2] = fieldData[i + 2]! > wStep ? fieldData[i + 2]! - wStep : 0
        dirty = true
      }
      marks |= fieldData[i]! | fieldData[i + 1]! | fieldData[i + 2]!
    }
    fieldHasMarks = marks !== 0
    return dirty
  }

  const sampleFieldAtGridPos = (gx: number, gy: number): TrackSnowFieldSample => {
    const cx = Math.floor(gx * invCellSize)
    const cy = Math.floor(gy * invCellSize)
    const tx = modPos(cx, fieldSize)
    const ty = modPos(cy, fieldSize)
    const o = (ty * fieldSize + tx) * 4
    return {
      clear: (fieldData[o] ?? 0) / 255,
      berm: (fieldData[o + 1] ?? 0) / 255,
      wake: (fieldData[o + 2] ?? 0) / 255,
    }
  }

  const registerLeg: ChristmasTrackSnowSystem['registerLeg'] = (leg) => {
    if (disposed) return null
    const geo = buildTrackSnowRibbonGeometry({
      sampler: leg.sampler,
      elevSampler: leg.elevSampler,
      stationCenters: leg.stationCenters,
      compact,
    })
    if (!geo) return null

    tracker.trackGeo(geo)
    const legToGrid = new THREE.Vector3(0, 0, 1)

    const material = tracker.trackMat(
      new THREE.ShaderMaterial({
        name: `christmas-track-snow-material-${leg.id}`,
        vertexShader: TRACK_SNOW_VERTEX_SHADER,
        fragmentShader: TRACK_SNOW_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        uniforms: {
          uFieldTex: { value: fieldTexture },
          uWindowCenter: { value: sharedWindowCenter },
          uWindowMeters: { value: windowMeters },
          uLegToGrid: { value: legToGrid },
          uAccumulation: sharedAccumulation,
          uMaxSnowHeight: sharedMaxSnowHeight,
          uSnowColor: { value: sharedSnowColor },
          uShadowTint: { value: sharedShadowTint },
          uSparkleColor: { value: sharedSparkleColor },
          uOpacity: sharedOpacity,
          uSparkleIntensity: sharedSparkleIntensity,
          uTime: sharedTime,
        },
      }),
    )

    const mesh = new THREE.Mesh(geo, material)
    mesh.name = `christmas-track-snow-mesh-${leg.id}`
    mesh.castShadow = false
    mesh.receiveShadow = false
    mesh.renderOrder = 6
    leg.group.add(mesh)

    const vertexCount = geo.getAttribute('position')?.count ?? 0
    totalVertices += vertexCount
    registeredLegs.push({
      id: leg.id,
      group: leg.group,
      mesh,
      anchor: leg.anchor,
      metres: leg.metres,
      legToGrid,
      chunks: geo.userData.chunks as TrackSnowChunk[],
      vertexCount,
    })

    return {
      id: leg.id,
      mesh,
      anchor: leg.anchor,
      metres: leg.metres,
      setVisible(visible: boolean) {
        if (!disposed) mesh.visible = visible
      },
    }
  }

  const update: ChristmasTrackSnowSystem['update'] = ({
    timeSec,
    dtSec,
    frameOrigin,
    frameMetres,
    lighting,
    snowfallActive,
    snowfallIntensity = snowfallActive ? 1 : 0,
    reducedMotion = false,
    viewportHeight = 900,
    cars,
    projectLonLat,
  }) => {
    if (disposed) return

    const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(0.25, dtSec)) : 0
    sharedTime.value = timeSec
    scatterMat.uniforms.uViewportHeight!.value = viewportHeight

    if (!gridAnchor) {
      gridAnchor = frameOrigin
      gridAnchorMetres = Math.max(1e-12, frameMetres)
    }

    if (reducedMotion !== lastReduced) {
      lastReduced = reducedMotion
      activeScatterBudget = resolveScatterBudget(reducedMotion)
      scatterCursor = scatterCursor % activeScatterBudget
      scatterGeo.setDrawRange(0, activeScatterBudget)
    }

    if (lighting !== lastLighting) {
      lastLighting = lighting
      const p = CHRISTMAS_TRACK_SNOW_LIGHTING[lighting]
      sharedSnowColor.set(p.snowColor)
      sharedShadowTint.set(p.shadowTint)
      sharedSparkleColor.set(p.sparkleColor)
      sharedOpacity.value = p.opacity
      sharedSparkleIntensity.value = p.sparkleIntensity
      scatterMat.uniforms.uColor!.value.set(p.snowColor)
    }

    // Current frameOrigin expressed in fixed snow-grid meters
    const originGx = (frameOrigin.x - gridAnchor.x) / gridAnchorMetres
    const originGy = (gridAnchor.y - frameOrigin.y) / gridAnchorMetres
    sharedWindowCenter.set(originGx, originGy)
    gridToFrameVec.set(-originGx, -originGy, 0)

    // Keep leg-to-grid transforms synchronized with floating origin, and draw only nearby track
    for (let i = 0; i < registeredLegs.length; i++) {
      const entry = registeredLegs[i]!
      const legGx = (entry.anchor.x - gridAnchor.x) / gridAnchorMetres
      const legGy = (gridAnchor.y - entry.anchor.y) / gridAnchorMetres
      const legScale = entry.metres / gridAnchorMetres
      entry.legToGrid.set(legGx, legGy, legScale)

      const focusX = (frameOrigin.x - entry.anchor.x) / entry.metres
      const focusY = (entry.anchor.y - frameOrigin.y) / entry.metres
      const reach = visibleMeters / (entry.metres / frameMetres)
      let first = -1
      let end = 0
      for (const chunk of entry.chunks) {
        const limit = reach + chunk.radius
        if ((chunk.x - focusX) ** 2 + (chunk.y - focusY) ** 2 > limit * limit) continue
        if (first < 0) first = chunk.start
        end = chunk.start + chunk.count
      }
      entry.mesh.geometry.setDrawRange(Math.max(0, first), first < 0 ? 0 : end - first)
    }

    // Scroll toroidal window & clear exited strips
    const centerCellX = Math.round(originGx * invCellSize)
    const centerCellY = Math.round(originGy * invCellSize)
    if (scrollClearExitedCells(centerCellX, centerCellY)) fieldDirty = true

    // Gradual accumulation when snowfall is active
    if (snowfallActive && snowfallIntensity > 0) {
      const rateScale = reducedMotion ? 0.8 : 1.0
      accumulation = clamp01(
        accumulation + (safeDt / accumulateSec) * snowfallIntensity * rateScale,
      )
      sharedAccumulation.value = accumulation
    }

    // Gradual recovery of cleared ruts & plowed berms
    fieldClockSec += safeDt
    const stepField = fieldClockSec >= CHRISTMAS_TRACK_SNOW_FIELD_STEP_SEC
    if (stepField) {
      if (safeDt > 0 && decayField(fieldClockSec, snowfallActive ? snowfallIntensity : 0)) {
        fieldDirty = true
      }
      fieldClockSec = 0
    }

    // Stamp live train cars & emit snow scatter particles
    const halfWinCull = windowMeters * 0.5 + 24
    let emittedAny = false
    seenCarKeys.clear()
    const scatterRateScale = reducedMotion ? 0.25 : compact ? 0.55 : 1.0

    for (let i = 0; i < cars.length; i++) {
      const car = cars[i]!
      if (!Number.isFinite(car.lat) || !Number.isFinite(car.lon)) continue
      if (car.zMeters < -0.5) continue // Underground tunnel: no track snow displacement

      const rel =
        car.localX !== undefined && car.localY !== undefined
          ? { x: car.localX, y: car.localY }
          : projectLonLat(car.lon, car.lat)
      if (Math.abs(rel.x) > halfWinCull || Math.abs(rel.y) > halfWinCull) continue

      const gx = originGx + rel.x
      const gy = originGy + rel.y
      seenCarKeys.add(car.carKey)

      let speedMps = car.speedMps ?? 0
      const prev = carHistory.get(car.carKey)
      if (car.speedMps === undefined && prev && timeSec > prev.timeSec) {
        const dtHist = timeSec - prev.timeSec
        if (dtHist < 2.0) {
          const distMoved = Math.hypot(gx - prev.gx, gy - prev.gy)
          speedMps = Math.min(35, distMoved / Math.max(0.001, dtHist))
        }
      }
      carHistory.set(car.carKey, { gx, gy, timeSec })

      if (accumulation >= 0.015) {
        const isLead = Boolean(car.isLead)
        if (stepField && stampCarFootprint(gx, gy, car.bearing, speedMps, isLead)) {
          fieldDirty = true
          fieldHasMarks = true
        }

        // Scatter snow spray outward from plow corners & skirt when moving through snow
        if (speedMps >= 1.2 && accumulation >= 0.08 && safeDt > 0) {
          const rad = (car.bearing * Math.PI) / 180
          const fwdX = Math.sin(rad)
          const fwdY = Math.cos(rad)
          const rightX = Math.cos(rad)
          const rightY = -Math.sin(rad)
          const intensity = clamp01(speedMps / 14) * clamp01(accumulation * 1.4)
          const baseRate = (isLead ? 36 : 12) * intensity * scatterRateScale
          scatterEmissionAccum += baseRate * safeDt

          const count = Math.min(isLead ? 8 : 3, Math.floor(scatterEmissionAccum))
          if (count > 0) {
            scatterEmissionAccum -= count
            for (let p = 0; p < count; p++) {
              const side = rand() > 0.5 ? 1 : -1
              const alongOff = isLead
                ? CHRISTMAS_TRAIN_CAR_HALF_LENGTH_METERS - rand() * 3.8
                : (rand() - 0.5) * CHRISTMAS_TRAIN_CAR_HALF_LENGTH_METERS * 1.6
              const latOff = side * (CHRISTMAS_TRAIN_CAR_HALF_WIDTH_METERS + 0.05)

              const px = gx + fwdX * alongOff + rightX * latOff
              const py = gy + fwdY * alongOff + rightY * latOff
              const pz = car.zMeters + 0.16 + rand() * 0.25

              const lateralSpeed = side * (1.8 + rand() * 2.8) * (0.55 + 0.45 * intensity)
              const backSpeed = (-0.6 - rand() * 1.8) * intensity
              const upSpeed = (1.6 + rand() * 2.2) * (0.5 + 0.5 * intensity)

              const vx = rightX * lateralSpeed + fwdX * backSpeed
              const vy = rightY * lateralSpeed + fwdY * backSpeed
              const life = 0.55 + rand() * 0.55
              const size = 0.55 + rand() * 0.65

              emitScatterParticle(px, py, pz, vx, vy, upSpeed, timeSec, life, size)
              emittedAny = true
            }
          }
        }
      }
    }

    // Prune stale car history entries deterministically
    if (carHistory.size > seenCarKeys.size + 24) {
      for (const key of carHistory.keys()) {
        if (!seenCarKeys.has(key)) carHistory.delete(key)
      }
    }

    // Cells scrolled in between steps lie at the faded window edge, so they can wait too
    if (stepField && fieldDirty) {
      fieldTexture.needsUpdate = true
      fieldDirty = false
    }

    if (emittedAny) {
      originAttr.needsUpdate = true
      velAttr.needsUpdate = true
      spawnAttr.needsUpdate = true
      lifeAttr.needsUpdate = true
      sizeAttr.needsUpdate = true
      seedAttr.needsUpdate = true
    }
  }

  const setVisible = (visible: boolean) => {
    if (disposed) return
    scatterGroup.visible = visible
    for (let i = 0; i < registeredLegs.length; i++) {
      registeredLegs[i]!.mesh.visible = visible
    }
  }

  const reset = () => {
    if (disposed) return
    accumulation = clamp01(options.initialAccumulation ?? 0)
    sharedAccumulation.value = accumulation
    clearDecayAccum = 0
    bermDecayAccum = 0
    wakeDecayAccum = 0
    fieldClockSec = CHRISTMAS_TRACK_SNOW_FIELD_STEP_SEC
    fieldHasMarks = false
    scatterEmissionAccum = 0
    carHistory.clear()
    seenCarKeys.clear()
    scatterSpawnTimes.fill(-1000)
    spawnAttr.needsUpdate = true
    clearAllFieldCells()
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    scatterGroup.remove(scatterPoints)
    for (let i = 0; i < registeredLegs.length; i++) {
      const entry = registeredLegs[i]!
      entry.group.remove(entry.mesh)
    }
    registeredLegs.length = 0
    carHistory.clear()
    seenCarKeys.clear()
    if (ownsTracker) {
      tracker.disposeAll()
    }
  }

  return {
    scatterGroup,
    scatterPoints,
    get meshes() {
      return registeredLegs.map((entry) => entry.mesh)
    },
    fieldTexture,
    registerLeg,
    update,
    sampleFieldAtGridPos,
    get accumulation() {
      return accumulation
    },
    get emittedScatterCount() {
      return emittedScatterCount
    },
    get isDisposed() {
      return disposed
    },
    setVisible,
    reset,
    dispose,
    get stats() {
      return {
        fieldSize,
        fieldMemoryBytes: fieldData.byteLength,
        windowMeters,
        cellSizeMeters,
        registeredLegs: registeredLegs.length,
        maxScatterParticles,
        activeScatterBudget,
        totalVertices,
      }
    },
  }
}
