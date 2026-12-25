import * as THREE from 'three'
import { createThreeResourceTracker, type ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import {
  CHRISTMAS_SNOW_3D_MAX_PARTICLES,
  CHRISTMAS_SNOW_3D_VOLUME,
  CHRISTMAS_SNOW_LIGHTING,
  resolveSnowParticleBudget,
} from './christmas-config.ts'

export type ChristmasSnow3DOptions = {
  /** Maximum GPU particle count allocated in the buffer (clamped to safe limit). */
  particleCount?: number
  /** Local meter volume [widthX, depthY, heightZ] centered around the active frame origin. */
  volumeSize?: readonly [number, number, number]
  /** Initial lighting mode tint. */
  lighting?: RideLightingMode
  /** Initial reduced-motion preference. */
  reducedMotion?: boolean
  /** Deterministic PRNG seed. */
  seed?: number
  /** Optional external resource tracker; when omitted, an owned tracker is created and disposed on `dispose()`. */
  tracker?: ThreeResourceTracker
}

export type ChristmasSnow3DUpdateParams = {
  /** Elapsed time in seconds. */
  timeSec: number
  /** Current Metro 3D lighting mode. */
  lighting: RideLightingMode
  /** Active reduced-motion flag. */
  reducedMotion?: boolean
  /** World-space Z center in local meters (keeps snow centered vertically around train elevation). */
  baseZMeters?: number
  /** Metres the moving frame origin has travelled east/north, so flakes stay fixed in the world. */
  originXMeters?: number
  originYMeters?: number
  /** Drawing buffer height in pixels. */
  viewportHeight?: number
}

export type ChristmasSnow3DSystem = {
  group: THREE.Group
  points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>
  update: (params: ChristmasSnow3DUpdateParams) => void
  setVisible: (visible: boolean) => void
  dispose: () => void
  readonly isDisposed: boolean
  readonly isSnowing: boolean
  readonly snowfallIntensity: number
  readonly stats: {
    maxParticleCount: number
    activeParticleCount: number
    volumeSize: readonly [number, number, number]
  }
}

const SNOW_VERTEX_SHADER = /* glsl */ `
  #define FLAKE_METERS 0.38
  attribute float aSeed;
  attribute float aSize;
  attribute float aDrift;

  uniform float uTime;
  uniform vec3 uVolume;
  uniform float uSpeed;
  uniform float uDriftScale;
  uniform float uPointSizeScale;
  uniform float uBaseZ;
  uniform vec2 uOrigin;
  uniform float uViewportHeight;

  varying float vSeed;
  varying float vEdgeFade;

  void main() {
    vSeed = aSeed;

    float halfW = uVolume.x * 0.5;
    float halfD = uVolume.y * 0.5;
    float height = uVolume.z;

    // Continuous GPU fall along -Z (Metro 3D local space uses +Z up)
    float fallRate = (4.2 + aSeed * 5.8) * uSpeed;
    float zWrapped = mod(position.z - uTime * fallRate, height);
    if (zWrapped < 0.0) {
      zWrapped += height;
    }

    // Gentle sinusoidal horizontal sway
    float swayPhase = uTime * (0.45 + aDrift * 0.55) + aSeed * 6.2831853;
    float x = position.x - uOrigin.x + sin(swayPhase) * (1.8 + aDrift * 3.2) * uDriftScale;
    float y = position.y - uOrigin.y + cos(swayPhase * 0.78 + aSeed * 4.0) * (1.4 + aDrift * 2.6) * uDriftScale;

    x = mod(x + halfW, uVolume.x) - halfW;
    y = mod(y + halfD, uVolume.y) - halfD;

    vec3 localPos = vec3(x, y, zWrapped - height * 0.25 + uBaseZ);

    // Fade smoothly near every face of the wrapped volume to avoid popping
    float normZ = zWrapped / height;
    vEdgeFade = smoothstep(0.0, 0.14, normZ) * (1.0 - smoothstep(0.86, 1.0, normZ));
    vEdgeFade *= 1.0 - smoothstep(0.82, 1.0, max(abs(x) / halfW, abs(y) / halfD));

    vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(localPos, 1.0);
    gl_Position = clipPos;

    // MapLibre's clip w is in map pixels, not metres; dividing by the focal length cancels the scale
    float focal = length(vec3(projectionMatrix[0][1], projectionMatrix[1][1], projectionMatrix[2][1]));
    float pxPerMeter = focal * 0.5 * uViewportHeight / max(1e-6, clipPos.w);
    float screenScale = max(1.0, uViewportHeight / 900.0);
    gl_PointSize = clamp(
      aSize * uPointSizeScale * FLAKE_METERS * pxPerMeter,
      1.5 * screenScale,
      11.0 * screenScale
    );
  }
`

const SNOW_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uTime;

  varying float vSeed;
  varying float vEdgeFade;

  void main() {
    vec2 centered = gl_PointCoord - vec2(0.5);
    float r = length(centered);
    if (r > 0.5) discard;

    // Soft radial snowflake disc with subtle twinkle
    float disc = smoothstep(0.5, 0.08, r);
    float twinkle = 0.86 + 0.14 * sin(uTime * 1.9 + vSeed * 31.4159);
    float alpha = disc * uOpacity * vEdgeFade * twinkle;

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

/**
 * Creates a GPU-driven 3D snowfall particle system using Three.js `Points` and a custom
 * `ShaderMaterial`. Shares the host Metro 3D scene and WebGLRenderer — never creates a renderer.
 */
export function createChristmasSnowSystem(
  options: ChristmasSnow3DOptions = {},
): ChristmasSnow3DSystem {
  const ownsTracker = !options.tracker
  const tracker = options.tracker ?? createThreeResourceTracker()
  const volumeSize: readonly [number, number, number] =
    options.volumeSize ?? CHRISTMAS_SNOW_3D_VOLUME
  const [volW, volD, volH] = volumeSize
  const initialReduced = Boolean(options.reducedMotion)
  const requestedCount = options.particleCount ?? CHRISTMAS_SNOW_3D_MAX_PARTICLES
  const budget = resolveSnowParticleBudget(initialReduced, requestedCount)
  const maxCount = budget.maxCount
  let activeCount = budget.activeCount
  const initialLighting = options.lighting ?? 'day'
  const lightPreset = CHRISTMAS_SNOW_LIGHTING[initialLighting]
  const rand = createMulberry32(options.seed ?? 20261225)

  const positions = new Float32Array(maxCount * 3)
  const seeds = new Float32Array(maxCount)
  const sizes = new Float32Array(maxCount)
  const drifts = new Float32Array(maxCount)

  for (let i = 0; i < maxCount; i++) {
    positions[i * 3] = (rand() - 0.5) * volW
    positions[i * 3 + 1] = (rand() - 0.5) * volD
    positions[i * 3 + 2] = rand() * volH
    seeds[i] = rand()
    sizes[i] = 0.65 + rand() * 0.95
    drifts[i] = rand()
  }

  const geometry = tracker.trackGeo(new THREE.BufferGeometry())
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1))
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))
  geometry.setAttribute('aDrift', new THREE.BufferAttribute(drifts, 1))
  geometry.setDrawRange(0, activeCount)

  const material = tracker.trackMat(
    new THREE.ShaderMaterial({
      name: 'christmas-snow-3d-material',
      vertexShader: SNOW_VERTEX_SHADER,
      fragmentShader: SNOW_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      uniforms: {
        uTime: { value: 0 },
        uVolume: { value: new THREE.Vector3(volW, volD, volH) },
        uSpeed: { value: budget.speedMultiplier },
        uDriftScale: { value: budget.driftMultiplier },
        uPointSizeScale: { value: lightPreset.pointSizeScale },
        uBaseZ: { value: 0 },
        uOrigin: { value: new THREE.Vector2() },
        uViewportHeight: { value: 900 },
        uColor: { value: new THREE.Color(lightPreset.color) },
        uOpacity: { value: lightPreset.opacity },
      },
    }),
  )

  const points = new THREE.Points(geometry, material)
  points.name = 'christmas-snow-3d-points'
  points.frustumCulled = false
  points.castShadow = false
  points.receiveShadow = false
  points.renderOrder = 25

  const group = new THREE.Group()
  group.name = 'christmas-snow-3d-group'
  group.add(points)

  let lastLighting: RideLightingMode = initialLighting
  let lastReduced = initialReduced
  let disposed = false

  return {
    group,
    points,
    get isDisposed() {
      return disposed
    },
    get isSnowing() {
      return !disposed && group.visible && activeCount > 0
    },
    get snowfallIntensity() {
      if (disposed || !group.visible) return 0
      return Math.max(0, Math.min(1, activeCount / Math.max(1, maxCount)))
    },
    get stats() {
      return {
        maxParticleCount: maxCount,
        activeParticleCount: activeCount,
        volumeSize,
      }
    },
    update({
      timeSec,
      lighting,
      reducedMotion = false,
      baseZMeters = 0,
      originXMeters = 0,
      originYMeters = 0,
      viewportHeight = 900,
    }) {
      if (disposed) return
      const uniforms = material.uniforms
      uniforms.uTime!.value = timeSec
      uniforms.uBaseZ!.value = baseZMeters
      // The volume repeats, so the wrapped offset looks the same and keeps shader precision
      uniforms.uOrigin!.value.set(originXMeters % volW, originYMeters % volD)
      uniforms.uViewportHeight!.value = viewportHeight

      if (reducedMotion !== lastReduced) {
        lastReduced = reducedMotion
        const nextBudget = resolveSnowParticleBudget(reducedMotion, maxCount)
        activeCount = nextBudget.activeCount
        geometry.setDrawRange(0, activeCount)
        uniforms.uSpeed!.value = nextBudget.speedMultiplier
        uniforms.uDriftScale!.value = nextBudget.driftMultiplier
      }

      if (lighting !== lastLighting) {
        lastLighting = lighting
        const preset = CHRISTMAS_SNOW_LIGHTING[lighting]
        uniforms.uColor!.value.set(preset.color)
        uniforms.uOpacity!.value = preset.opacity
        uniforms.uPointSizeScale!.value = preset.pointSizeScale
      }
    },
    setVisible(visible: boolean) {
      if (disposed) return
      group.visible = visible
    },
    dispose() {
      if (disposed) return
      disposed = true
      group.remove(points)
      if (ownsTracker) {
        tracker.disposeAll()
      }
    },
  }
}
