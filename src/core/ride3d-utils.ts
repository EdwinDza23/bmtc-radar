import * as THREE from 'three'
import type { Map as MapInstance } from 'maplibre-gl'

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
