import type * as THREE from 'three'

type Program = { isReady: () => boolean }
type Renderer = Pick<THREE.WebGLRenderer, 'compile' | 'properties' | 'render'>

/** A driver that never reports back must not keep part of the scene hidden. */
const GIVE_UP_MS = 4_000

/**
 * Draws a scene without stopping the page while the browser translates its shaders. Something new
 * is compiled in the background and appears as soon as it is ready, typically within a second.
 */
export function createShaderGate(now: () => number = () => performance.now()) {
  const ready = new WeakMap<THREE.Object3D, THREE.Material | THREE.Material[]>()
  const pending = new WeakMap<THREE.Object3D, { programs: Program[]; since: number }>()

  return {
    render(renderer: Renderer, scene: THREE.Scene, camera: THREE.Camera) {
      const held: THREE.Object3D[] = []
      scene.traverseVisible((object) => {
        const { material } = object as THREE.Mesh
        if (!material || ready.get(object) === material) return
        let wait = pending.get(object)
        if (!wait) {
          renderer.compile(object, camera, scene)
          const programs = [material].flat().flatMap((one) => {
            const { currentProgram } = renderer.properties.get(one) as { currentProgram?: Program }
            return currentProgram ? [currentProgram] : []
          })
          wait = { programs, since: now() }
          pending.set(object, wait)
        }
        if (wait.programs.every((p) => p.isReady()) || now() - wait.since > GIVE_UP_MS) {
          ready.set(object, material)
          pending.delete(object)
        } else {
          held.push(object)
        }
      })
      for (const object of held) object.visible = false
      renderer.render(scene, camera)
      for (const object of held) object.visible = true
    },
  }
}
