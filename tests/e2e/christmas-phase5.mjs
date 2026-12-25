/**
 * Christmas Mode production audit: performance, resource lifecycle, visuals, and accessibility.
 *
 *   node tests/e2e/christmas-phase5.mjs [perf] [hitch] [lifecycle] [visual] [a11y]
 *
 * CHRISTMAS_DIST            build folder to audit (default `dist`)
 * CHRISTMAS_GPU=software    SwiftShader instead of the machine's GPU
 * CHRISTMAS_PROFILE=name    only one performance profile
 * CHRISTMAS_CPU_PROFILE=1   also saves a .cpuprofile per scene (use an unminified build)
 * CHRISTMAS_OUT             folder for screenshots, results, and the map tile cache
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'
import { installProbe } from './christmas-probe.mjs'

const only = process.argv.slice(2)
const runs = (section) => !only.length || only.includes(section)
const OUT = resolve(process.env.CHRISTMAS_OUT || join(tmpdir(), 'bmtcradar-christmas-phase5'))
const TILES = join(OUT, 'tiles')
mkdirSync(TILES, { recursive: true })
const software = process.env.CHRISTMAS_GPU === 'software'

const server = await preview({
  build: { outDir: resolve(process.env.CHRISTMAS_DIST || 'dist') },
  preview: { host: '127.0.0.1', port: 4461, open: false },
})
const origin = server.resolvedUrls.local[0].replace(/\/$/, '')
const args = [
  '--enable-precise-memory-info',
  '--js-flags=--expose-gc',
  '--ignore-gpu-blocklist',
  ...(software
    ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--use-angle=d3d11', '--enable-gpu']),
]
const browser = await chromium
  .launch({ channel: 'chrome', args })
  .catch(() => chromium.launch({ args }))

const results = {}
const pass = (name, detail = '') => console.log(`[PASS] ${name}${detail ? `: ${detail}` : ''}`)

/** Replays map tiles from disk, so every run draws the same city. */
async function replayTiles(page) {
  await page.route(
    (url) => url.origin !== origin,
    async (route) => {
      const url = route.request().url()
      if (url.includes('reclaim.city')) {
        return route.fulfill({ contentType: 'application/octet-stream', body: Buffer.alloc(0) })
      }
      const file = join(TILES, createHash('sha1').update(url).digest('hex'))
      try {
        if (!existsSync(file)) {
          const response = await route.fetch()
          if (!response.ok()) return await route.fulfill({ response })
          writeFileSync(file, await response.body())
          writeFileSync(`${file}.type`, response.headers()['content-type'] ?? '')
        }
        return await route.fulfill({
          contentType: readFileSync(`${file}.type`, 'utf8'),
          headers: { 'access-control-allow-origin': '*' },
          body: readFileSync(file),
        })
      } catch {
        return route.abort().catch(() => {})
      }
    },
  )
}

async function open(options = {}, { path = '/', cpuThrottle = 1, probe = true, init } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    timezoneId: 'Asia/Kolkata',
    colorScheme: 'light',
    ...options,
  })
  await context.addInitScript(() => {
    // 09:00 IST on a weekday, so Metro trains are running
    const real = Date.now.bind(Date)
    const offset = Date.UTC(2026, 11, 22, 3, 30) - real()
    Date.now = () => real() + offset
  })
  if (probe) await context.addInitScript(installProbe)
  if (init) await context.addInitScript(init)
  const page = await context.newPage()
  page.setDefaultTimeout(60_000)
  page.problems = []
  page.on('pageerror', (error) => page.problems.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) {
      page.problems.push(`${message.type()}: ${message.text()}`)
    }
  })
  await replayTiles(page)
  if (cpuThrottle > 1) {
    const client = await context.newCDPSession(page)
    await client.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottle })
  }
  await page.goto(origin + path, { waitUntil: 'domcontentloaded' })
  await toggle(page).waitFor()
  return page
}

const toggle = (page) => page.getByRole('button', { name: 'Christmas Mode' })
const isOn = async (page) => (await toggle(page).getAttribute('aria-pressed')) === 'true'
const setChristmas = async (page, on) => {
  if ((await isOn(page)) !== on) await toggle(page).evaluate((button) => button.click())
}
const hudOf = (page) => page.getByRole('region', { name: '3D Metro ride controls' })
const press = (page, name) =>
  hudOf(page)
    .getByRole('button', { name })
    .evaluate((button) => button.click())
const camera = (page, name) =>
  hudOf(page)
    .getByRole('radio', { name: `${name} camera` })
    .evaluate((button) => button.click())
const openMetro = async (page) => {
  await page.getByRole('radio', { name: 'Namma Metro' }).click()
  await page.getByText(/active trains on map/i).waitFor({ state: 'attached' })
}
const rideReady = async (page) => {
  await hudOf(page).waitFor()
  await page.getByText('Loading 3D Metro…').waitFor({ state: 'hidden' })
}
const exitRide = async (page) => {
  await press(page, 'Exit 3D Ride and return to map')
  await hudOf(page).waitFor({ state: 'hidden' })
}
async function rideFleet(page) {
  await page.getByRole('button', { name: 'Inspect active Metro trains' }).click()
  await page.locator('.metro-fleet-card').getByRole('button', { name: 'Ride in 3D' }).click()
  await rideReady(page)
}
/** Plans a journey at 09:00 and opens it in 3D; the timeline then makes every scene repeatable. */
async function rideJourney(page, from, to) {
  const stop = page.getByRole('button', { name: 'Stop following Metro journey' })
  if (await stop.isVisible().catch(() => false)) await stop.click()
  await page.locator('.metro-departure-controls').getByRole('button', { name: '09:00' }).click()
  for (const [field, station] of [
    ['From', from],
    ['To', to],
  ]) {
    const clear = page.getByRole('button', { name: `Clear ${field} station` })
    if (await clear.isVisible().catch(() => false)) await clear.click()
    const input = page.getByRole('combobox', { name: field, exact: true })
    await input.click()
    await input.fill(station)
    await page
      .getByRole('option', { name: new RegExp(station, 'i') })
      .first()
      .click()
  }
  await page.getByRole('radiogroup', { name: 'Metro route options' }).waitFor()
  await page.getByRole('button', { name: 'Follow journey' }).click()
  await page
    .getByRole('region', { name: 'Metro journey tracking' })
    .getByRole('button', { name: 'Ride in 3D' })
    .click()
  await rideReady(page)
}
/** Jumps to a fraction of the journey with the keyboard, which works even when the HUD is faded. */
async function seek(page, fraction) {
  const thumb = hudOf(page).getByRole('slider')
  await thumb.focus()
  await page.keyboard.press('Home')
  const { min, max } = await thumb.evaluate((node) => ({
    min: Number(node.getAttribute('aria-valuemin')),
    max: Number(node.getAttribute('aria-valuemax')),
  }))
  const steps = Math.round(((max - min) * fraction) / 5)
  for (let i = 0; i < Math.floor(steps / 10); i++) await page.keyboard.press('PageUp')
  for (let i = 0; i < steps % 10; i++) await page.keyboard.press('ArrowRight')
  await thumb.evaluate((node) => node.blur())
}
const sample = (page, ms = 4000) => page.evaluate((time) => window.__probe.sample(time), ms)
const live = (page) => page.evaluate(() => window.__probe.live())
const heapMB = (page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 3; i++) {
      window.gc?.()
      await new Promise((done) => setTimeout(done, 60))
    }
    return Math.round(performance.memory.usedJSHeapSize / 104857.6) / 10
  })
async function cpuProfile(page, during = () => page.waitForTimeout(5000)) {
  const client = await page.context().newCDPSession(page)
  await client.send('Profiler.enable')
  await client.send('Profiler.setSamplingInterval', { interval: 200 })
  await client.send('Profiler.start')
  await during()
  const { profile } = await client.send('Profiler.stop')
  await client.detach()
  return JSON.stringify(profile)
}
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) })

const PROFILES = {
  desktop: { viewport: { width: 1920, height: 1080 } },
  laptop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 },
  phone: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    cpuThrottle: 4,
  },
  lowend: { viewport: { width: 640, height: 480 }, cpuThrottle: 4 },
}

async function perf() {
  const names = process.env.CHRISTMAS_PROFILE
    ? process.env.CHRISTMAS_PROFILE.split(',')
    : software
      ? ['lowend']
      : ['desktop', 'laptop', 'phone']
  results.perf = {}
  for (const name of names) {
    const { cpuThrottle = 1, ...options } = PROFILES[name]
    const page = await open(options, { cpuThrottle })
    const report = (results.perf[name] = {})
    report.renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2')
      const info = gl.getExtension('WEBGL_debug_renderer_info')
      const renderer = gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
      gl.getExtension('WEBGL_lose_context').loseContext()
      return renderer
    })
    console.log(`\n${name}: ${report.renderer}`)
    // Off and on alternate, so heat and background load affect both sides equally
    const compare = async (scene, before) => {
      const runs = { off: [], on: [] }
      for (const mode of ['off', 'on', 'off', 'on', 'off', 'on']) {
        await setChristmas(page, mode === 'on')
        await before?.()
        await page.waitForTimeout(mode === 'on' ? 3500 : 1500)
        runs[mode].push({ ...(await sample(page, 3000)), live: await live(page) })
      }
      const pair = (report[scene] = {})
      for (const mode of ['off', 'on']) {
        const list = runs[mode]
        const s = (pair[mode] = { live: list.at(-1).live })
        for (const key of Object.keys(list[0])) {
          if (key !== 'live') s[key] = list.map((r) => r[key]).sort((a, b) => a - b)[1]
        }
        console.log(
          `${scene.padEnd(18)} ${mode.padEnd(3)} fps ${s.fps} p95 ${s.frameP95} max ${s.frameMax} | cpu ${s.cpuMs}/${s.cpuP95} gpu ${s.gpuMs} | draws ${s.draws} tris ${s.triangles} | up buf ${s.bufferKB}KB tex ${s.textureKB}KB | cb ${s.callbacks} | tex ${s.live.textures} prog ${s.live.programs} buf ${s.live.bufferMB}MB`,
        )
      }
      if (process.env.CHRISTMAS_CPU_PROFILE) {
        await setChristmas(page, true)
        await before?.()
        await page.waitForTimeout(3500)
        writeFileSync(join(OUT, `${name}-${scene}.cpuprofile`), await cpuProfile(page))
      }
      await setChristmas(page, false)
    }
    await page.waitForTimeout(3000)
    await compare('bmtc-2d')
    await openMetro(page)
    await page.waitForTimeout(2000)
    await compare('metro-2d')
    await rideJourney(page, 'Indiranagar', 'KSR Railway')
    const at = (fraction) => async () => seek(page, fraction)
    await page.waitForTimeout(6000)
    await compare('3d-elevated-day', at(0.12))
    await press(page, /lighting to sunset/i)
    await press(page, /lighting to night/i)
    await compare('3d-elevated-night', at(0.12))
    await camera(page, 'Front')
    await compare('3d-front-night', at(0.12))
    await camera(page, 'Chase')
    await compare('3d-underground', at(0.75))
    await exitRide(page)
    report.problems = [...new Set(page.problems)]
    if (report.problems.length) console.log('problems', report.problems)
    await page.context().close()
  }
}

async function lifecycle() {
  const page = await open()
  const report = (results.lifecycle = {})
  const snap = async (label) => {
    await page.waitForTimeout(1200)
    const entry = { ...(await live(page)), heapMB: await heapMB(page) }
    entry.callbacks = (await sample(page, 800)).callbacks
    report[label] = entry
    console.log(label.padEnd(26), JSON.stringify(entry))
    return entry
  }
  await page.waitForTimeout(3000)
  // Warm the caches once, so only repeated growth counts as a leak
  for (let i = 0; i < 2; i++) {
    await setChristmas(page, true)
    await page.waitForTimeout(1500)
    await setChristmas(page, false)
    await page.waitForTimeout(600)
  }
  const map0 = await snap('map off')
  for (let i = 0; i < 20; i++) {
    await setChristmas(page, true)
    await page.waitForTimeout(i % 3 ? 60 : 500)
    await setChristmas(page, false)
    await page.waitForTimeout(i % 4 ? 30 : 300)
  }
  const map1 = await snap('map after 20 toggles')

  await openMetro(page)
  const metro0 = await snap('metro map off')
  await rideJourney(page, 'Indiranagar', 'KSR Railway')
  await seek(page, 0.12)
  await press(page, 'Pause Metro 3D ride')
  await page.waitForTimeout(8000)
  await setChristmas(page, true)
  await page.waitForTimeout(6000)
  await setChristmas(page, false)
  const ride0 = await snap('ride off')
  await setChristmas(page, true)
  await page.waitForTimeout(6000)
  await snap('ride on')
  await setChristmas(page, false)
  for (let i = 0; i < 12; i++) {
    await setChristmas(page, true)
    await page.waitForTimeout(i % 3 ? 150 : 1500)
    await setChristmas(page, false)
    await page.waitForTimeout(150)
  }
  const ride1 = await snap('ride after 12 toggles')
  await setChristmas(page, true)
  await exitRide(page)
  await setChristmas(page, false)
  await snap('ride exited')
  for (let i = 0; i < 4; i++) {
    await setChristmas(page, i % 2 === 0)
    await rideJourney(page, 'Indiranagar', 'KSR Railway')
    await page.waitForTimeout(2500)
    await exitRide(page)
    await page.getByRole('radio', { name: 'BMTC Bus' }).click()
    await page.waitForTimeout(500)
    await openMetro(page)
    await page.waitForTimeout(500)
  }
  await setChristmas(page, false)
  const metro1 = await snap('metro map after 5 rides')
  const residue = await page.evaluate(() => ({
    overlays: document.querySelectorAll('[data-christmas-snow]').length,
    greeting: document.querySelectorAll('.christmas-greeting').length,
    shellClass: document.querySelector('.app-shell').className,
    canvases: document.querySelectorAll('canvas').length,
  }))
  report.residue = residue
  report.problems = [...new Set(page.problems)]
  console.log('residue', JSON.stringify(residue), 'problems', report.problems)

  const same = (a, b, keys, what) => {
    for (const key of keys) assert.ok(b[key] <= a[key], `${what}: ${key} ${a[key]} -> ${b[key]}`)
    assert.deepEqual(b.listeners, a.listeners, `${what}: listeners`)
  }
  const gpu = ['buffers', 'textures', 'programs', 'shaders', 'vaos']
  same(map0, map1, [...gpu, 'contexts', 'callbacks'], 'map toggles')
  same(ride0, ride1, [...gpu, 'contexts', 'callbacks'], 'ride toggles')
  assert.equal(metro1.contexts, metro0.contexts, 'one WebGL context for the whole session')
  assert.deepEqual(metro1.listeners.window, metro0.listeners.window)
  assert.equal(residue.overlays + residue.greeting, 0)
  assert.ok(!residue.shellClass.includes('is-christmas'))
  pass('Lifecycle', 'no GPU objects, listeners, loops, or contexts left behind')
  await page.context().close()
}

/** How long the page stalls when the mode is switched on or off inside a ride. */
async function hitch() {
  results.hitch = {}
  for (const name of (process.env.CHRISTMAS_PROFILE ?? 'laptop,phone').split(',')) {
    const { cpuThrottle = 1, ...options } = PROFILES[name]
    const page = await open(options, { cpuThrottle })
    await openMetro(page)
    await rideJourney(page, 'Indiranagar', 'KSR Railway')
    await seek(page, 0.12)
    await page.waitForTimeout(9000)
    const report = (results.hitch[name] = { on: [], off: [], idle: [] })
    if (process.env.CHRISTMAS_CPU_PROFILE) {
      const profile = await cpuProfile(page, async () => {
        await setChristmas(page, true)
        await page.waitForTimeout(1500)
      })
      writeFileSync(join(OUT, `${name}-toggle-on.cpuprofile`), profile)
      await setChristmas(page, false)
      await page.waitForTimeout(1000)
    }
    const measure = async (key, change) => {
      const recording = sample(page, 2500)
      await page.waitForTimeout(300)
      await change()
      const { frameMax, frameP95 } = await recording
      report[key].push({ frameMax, frameP95 })
    }
    for (let i = 0; i < 3; i++) {
      await measure('idle', async () => {})
      await measure('on', () => setChristmas(page, true))
      await page.waitForTimeout(2000)
      await measure('off', () => setChristmas(page, false))
    }
    for (const key of ['idle', 'on', 'off']) {
      console.log(name, key.padEnd(5), report[key].map((r) => `${r.frameMax}ms`).join('  '))
    }
    await page.context().close()
  }
}

async function visual() {
  const wake = (page) => page.mouse.move(300 + Math.random() * 60, 40)
  const page = await open({ viewport: { width: 1440, height: 900 } })
  await setChristmas(page, true)
  await page.waitForTimeout(5000)
  await shot(page, 'v01-bmtc-light')
  await openMetro(page)
  await page.waitForTimeout(3500)
  await shot(page, 'v02-metro2d-light')

  const lighting = async (mode) => {
    const order = ['daylight', 'sunset', 'night']
    for (let i = 0; i < 3; i++) {
      const button = hudOf(page).getByRole('button', { name: /^Switch lighting to/ })
      const next = (await button.getAttribute('aria-label')).split(' ').pop()
      if (order[(order.indexOf(next) + 2) % 3] === mode) return
      await button.evaluate((node) => node.click())
    }
  }
  const scene = async (name, fraction, cam, mode, wait = 5000) => {
    if (fraction !== undefined) await seek(page, fraction)
    await camera(page, cam)
    await lighting(mode)
    await page.waitForTimeout(wait)
    await wake(page)
    await shot(page, name)
  }
  await rideJourney(page, 'Indiranagar', 'KSR Railway')
  await scene('v03-elevated-bare', 0.1, 'Chase', 'daylight', 1500)
  await page.waitForTimeout(12000)
  await shot(page, 'v04-elevated-building-up')
  await page.waitForTimeout(16000)
  await scene('v05-elevated-day', 0.1, 'Chase', 'daylight')
  await scene('v06-elevated-sunset', 0.12, 'Chase', 'sunset')
  await scene('v07-elevated-night', 0.12, 'Chase', 'night', 9000)
  await scene('v08-front-night', 0.12, 'Front', 'night')
  await scene('v09-front-day', 0.12, 'Front', 'daylight')
  await scene('v10-orbit-day', 0.14, 'Orbit', 'daylight')
  await scene('v11-orbit-night', 0.14, 'Orbit', 'night')
  await scene('v12-station-night', 0.3, 'Chase', 'night')
  for (const [i, f] of [0.44, 0.47, 0.5, 0.53].entries()) {
    await scene(`v13-portal-${i}`, f, 'Chase', 'daylight', 3500)
  }
  await scene('v14-tunnel-chase', 0.8, 'Chase', 'daylight')
  await scene('v15-tunnel-front', 0.8, 'Front', 'daylight')
  await scene('v16-tunnel-orbit', 0.8, 'Orbit', 'night')
  await exitRide(page)
  await rideJourney(page, 'Ragigudda', 'Central Silk Board')
  await scene('v17-double-decker-day', 0.4, 'Chase', 'daylight', 28000)
  await scene('v18-double-decker-orbit-night', 0.45, 'Orbit', 'night')
  await exitRide(page)
  await rideJourney(page, 'Indiranagar', 'Whitefield')
  await scene('v19-at-grade-day', 0.12, 'Chase', 'daylight', 28000)
  await scene('v20-curve-day', 0.3, 'Orbit', 'daylight')
  await scene('v21-terminal-day', 0.985, 'Chase', 'daylight')
  await scene('v22-terminal-night', 0.985, 'Orbit', 'night')
  await exitRide(page)
  await rideFleet(page)
  await scene('v23-fleet-day', undefined, 'Orbit', 'daylight', 28000)
  await exitRide(page)
  results.visual = { problems: [...new Set(page.problems)] }
  console.log('visual problems', results.visual.problems)
  await page.context().close()

  const phone = await open({ ...PROFILES.phone, cpuThrottle: undefined })
  await setChristmas(phone, true)
  await phone.waitForTimeout(3000)
  await shot(phone, 'v30-phone-bmtc')
  await openMetro(phone)
  await rideFleet(phone)
  await phone.waitForTimeout(28000)
  await shot(phone, 'v31-phone-3d')
  await phone.context().close()
}

/** WCAG contrast of every Christmas control and text, measured from the rendered styles. */
const contrasts = (page) =>
  page.evaluate(() => {
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    const rgba = (color) => {
      probe.clearRect(0, 0, 1, 1)
      probe.fillStyle = color
      probe.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data
      return [r, g, b, a / 255]
    }
    const over = (top, under) => top.slice(0, 3).map((c, i) => c * top[3] + under[i] * (1 - top[3]))
    const luminance = (rgb) => {
      const [r, g, b] = rgb
        .map((c) => c / 255)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratio = (a, b) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    }
    // Translucent surfaces sit on the map, so the worst of a white and a black backdrop counts
    const backgrounds = (node) => {
      const stack = []
      for (let at = node; at; at = at.parentElement) {
        const color = rgba(getComputedStyle(at).backgroundColor)
        if (color[3] > 0) stack.push(color)
        if (color[3] === 1) break
      }
      return [
        [255, 255, 255],
        [0, 0, 0],
      ].map((base) => stack.reduceRight((under, top) => over(top, under), base))
    }
    const out = {}
    const check = (name, node) => {
      if (!node?.getClientRects().length) return
      const color = rgba(getComputedStyle(node).color)
      out[name] = Math.min(
        ...backgrounds(node).map((back) => Math.round(ratio(over(color, back), back) * 100) / 100),
      )
    }
    check('greeting title', document.querySelector('.christmas-greeting strong'))
    check('greeting text', document.querySelector('.christmas-greeting small'))
    check('greeting icon', document.querySelector('.christmas-greeting svg'))
    check('greeting dismiss', document.querySelector('.christmas-greeting button'))
    for (const button of document.querySelectorAll('.christmas-button')) {
      const where = button.closest('.ride-hud') ? 'ride' : 'map'
      const state = button.getAttribute('aria-pressed') === 'true' ? 'on' : 'off'
      check(`${where} ${button.getAttribute('aria-label')} (${state})`, button)
    }
    return out
  })

async function a11y() {
  const report = (results.a11y = { contrast: {} })
  for (const colorScheme of ['light', 'dark']) {
    const page = await open({ colorScheme })
    const active = () =>
      page.evaluate(() => {
        const node = document.activeElement
        const { outlineStyle, outlineWidth } = getComputedStyle(node)
        return {
          label: node.getAttribute('aria-label') ?? node.textContent,
          ring: outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2,
          hud: Boolean(node.closest('.ride-hud')),
        }
      })
    const music = page.getByRole('button', { name: 'Christmas music' })
    assert.equal(await isOn(page), false, 'off by default')
    const offRatios = await contrasts(page)

    // Reach and operate everything with the keyboard only
    await page.locator('body').click({ position: { x: 700, y: 500 } })
    let hops = 0
    while ((await active()).label !== 'Christmas Mode' && hops++ < 200) {
      await page.keyboard.press('Tab')
    }
    assert.ok((await active()).ring, 'visible focus ring on the toggle')
    await page.keyboard.press('Enter')
    assert.equal(await isOn(page), true)
    await page.waitForTimeout(1500)
    await page.keyboard.press('Tab')
    assert.deepEqual(await active(), { label: 'Christmas music', ring: true, hud: false })
    assert.equal(await music.getAttribute('aria-pressed'), 'true', 'music starts with the mode')
    report.contrast[colorScheme] = { ...offRatios, ...(await contrasts(page)) }
    const overlay = await page.locator('[data-christmas-snow="2d"]').evaluate((node) => ({
      hidden: node.getAttribute('aria-hidden'),
      pointer: getComputedStyle(node).pointerEvents,
      focusable: node.querySelectorAll('a,button,input,[tabindex]').length,
    }))
    assert.deepEqual(overlay, { hidden: 'true', pointer: 'none', focusable: 0 })
    const sizes = await page
      .locator('.christmas-button, .christmas-greeting button')
      .evaluateAll((nodes) => nodes.map((n) => Math.min(n.offsetWidth, n.offsetHeight)))
    assert.ok(Math.min(...sizes) >= 24, `target sizes ${sizes}`)
    report.minTarget = Math.min(...sizes)

    await openMetro(page)
    await rideJourney(page, 'Indiranagar', 'KSR Railway')
    await seek(page, 0.12)
    await page.waitForTimeout(6000)
    await page.mouse.move(300, 40)
    await page.waitForTimeout(500)
    Object.assign(report.contrast[colorScheme], await contrasts(page))

    if (colorScheme === 'light') {
      const before = await sample(page, 800)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.waitForTimeout(800)
      const live = await sample(page, 800)
      await setChristmas(page, false)
      const off = await sample(page, 800)
      report.reducedMotion3d = {
        flakes: before.points,
        afterLiveSwitch: live.points,
        christmasOff: off.points,
      }
      console.log('3D points', JSON.stringify(report.reducedMotion3d))
      assert.ok(live.points < before.points / 2, 'reduced motion must reach a running 3D ride')
      assert.equal(off.points, 0, 'no particles left after turning the mode off')
    }
    assert.deepEqual(
      page.problems.filter((p) => p.startsWith('pageerror')),
      [],
    )
    await page.context().close()
  }
  for (const [theme, ratios] of Object.entries(report.contrast)) {
    for (const [name, ratio] of Object.entries(ratios)) {
      console.log(theme.padEnd(6), name.padEnd(30), ratio)
      const minimum = /title|text/.test(name) ? 4.5 : 3
      assert.ok(ratio >= minimum, `${theme} ${name}: ${ratio} is under ${minimum}:1`)
    }
  }
  pass('Accessibility', `smallest target ${report.minTarget}px`)
}

try {
  if (runs('a11y')) await a11y()
  if (runs('perf')) await perf()
  if (runs('hitch')) await hitch()
  if (runs('lifecycle')) await lifecycle()
  if (runs('visual')) await visual()
} finally {
  writeFileSync(
    join(OUT, `results-${only.join('-') || 'all'}.json`),
    JSON.stringify(results, null, 1),
  )
  await browser.close()
  await server.close()
}
process.exit(0)
