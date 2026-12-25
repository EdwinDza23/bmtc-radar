import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import { CHRISTMAS_FESTIVE_LIGHTING } from './christmas-config.ts'

export const FESTIVE_BULB_COLORS = [0xff3b30, 0x35c759, 0xffc83d, 0x3f8cff, 0xfff0c8] as const
export const FESTIVE_WARM_WHITE = 0xffe2a0
export const FESTIVE_ICE_WHITE = 0xd8ecff

export type FestiveRandom = () => number

export function createFestiveRandom(seed: number): FestiveRandom {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Uniforms shared by every festive material, so one write per frame updates all of them. */
export type FestiveFrameUniforms = {
  uTime: { value: number }
  uTwinkle: { value: number }
  uEye: { value: THREE.Vector3 }
  uViewport: { value: THREE.Vector2 }
  uCore: { value: number }
  uHalo: { value: number }
  uLift: { value: number }
  uGlow: { value: number }
}

export function createFestiveFrameUniforms(lighting: RideLightingMode): FestiveFrameUniforms {
  const preset = CHRISTMAS_FESTIVE_LIGHTING[lighting]
  return {
    uTime: { value: 0 },
    uTwinkle: { value: 1 },
    uEye: { value: new THREE.Vector3(0, 0, 100) },
    uViewport: { value: new THREE.Vector2(1280, 800) },
    uCore: { value: preset.core },
    uHalo: { value: preset.halo },
    uLift: { value: preset.lift },
    uGlow: { value: preset.glow },
  }
}

export function applyFestiveLighting(frame: FestiveFrameUniforms, lighting: RideLightingMode) {
  const preset = CHRISTMAS_FESTIVE_LIGHTING[lighting]
  frame.uCore.value = preset.core
  frame.uHalo.value = preset.halo
  frame.uLift.value = preset.lift
  frame.uGlow.value = preset.glow
}

const inverseProjection = new THREE.Matrix4()
const eyeHomogeneous = new THREE.Vector4()

/**
 * Recovers the eye position from MapLibre's combined view-projection matrix: the eye is the one
 * point that projects to x = y = w = 0. Returns false when the matrix is not a perspective view.
 */
export function resolveProjectionEye(projection: THREE.Matrix4, target: THREE.Vector3): boolean {
  if (projection.determinant() === 0) return false
  inverseProjection.copy(projection).invert()
  eyeHomogeneous.set(0, 0, 1, 0).applyMatrix4(inverseProjection)
  if (eyeHomogeneous.w === 0) return false
  target.set(eyeHomogeneous.x, eyeHomogeneous.y, eyeHomogeneous.z).divideScalar(eyeHomogeneous.w)
  return Number.isFinite(target.x + target.y + target.z)
}

const LIGHT_VERTEX_SHADER = /* glsl */ `
  attribute vec2 aCorner;
  attribute vec3 aColor;
  attribute vec2 aLight; // x: bulb radius in metres, y: twinkle seed

  uniform float uTime;
  uniform float uTwinkle;
  uniform vec3 uEye;
  uniform vec2 uViewport;
  uniform vec2 uFadeRange;
  uniform float uOpacity;

  varying vec2 vCorner;
  varying vec3 vColor;
  varying float vStrength;

  void main() {
    vec4 local = vec4(position, 1.0);
    #ifdef USE_INSTANCING
      local = instanceMatrix * local;
    #endif
    vec4 world = modelMatrix * local;
    vec3 toEye = uEye - world.xyz;
    float dist = max(0.001, length(toEye));
    // Lift the bulb off its wall so the billboard is not cut by the surface behind it
    world.xyz += toEye / dist * min(0.16, dist * 0.1);
    vec4 clip = projectionMatrix * viewMatrix * world;

    float focal = length(vec3(projectionMatrix[0][1], projectionMatrix[1][1], projectionMatrix[2][1]));
    float pxPerMeter = focal * 0.5 * uViewport.y / max(1e-6, clip.w);
    float minPx = 1.2 * max(1.0, uViewport.y / 900.0);
    float corePx = clamp(aLight.x * pxPerMeter, minPx, 26.0 * minPx);
    clip.xy += aCorner * (corePx / 0.28) * 2.0 / uViewport * clip.w;
    gl_Position = clip;

    float wave = sin(uTime * (1.1 + aLight.y * 2.3) + aLight.y * 43.98);
    vStrength = uOpacity * (0.84 + 0.16 * wave * uTwinkle);
    vStrength *= 1.0 - smoothstep(uFadeRange.x, uFadeRange.y, dist);
    vCorner = aCorner;
    vColor = aColor;
  }
`

const LIGHT_FRAGMENT_SHADER = /* glsl */ `
  uniform float uCore;
  uniform float uHalo;

  varying vec2 vCorner;
  varying vec3 vColor;
  varying float vStrength;

  void main() {
    float r = length(vCorner);
    if (r >= 1.0 || vStrength < 0.01) discard;
    float core = (1.0 - smoothstep(0.2, 0.36, r)) * uCore;
    float halo = pow(1.0 - r, 2.4) * uHalo;
    vec3 bulb = mix(vColor, vec3(1.0), 0.3 * (1.0 - smoothstep(0.0, 0.24, r)));
    // Premultiplied: the bulb covers what is behind it, the halo only adds light
    gl_FragColor = vec4(bulb * core + vColor * halo * (1.0 - core), core) * vStrength;
  }
`

export type FestiveLightMaterial = THREE.ShaderMaterial & {
  uniforms: FestiveFrameUniforms & {
    uOpacity: { value: number }
    uFadeRange: { value: THREE.Vector2 }
  }
}

/** Billboarded fairy-light material. Lights are emissive sprites, never real Three.js lights. */
export function createFestiveLightMaterial(
  tracker: ThreeResourceTracker,
  frame: FestiveFrameUniforms,
  fadeRange: readonly [number, number],
): FestiveLightMaterial {
  const material = new THREE.ShaderMaterial({
    name: 'christmas-festive-lights',
    vertexShader: LIGHT_VERTEX_SHADER,
    fragmentShader: LIGHT_FRAGMENT_SHADER,
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    uniforms: {
      ...frame,
      uOpacity: { value: 1 },
      uFadeRange: { value: new THREE.Vector2(...fadeRange) },
    },
  })
  return tracker.trackMat(material) as unknown as FestiveLightMaterial
}

const CORNERS = [-1, -1, 1, -1, 1, 1, -1, 1] as const

/** Collects fairy lights into one indexed quad buffer (2 triangles per bulb, 1 draw call). */
export function createFestiveLightBuilder(maxLights = Infinity) {
  const positions: number[] = []
  const corners: number[] = []
  const colors: number[] = []
  const lights: number[] = []
  const indices: number[] = []
  let count = 0

  return {
    get count() {
      return count
    },
    get isFull() {
      return count >= maxLights
    },
    add(x: number, y: number, z: number, colorHex: number, radius: number, seed: number) {
      if (count >= maxLights) return
      const base = count * 4
      for (let i = 0; i < 4; i++) {
        positions.push(x, y, z)
        corners.push(CORNERS[i * 2]!, CORNERS[i * 2 + 1]!)
        colors.push((colorHex >> 16) & 255, (colorHex >> 8) & 255, colorHex & 255)
        lights.push(radius, seed)
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
      count++
    },
    build(tracker: ThreeResourceTracker): THREE.BufferGeometry {
      const geometry = tracker.trackGeo(new THREE.BufferGeometry())
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      geometry.setAttribute('aCorner', new THREE.Int8BufferAttribute(corners, 2))
      geometry.setAttribute('aColor', new THREE.Uint8BufferAttribute(colors, 3, true))
      geometry.setAttribute('aLight', new THREE.Float32BufferAttribute(lights, 2))
      geometry.setIndex(indices)
      geometry.computeBoundingSphere()
      return geometry
    },
  }
}

export type FestiveLightBuilder = ReturnType<typeof createFestiveLightBuilder>

/** Builds the light mesh for a finished builder; lights draw after all solid geometry. */
export function createFestiveLightMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  name: string,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = name
  mesh.renderOrder = 24
  return mesh
}

export type FestiveSolidMaterial = THREE.MeshStandardMaterial

/**
 * Vertex-colored prop material lit by the scene's existing lights. `aGlow` marks emissive parts.
 * With `gallop`, vertices tagged by `aLeg` (hip y, phase, 1) swing around the hip on the GPU.
 */
export function createFestiveSolidMaterial(
  tracker: ThreeResourceTracker,
  frame: FestiveFrameUniforms,
  options: { fadeable?: boolean; gallop?: { value: number } } = {},
): FestiveSolidMaterial {
  const { fadeable = false, gallop } = options
  const material = new THREE.MeshStandardMaterial({
    name: gallop ? 'christmas-festive-gallop' : 'christmas-festive-solid',
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.06,
    // Hashed alpha fades without sorting or depth artifacts, and always compiles the same program
    alphaHash: fadeable,
  })
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uLift = frame.uLift
    shader.uniforms.uGlow = frame.uGlow
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aGlow;\nvarying float vGlow;' +
          (gallop ? '\nattribute vec3 aLeg;\nuniform float uGallop;' : ''),
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvGlow = aGlow;' +
          (gallop
            ? `
        float stride = uGallop + instanceMatrix[3].y * 0.9 + instanceMatrix[3].x;
        if (aLeg.z > 0.5) {
          float swing = 0.62 * sin(stride + aLeg.y);
          float cs = cos(swing);
          float sn = sin(swing);
          vec2 hip = vec2(aLeg.x, 0.92);
          vec2 rel = transformed.yz - hip;
          transformed.yz = hip + vec2(rel.x * cs - rel.y * sn, rel.x * sn + rel.y * cs);
        }
        transformed.z += 0.06 * sin(stride * 1.0 + 0.8);`
            : ''),
      )
    if (gallop) shader.uniforms.uGallop = gallop
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying float vGlow;\nuniform float uLift;\nuniform float uGlow;',
      )
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * (uLift + vGlow * uGlow);',
      )
  }
  material.customProgramCacheKey = () => `christmas-festive-solid:${gallop ? 'gallop' : 'static'}`
  return tracker.trackMat(material)
}

const partColor = new THREE.Color()

/** Collects vertex-colored primitives and merges them into one geometry. */
export function createFestiveSolidBuilder(options: { legs?: boolean } = {}) {
  const parts: THREE.BufferGeometry[] = []
  return {
    get partCount() {
      return parts.length
    },
    add(
      source: THREE.BufferGeometry,
      colorHex: number,
      extra: { glow?: number; leg?: readonly [number, number]; tipColorHex?: number } = {},
    ) {
      const geometry = source.index ? source.toNonIndexed() : source
      if (geometry !== source) source.dispose()
      geometry.deleteAttribute('uv')
      const position = geometry.getAttribute('position')
      const count = position.count
      const colors = new Float32Array(count * 3)
      partColor.setHex(colorHex).toArray(colors, 0)
      for (let i = 1; i < count; i++) colors.copyWithin(i * 3, 0, 3)
      if (extra.tipColorHex !== undefined) {
        // Tint the highest ring, e.g. snow settled on the top of each tree tier
        geometry.computeBoundingBox()
        const top = geometry.boundingBox!.max.z
        partColor.setHex(extra.tipColorHex)
        for (let i = 0; i < count; i++) {
          if (position.getZ(i) > top - 0.05) partColor.toArray(colors, i * 3)
        }
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      geometry.setAttribute(
        'aGlow',
        new THREE.BufferAttribute(new Float32Array(count).fill(extra.glow ?? 0), 1),
      )
      if (options.legs) {
        const legs = new Float32Array(count * 3)
        if (extra.leg) for (let i = 0; i < count; i++) legs.set([...extra.leg, 1], i * 3)
        geometry.setAttribute('aLeg', new THREE.BufferAttribute(legs, 3))
      }
      parts.push(geometry)
    },
    build(tracker: ThreeResourceTracker): THREE.BufferGeometry {
      const merged = tracker.trackGeo(mergeGeometries(parts))
      for (const part of parts) part.dispose()
      parts.length = 0
      merged.computeBoundingSphere()
      return merged
    },
  }
}

export type FestiveSolidBuilder = ReturnType<typeof createFestiveSolidBuilder>

/** Thin cylinder between two points, used for struts, reins, poles, antlers, and legs. */
export function createRodGeometry(
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  radius: number,
  endRadius = radius,
  sides = 5,
): THREE.BufferGeometry {
  const a = new THREE.Vector3(...from)
  const b = new THREE.Vector3(...to)
  const direction = b.clone().sub(a)
  const length = direction.length()
  const geometry = new THREE.CylinderGeometry(endRadius, radius, length, sides, 1)
  geometry.applyQuaternion(
    new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      direction.divideScalar(length || 1),
    ),
  )
  geometry.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2)
  return geometry
}

/** Upright cone standing on z = `baseZ`. */
export function createUprightCone(radius: number, height: number, baseZ: number, sides = 8) {
  const geometry = new THREE.ConeGeometry(radius, height, sides, 1)
  geometry.rotateX(Math.PI / 2)
  geometry.translate(0, 0, baseZ + height / 2)
  return geometry
}

/** Two crossed five-point stars, so the lantern reads as a star from every side. */
export function addFestiveStar(
  solids: FestiveSolidBuilder,
  x: number,
  y: number,
  z: number,
  radius: number,
  colorHex: number,
) {
  const shape = new THREE.Shape()
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? radius : radius * 0.42
    const angle = Math.PI / 2 + (i * Math.PI) / 5
    if (i === 0) shape.moveTo(r * Math.cos(angle), r * Math.sin(angle))
    else shape.lineTo(r * Math.cos(angle), r * Math.sin(angle))
  }
  for (const yaw of [0, Math.PI / 2]) {
    const star = new THREE.ExtrudeGeometry(shape, {
      depth: radius * 0.16,
      bevelEnabled: false,
    })
    star.translate(0, 0, radius * -0.08)
    star.rotateX(Math.PI / 2)
    star.rotateZ(yaw)
    star.translate(x, y, z)
    solids.add(star, colorHex, { glow: 1 })
  }
}
