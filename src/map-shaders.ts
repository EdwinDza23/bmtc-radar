/** A graphics driver this slow would hold up the map's own compiling just as long. */
const LONGEST_WAIT_MS = 4000

/**
 * Compiles the opening map view's shaders in a worker while the map library downloads.
 *
 * MapLibre compiles each one on first use and freezes the page until it is done. The browser keeps
 * linked programs, so having them ready removes most of that wait. This is only a head start: with
 * missing or outdated shaders the map still draws, it just links its own.
 *
 * Resolves, and never rejects, once the map can be created without waiting for the graphics driver.
 */
export function warmMapShaders(): Promise<void> {
  return new Promise((resolve) => {
    let worker: Worker | undefined
    const finish = () => {
      worker?.terminate()
      resolve()
    }
    try {
      worker = new Worker(new URL('./map-shaders.worker.ts', import.meta.url), { type: 'module' })
    } catch {
      finish()
      return
    }
    worker.onmessage = finish
    worker.onerror = finish
    setTimeout(finish, LONGEST_WAIT_MS)
  })
}
