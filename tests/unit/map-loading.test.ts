import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import type { Map as MapInstance } from 'maplibre-gl'
import { spreadFirstDraws } from '../../src/map-first-draws.ts'

const readJson = (path: string) =>
  JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'))

type FakeLayer = { id: string; type?: string; shaders: string[] }

/** A map that, like MapLibre, links a shader right before the first draw that needs it. */
function fakeMap(layers: FakeLayer[], firstFrame: string[] = []) {
  let onRender = () => {}
  let calls: string[] = []
  const linked = new Set<string>()
  const gl = {
    UNSIGNALED: 0,
    isContextLost: () => false,
    linkProgram: (shader: string) => void calls.push(`link ${shader}`),
    useProgram() {},
    drawElements: (shader: string) => void calls.push(`draw ${shader}`),
    fenceSync: () => ({}),
    deleteSync() {},
    flush() {},
    getSyncParameter: () => (map.driverBusy ? 0 : 1),
  }
  // The fakes take shader names where WebGL takes programs and numbers
  const context = gl as unknown as Record<string, (shader: string) => void>
  const map = {
    driverBusy: false,
    repaints: 0,
    painter: {
      renderLayer(_self: unknown, _tiles: unknown, layer: FakeLayer, coords: unknown[]) {
        if (!coords.length) return
        for (const shader of layer.shaders) {
          if (!linked.has(shader)) context.linkProgram!(shader)
          linked.add(shader)
          context.useProgram!(shader)
          context.drawElements!(shader)
        }
      },
    },
    getCanvas: () => ({ getContext: () => gl }),
    on(_event: string, listener: () => void) {
      onRender = listener
    },
    triggerRepaint() {
      map.repaints += 1
    },
    frame(withTiles = layers.map((layer) => layer.id)) {
      calls = []
      for (const layer of layers) {
        const coords = withTiles.includes(layer.id) ? [1] : []
        const draw = map.painter.renderLayer as (...args: unknown[]) => void
        draw(map.painter, null, { type: 'line', ...layer }, coords, { currentPass: 'translucent' })
      }
      onRender()
      return calls
    },
  }
  spreadFirstDraws(map as unknown as MapInstance)
  // The first frame only sets up the canvas
  assert.deepEqual(map.frame(), firstFrame)
  map.repaints = 0
  return map
}

test('new shaders are linked in one frame and first drawn in the next', () => {
  const map = fakeMap([
    { id: 'water', shaders: ['fill'] },
    { id: 'badges', type: 'symbol', shaders: ['icon', 'text'] },
  ])
  assert.deepEqual(map.frame(), ['link fill', 'link icon', 'link text'])
  assert.equal(map.repaints, 1)
  assert.deepEqual(map.frame(), ['draw fill', 'draw icon', 'draw text'])
  assert.deepEqual(map.frame(), ['draw fill', 'draw icon', 'draw text'])
  assert.equal(map.repaints, 1, 'asks for another frame only while something is left to draw')
})

test('new layers wait while the driver compiles, and drawn ones stay on the map', () => {
  const map = fakeMap([
    { id: 'water', shaders: ['fill'] },
    { id: 'roads', shaders: ['line'] },
  ])
  map.frame(['water'])
  assert.deepEqual(map.frame(), ['draw fill'], 'the first draw keeps the roads from linking')
  map.driverBusy = true
  assert.deepEqual(map.frame(), ['draw fill'])
  assert.equal(map.repaints, 3, 'keeps asking for frames until the driver is ready')
  map.driverBusy = false
  assert.deepEqual(map.frame(), ['draw fill', 'link line'])
  assert.deepEqual(map.frame(), ['draw fill', 'draw line'])
  assert.equal(map.repaints, 4)
})

test('a layer whose tiles were empty still waits for its first draw', () => {
  const roads: FakeLayer = { id: 'roads', shaders: [] }
  const map = fakeMap([{ id: 'water', shaders: ['fill'] }, roads])
  map.frame()
  map.frame()
  roads.shaders = ['line']
  map.driverBusy = true
  assert.deepEqual(map.frame(), ['draw fill'])
  map.driverBusy = false
  assert.deepEqual(map.frame(), ['draw fill', 'link line'])
})

test('a new layer whose shaders are ready draws at once', () => {
  const map = fakeMap([
    { id: 'lakes', shaders: ['fill'] },
    { id: 'parks', shaders: ['fill'] },
  ])
  map.frame(['lakes'])
  map.frame(['lakes'])
  assert.deepEqual(map.frame(), ['draw fill', 'draw fill'])
})

test('3D layers link and draw in the same frame, since they may draw a part only once', () => {
  const trains = { id: 'trains', type: 'custom', shaders: ['train'] }
  const map = fakeMap([trains], ['link train', 'draw train'])
  assert.deepEqual(map.frame(), ['draw train'])
  assert.equal(map.repaints, 0)
})

test('a map without the expected painter is left alone', () => {
  assert.doesNotThrow(() => spreadFirstDraws({} as MapInstance))
})

test('the recorded map shaders belong to the installed MapLibre', () => {
  assert.equal(
    readJson('src/map-shaders.json').maplibre,
    readJson('node_modules/maplibre-gl/package.json').version,
    'run `npm run build` and `npm run map:shaders` after updating maplibre-gl',
  )
})
