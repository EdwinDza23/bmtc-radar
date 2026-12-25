import * as THREE from 'three'
import type { MercatorCoordinate } from 'maplibre-gl'
import type { RideLightingMode } from '../../core/tracking.ts'

type Sky = {
  zenith: number
  horizon: number
  /** Light bounced up from the ground, as reflected in glass that faces down. */
  ground: number
  glow: number
  strength: number
  haze: number
  /** Share of light the haze has replaced one kilometre away. */
  hazeAtOneKm: number
  /** How much a shadow darkens the satellite photo, which already holds shadows of its own. */
  shadow: number
  /** Tones the midday satellite photo to the time of day; the map's own copy matches it. */
  photo: number
}

export const RIDE_SKIES: Record<RideLightingMode, Sky> = {
  day: {
    zenith: 0x5f93cf,
    horizon: 0xdbe6ec,
    ground: 0x5c6468,
    glow: 0xfff3dc,
    strength: 0.55,
    haze: 0xd3dde2,
    hazeAtOneKm: 0.34,
    shadow: 0.38,
    photo: 0xffffff,
  },
  sunset: {
    zenith: 0x54628f,
    horizon: 0xf0ad7c,
    ground: 0x5f5148,
    glow: 0xffc48c,
    strength: 0.5,
    haze: 0xd8b198,
    hazeAtOneKm: 0.42,
    shadow: 0.34,
    photo: 0xe6ccb8,
  },
  night: {
    zenith: 0x0d1626,
    horizon: 0x2b3850,
    ground: 0x14161b,
    glow: 0x2b3850,
    strength: 0.45,
    haze: 0x18243b,
    hazeAtOneKm: 0.4,
    shadow: 0.25,
    photo: 0x3c4660,
  },
}

/** Lamps of a ride's scene: light from the whole sky, the sun or moon, and a soft fill opposite. */
export const RIDE_LIGHTS: Record<
  RideLightingMode,
  {
    hemiSky: number
    hemiGround: number
    hemiIntensity: number
    sunColor: number
    sunIntensity: number
    sunPos: [number, number, number]
    fillIntensity: number
  }
> = {
  day: {
    hemiSky: 0xf1f7ff,
    hemiGround: 0x576659,
    hemiIntensity: 1.15,
    sunColor: 0xfff4e2,
    sunIntensity: 2.5,
    // Where the sun stood when the satellite photo was taken, so shadows fall the same way
    sunPos: [38, -55, 74],
    fillIntensity: 0.62,
  },
  sunset: {
    hemiSky: 0xe9e2e6,
    hemiGround: 0x4c4054,
    hemiIntensity: 0.8,
    sunColor: 0xffd3ab,
    sunIntensity: 2.2,
    sunPos: [-65, -18, 26],
    fillIntensity: 0.5,
  },
  night: {
    hemiSky: 0x6e8cb8,
    hemiGround: 0x1a2430,
    hemiIntensity: 0.75,
    sunColor: 0xa4c3ff,
    sunIntensity: 1.2,
    sunPos: [-25, -35, 55],
    fillIntensity: 0.35,
  },
}

/** How the satellite photo is lit: whatever lies in the photo's plane shares it. */
export type GroundLight = { tone: { value: THREE.Color }; shade: { value: number } }

export function createGroundLight(): GroundLight & { setMode: (mode: RideLightingMode) => void } {
  const tone = { value: new THREE.Color() }
  const shade = { value: 1 }
  return {
    tone,
    shade,
    setMode(mode) {
      const { photo, shadow } = RIDE_SKIES[mode]
      tone.value.setHex(photo)
      // The ground plane shades the photo in display colours
      shade.value = (1 - shadow) ** 2.2
    },
  }
}

const SHADOW_REACH_M = 170

export type RideAtmosphere = {
  setMode: (mode: RideLightingMode, renderer: THREE.WebGLRenderer) => void
  /** Keeps the shadow map on the train without letting shadow edges crawl. */
  follow: (frameOrigin: MercatorCoordinate, frameMetres: number, baseZ: number) => void
  /** 1 above ground, 0 inside the tunnels. */
  setDaylight: (share: number) => void
  setGroundVisible: (visible: boolean) => void
  /** Stops casting shadows without recompiling every material, for devices that cannot keep up. */
  dropShadows: (renderer: THREE.WebGLRenderer) => void
  dispose: () => void
}

/**
 * Sky reflections, haze and sun shadows for a scene drawn over MapLibre's flat ground. MapLibre draws
 * the satellite photo itself, so a clear plane on top of it carries the shadows and the haze.
 */
export function createRideAtmosphere(params: {
  scene: THREE.Scene
  sun: THREE.DirectionalLight
  compact: boolean
  /** Repeating noise that gives the blurred photo some grain close to the camera. */
  noise?: THREE.Texture
}): RideAtmosphere {
  const { scene, sun, compact, noise } = params
  const fog = new THREE.FogExp2(RIDE_SKIES.day.haze, 0)
  scene.fog = fog

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(30_000, 30_000),
    new THREE.ShadowMaterial({ depthWrite: false, fog: true }),
  )
  const drift = { value: new THREE.Vector2() }
  ground.material.onBeforeCompile = (shader) => {
    if (noise) {
      shader.uniforms.grainMap = { value: noise }
      shader.uniforms.grainDrift = drift
      shader.vertexShader = `varying vec2 vGrain;\n${shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvGrain = position.xy;',
      )}`
    }
    // The haze has to show on lit ground too, where the shadow material alone is fully clear
    const declared = noise
      ? 'uniform sampler2D grainMap; uniform vec2 grainDrift; varying vec2 vGrain;\n'
      : ''
    shader.fragmentShader =
      declared +
      shader.fragmentShader.replace(
        '#include <fog_fragment>',
        `float hazeShare = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
      ${
        noise
          ? `vec2 spot = vGrain + grainDrift;
      float near = smoothstep(55.0, 6.0, vFogDepth);
      float rough = texture2D(grainMap, spot * 0.37).r * 0.5 + texture2D(grainMap, spot * 0.11).b * 0.7 + texture2D(grainMap, spot * 0.9).g * 0.35;
      gl_FragColor.a = 1.0 - (1.0 - gl_FragColor.a) * (1.0 - near * 0.62 * smoothstep(0.45, 1.05, rough));`
          : ''
      }
      float clear = (1.0 - gl_FragColor.a) * (1.0 - hazeShare);
      gl_FragColor = vec4(fogColor * hazeShare / max(1.0 - clear, 0.0001), 1.0 - clear);`,
      )
  }
  ground.receiveShadow = true
  ground.renderOrder = -30
  ground.frustumCulled = false
  scene.add(ground)

  sun.castShadow = !compact
  const { camera, mapSize } = sun.shadow
  mapSize.set(1536, 1536)
  camera.left = camera.bottom = -SHADOW_REACH_M
  camera.right = camera.top = SHADOW_REACH_M
  camera.near = 1
  camera.far = 900
  camera.updateProjectionMatrix()
  sun.shadow.normalBias = 0.35
  sun.shadow.bias = -0.0004
  scene.add(sun.target)

  const sunDirection = new THREE.Vector3(0, 0, 1)
  const right = new THREE.Vector3()
  const up = new THREE.Vector3()
  const offset = new THREE.Vector3()
  const environments = new Map<RideLightingMode, THREE.WebGLRenderTarget>()
  let anchor: { x: number; y: number; metres: number } | undefined
  let strength = 1
  let shadows = true

  const environmentFor = (mode: RideLightingMode, renderer: THREE.WebGLRenderer) => {
    const existing = environments.get(mode)
    if (existing) return existing
    const sky = RIDE_SKIES[mode]
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(50, 32, 24),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          zenith: { value: new THREE.Color(sky.zenith) },
          horizon: { value: new THREE.Color(sky.horizon) },
          ground: { value: new THREE.Color(sky.ground) },
          glow: { value: new THREE.Color(sky.glow) },
          sun: { value: sunDirection.clone() },
        },
        vertexShader:
          'varying vec3 vAt; void main() { vAt = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `
          varying vec3 vAt;
          uniform vec3 zenith; uniform vec3 horizon; uniform vec3 ground; uniform vec3 glow; uniform vec3 sun;
          void main() {
            vec3 at = normalize(vAt);
            vec3 color = mix(horizon, zenith, pow(max(at.z, 0.0), 0.55));
            color = mix(color, ground, smoothstep(0.02, -0.12, at.z));
            float near = max(dot(at, sun), 0.0);
            color += glow * (0.35 * pow(near, 8.0) + 1.5 * pow(near, 180.0));
            gl_FragColor = vec4(color, 1.0);
          }`,
      }),
    )
    const skyScene = new THREE.Scene()
    skyScene.add(dome)
    const generator = new THREE.PMREMGenerator(renderer)
    const target = generator.fromScene(skyScene, 0, 0.1, 100)
    generator.dispose()
    dome.geometry.dispose()
    dome.material.dispose()
    environments.set(mode, target)
    return target
  }

  return {
    setMode(mode, renderer) {
      const sky = RIDE_SKIES[mode]
      sunDirection.copy(sun.position).normalize()
      // The same axes the shadow camera looks along
      right.set(0, 1, 0).cross(sunDirection).normalize()
      up.crossVectors(sunDirection, right)
      scene.environment = environmentFor(mode, renderer).texture
      strength = sky.strength
      scene.environmentIntensity = strength
      fog.color.setHex(sky.haze)
      fog.density = Math.sqrt(-Math.log(1 - sky.hazeAtOneKm)) / 1000
      ground.material.opacity = sky.shadow
    },
    follow(frameOrigin, frameMetres, baseZ) {
      anchor ??= { x: frameOrigin.x, y: frameOrigin.y, metres: frameMetres }
      offset.set(
        (frameOrigin.x - anchor.x) / anchor.metres,
        (anchor.y - frameOrigin.y) / anchor.metres,
        baseZ,
      )
      // The ground moves along with the ride, its grain must not
      drift.value.set(offset.x % 10_000, offset.y % 10_000)
      const texel = (2 * SHADOW_REACH_M) / sun.shadow.mapSize.x
      const snapRight = offset.dot(right) % texel
      const snapUp = offset.dot(up) % texel
      sun.target.position
        .set(0, 0, baseZ)
        .addScaledVector(right, -snapRight)
        .addScaledVector(up, -snapUp)
      sun.position.copy(sun.target.position).addScaledVector(sunDirection, 420)
    },
    setDaylight(share) {
      scene.environmentIntensity = strength * share
      sun.shadow.intensity = shadows ? share : 0
    },
    setGroundVisible(visible) {
      ground.visible = visible
    },
    dropShadows(renderer) {
      shadows = false
      sun.shadow.intensity = 0
      renderer.shadowMap.autoUpdate = false
    },
    dispose() {
      for (const target of environments.values()) target.dispose()
      environments.clear()
      scene.environment = null
      ground.geometry.dispose()
      ground.material.dispose()
      sun.shadow.dispose()
    },
  }
}
