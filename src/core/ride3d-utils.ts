import * as THREE from 'three'
import type { Map as MapInstance } from 'maplibre-gl'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

/**
 * Creates a Three.js WebGLRenderer attached to MapLibre's shared WebGL context
 * while preserving MapLibre's pixel-store flags.
 */
export function createMapLibreThreeRenderer(
  map: MapInstance,
  gl: WebGLRenderingContext | WebGL2RenderingContext,
): THREE.WebGLRenderer {
  const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL)
  const alpha = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  try {
    const renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl })
    renderer.autoClear = false
    renderer.outputColorSpace = THREE.SRGBColorSpace
    return renderer
  } finally {
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, alpha)
  }
}

export type ThreeResourceTracker = {
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T
  trackMat: <T extends THREE.Material>(m: T) => T
  trackTex: <T extends THREE.Texture>(t: T) => T
  disposeAll: () => void
}

/**
 * Tracks Three.js geometries, materials, and textures for deterministic disposal
 * when a MapLibre custom layer is removed.
 */
export function createThreeResourceTracker(): ThreeResourceTracker {
  const geometries: THREE.BufferGeometry[] = []
  const materials: THREE.Material[] = []
  const textures: THREE.Texture[] = []

  return {
    trackGeo<T extends THREE.BufferGeometry>(g: T): T {
      geometries.push(g)
      return g
    },
    trackMat<T extends THREE.Material>(m: T): T {
      materials.push(m)
      return m
    },
    trackTex<T extends THREE.Texture>(t: T): T {
      textures.push(t)
      return t
    },
    disposeAll() {
      for (const geometry of geometries) geometry.dispose()
      for (const material of materials) material.dispose()
      for (const texture of textures) texture.dispose()
      geometries.length = 0
      materials.length = 0
      textures.length = 0
    },
  }
}

/**
 * Collects static geometries and adds one merged mesh per material to `group` on flush.
 * Geometries sharing a material must have the same attributes.
 */
export function createMeshBatcher(group: THREE.Group, tracker: ThreeResourceTracker) {
  const byMaterial = new Map<THREE.Material, THREE.BufferGeometry[]>()
  return {
    add(geometry: THREE.BufferGeometry | null, material: THREE.Material) {
      if (!geometry) return
      const list = byMaterial.get(material)
      if (list) list.push(geometry)
      else byMaterial.set(material, [geometry])
    },
    /** Returns the number of meshes added. */
    flush(): number {
      const meshCount = byMaterial.size
      for (const [material, geometries] of byMaterial) {
        const merged = geometries.length === 1 ? geometries[0]! : mergeGeometries(geometries)
        merged.computeBoundingSphere()
        group.add(new THREE.Mesh(tracker.trackGeo(merged), material))
      }
      byMaterial.clear()
      return meshCount
    },
  }
}

export type SightlineClip = {
  /** Makes a material open up where it stands between the camera and the scene's origin. */
  apply: (material: THREE.Material) => void
  aim: (eye: THREE.Vector3, enabled: boolean) => void
}

/**
 * Cuts buildings and trees out of the line of sight to a vehicle at the scene's origin, so that an
 * outside camera never loses it behind a street front.
 */
export function createSightlineClip(): SightlineClip {
  const eye = { value: new THREE.Vector4() }
  return {
    apply(material) {
      const { onBeforeCompile } = material
      material.onBeforeCompile = (shader, renderer) => {
        onBeforeCompile.call(material, shader, renderer)
        shader.uniforms.sightEye = eye
        shader.vertexShader = `varying vec3 vSight;\n${shader.vertexShader.replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          vec4 sightPosition = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            sightPosition = instanceMatrix * sightPosition;
          #endif
          vSight = (modelMatrix * sightPosition).xyz;`,
        )}`
        shader.fragmentShader = `varying vec3 vSight; uniform vec4 sightEye;\n${shader.fragmentShader.replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
          if (sightEye.w > 0.5) {
            vec3 target = vec3(0.0, 0.0, 1.6);
            vec3 ray = sightEye.xyz - target;
            float t = clamp(dot(vSight - target, ray) / dot(ray, ray), 0.0, 1.0);
            float gap = distance(vSight, target + ray * t);
            float edge = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
            if (gap < 7.5 + 3.0 * edge) discard;
          }`,
        )}`
      }
      const { customProgramCacheKey } = material
      material.customProgramCacheKey = () => `${customProgramCacheKey.call(material)}:sightline`
    },
    aim(position, enabled) {
      eye.value.set(position.x, position.y, position.z, enabled ? 1 : 0)
    },
  }
}
