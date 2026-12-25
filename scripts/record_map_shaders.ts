/**
 * Records the shader programs the opening map view compiles, in both themes, so the page can
 * compile them ahead of time (src/map-shaders.ts). Run after upgrading maplibre-gl or changing the
 * map's style or layers: npm run build && npm run map:shaders
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { preview } from 'vite'

type Recorder = { programs: [vertex: string, fragment: string][] }

const root = new URL('../', import.meta.url)
const { version } = JSON.parse(
  readFileSync(new URL('node_modules/maplibre-gl/package.json', root), 'utf8'),
) as { version: string }

const server = await preview({ preview: { host: '127.0.0.1', port: 4427, open: false } })
const browser = await chromium.launch({ channel: 'chrome' })
const programs = new Map<string, [string, string]>()
try {
  for (const colorScheme of ['light', 'dark'] as const) {
    const page = await browser.newPage({ colorScheme })
    await page.addInitScript(() => {
      const recorder: Recorder = { programs: [] }
      Object.assign(window, { shaderRecorder: recorder })
      const sources = new WeakMap<WebGLShader, string>()
      const { shaderSource, linkProgram } = WebGL2RenderingContext.prototype
      WebGL2RenderingContext.prototype.shaderSource = function (shader, source) {
        sources.set(shader, source)
        shaderSource.call(this, shader, source)
      }
      WebGL2RenderingContext.prototype.linkProgram = function (program) {
        const source = { vertex: '', fragment: '' }
        for (const shader of this.getAttachedShaders(program) ?? []) {
          const isVertex = this.getShaderParameter(shader, this.SHADER_TYPE) === this.VERTEX_SHADER
          source[isVertex ? 'vertex' : 'fragment'] = sources.get(shader) ?? ''
        }
        // The page's own warm-up links on a canvas that is never shown
        if ((this.canvas as HTMLCanvasElement).isConnected)
          recorder.programs.push([source.vertex, source.fragment])
        linkProgram.call(this, program)
      }
    })
    await page.goto(server.resolvedUrls!.local[0]!)
    await page.waitForSelector('.maplibregl-canvas')
    await page.waitForTimeout(8000)
    const mapBox = await page.locator('.maplibregl-map').boundingBox()
    if (!mapBox?.height) throw new Error(`The ${colorScheme} map has no visible area`)
    const recorded = await page.evaluate(
      () => (window as unknown as { shaderRecorder: Recorder }).shaderRecorder.programs,
    )
    if (!recorded.length) throw new Error(`The ${colorScheme} map compiled no shaders`)
    for (const program of recorded) programs.set(program.join('\0'), program)
    console.log(`${colorScheme}: ${recorded.length} programs`)
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
writeFileSync(
  new URL('src/map-shaders.json', root),
  `${JSON.stringify({ maplibre: version, programs: [...programs.values()] })}\n`,
)
console.log(`Wrote ${programs.size} programs for maplibre-gl ${version}`)
