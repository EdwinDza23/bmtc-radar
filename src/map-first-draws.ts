import type { Map as MapInstance } from 'maplibre-gl'

type Pass = { currentPass: string }
type DrawnLayer = { id: string; type: string }
type RenderLayer = (
  painter: unknown,
  tiles: unknown,
  layer: DrawnLayer,
  coords: readonly unknown[] | undefined,
  pass: Pass,
) => void
/** The parts of the map used here; `painter` is MapLibre's own and could change between versions. */
type LayeredMap = {
  painter?: { renderLayer?: RenderLayer }
  getCanvas(): HTMLCanvasElement
  on(event: 'render', listener: () => void): unknown
  triggerRepaint(): void
}

/** Layers drawn anew every frame. Others, such as the 3D trains, may draw a part only once. */
const REDRAWN_LAYERS = new Set(['background', 'circle', 'fill', 'line', 'symbol'])

/** Linking takes a few milliseconds even when the driver is idle. */
const LINKS_PER_FRAME = 2

/** Keeps a new shader program's first draw apart from any linking, for draws made in `drawLayer`. */
function watchPrograms(gl: WebGL2RenderingContext) {
  const { linkProgram, useProgram, drawElements } = gl
  const linkedThisFrame = new Set<WebGLProgram>()
  const neverDrawn = new Set<WebGLProgram>()
  let current: WebGLProgram | null = null
  let fence: WebGLSync | null = null
  let inLayer = false
  let layerDrew = false
  // The first frame has the driver set up the canvas, which linking would wait for just the same
  let firstDraw = true
  let skippedDraw = false

  gl.linkProgram = (program) => {
    if (inLayer) linkedThisFrame.add(program)
    linkProgram.call(gl, program)
  }
  gl.useProgram = (program) => {
    current = program
    useProgram.call(gl, program)
  }
  gl.drawElements = (...args) => {
    if (inLayer) layerDrew = true
    if (inLayer && current) {
      if (linkedThisFrame.has(current)) {
        skippedDraw = true
        return
      }
      if (neverDrawn.delete(current)) firstDraw = true
    }
    drawElements.apply(gl, args)
  }

  return {
    /** Returns whether there was anything to draw. */
    drawLayer(draw: () => void) {
      inLayer = true
      layerDrew = false
      try {
        draw()
      } finally {
        inLayer = false
      }
      return layerDrew
    },
    /** Whether linking now would make this frame long. Asking does not wait for the driver. */
    linkingIsSlow() {
      if (firstDraw || linkedThisFrame.size >= LINKS_PER_FRAME) return true
      if (!fence) return false
      const busy = gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.UNSIGNALED
      if (busy && !gl.isContextLost()) return true
      gl.deleteSync(fence)
      fence = null
      return false
    },
    /** Returns whether draws were left for the next frame. */
    endFrame() {
      for (const program of linkedThisFrame) neverDrawn.add(program)
      linkedThisFrame.clear()
      if (firstDraw) {
        if (fence) gl.deleteSync(fence)
        fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
        gl.flush()
      }
      const unfinished = skippedDraw
      firstDraw = false
      skippedDraw = false
      return unfinished
    },
  }
}

/**
 * Brings new map layers in over a few frames instead of all in one.
 *
 * Graphics drivers finish compiling a shader when it first draws, and linking another one waits for
 * that. A first map frame that links and draws layer after layer adds up those waits and freezes
 * the page. So a frame that links a shader leaves drawing with it to the next frame, and layers
 * that were never drawn hold back while the driver is compiling. Layers already on the map draw in
 * every frame, so nothing flickers.
 *
 * Does nothing if MapLibre no longer draws its layers this way.
 */
export function spreadFirstDraws(map: MapInstance) {
  const layered = map as unknown as LayeredMap
  const painter = layered.painter
  const renderLayer = painter?.renderLayer
  if (!painter || typeof renderLayer !== 'function') return
  const gl = layered.getCanvas().getContext('webgl2')
  if (!gl) return

  const programs = watchPrograms(gl)
  const drawnInPass = new Map<string, Set<string>>()
  let heldBack = false

  painter.renderLayer = (self, tiles, layer, coords, pass) => {
    const draw = () => renderLayer.call(painter, self, tiles, layer, coords, pass)
    if (!REDRAWN_LAYERS.has(layer.type)) {
      draw()
      return
    }
    let drawn = drawnInPass.get(pass.currentPass)
    if (!drawn) drawnInPass.set(pass.currentPass, (drawn = new Set()))
    if (drawn.has(layer.id)) {
      programs.drawLayer(draw)
      return
    }
    const mayDraw = coords?.length || layer.type === 'background'
    if (mayDraw && programs.linkingIsSlow()) {
      heldBack = true
      return
    }
    // Tiles can arrive with nothing in them for this layer; its first draw is then still ahead
    if (programs.drawLayer(draw)) drawn.add(layer.id)
  }

  layered.on('render', () => {
    const unfinished = programs.endFrame()
    if (unfinished || heldBack) layered.triggerRepaint()
    heldBack = false
  })
}
