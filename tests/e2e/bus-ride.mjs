/**
 * BMTC 3D ride on the real base map with a simulated bus on a real route: zoom in every view,
 * smooth motion between GPS reports, live readouts, and Christmas Mode.
 *
 *   npm run build && node tests/e2e/bus-ride.mjs [zoom] [metro] [touch] [motion] [christmas]
 *
 * BUS_RIDE_SCREENSHOT_DIR   folder for screenshots
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'
import {
  buildRoadPath,
  projectToRoad,
  sampleRoad,
  toLatLon,
  toMapPoint,
} from '../../src/features/bmtc/bus-road-path.ts'
import { decodePolyline } from '../../src/core/polyline.ts'

const only = process.argv.slice(2)
const runs = (section) => !only.length || only.includes(section)
const SHOTS = process.env.BUS_RIDE_SCREENSHOT_DIR || join(tmpdir(), 'bmtcradar-bus-ride')
mkdirSync(SHOTS, { recursive: true })
const pass = (name, detail = '') => console.log(`[PASS] ${name}${detail ? `: ${detail}` : ''}`)
const json = (file) => JSON.parse(readFileSync(`public/data/${file}`, 'utf8'))

const network = json('network.json')
const shapes = json('shapes.json')
const stops = new Map(network.stops.map((stop) => [stop.id, stop]))
const route = network.routes.find((item) => item.number === '2')
const pattern = json(`patterns/${String(route.patternBucket).padStart(2, '0')}.json`).find(
  (item) => item.routeId === route.id,
)
const road = buildRoadPath(decodePolyline(shapes[pattern.shapeId]))
const startStop = stops.get(pattern.stopIds[4])
const startAlong = projectToRoad(road, toMapPoint(startStop.lat, startStop.lon)).along

// Minimal GTFS-realtime writer
const varint = (value) => {
  const bytes = []
  let v = BigInt(value)
  for (; v >= 0x80n; v >>= 7n) bytes.push(Number(v & 0x7fn) | 0x80)
  return [...bytes, Number(v)]
}
const field = (number, wire, data) => [...varint((number << 3) | wire), ...data]
const bytes = (number, data) => field(number, 2, [...varint(data.length), ...data])
const text = (number, value) => bytes(number, [...new TextEncoder().encode(value)])
const float = (number, value) => field(number, 5, new Uint8Array(new Float32Array([value]).buffer))
const int = (number, value) => field(number, 0, varint(value))

/** The ridden bus drives at 8 m/s; the others are spread along the same road. */
function feed(startedAt) {
  const now = Math.floor(Date.now() / 1000)
  const driven = ((Date.now() - startedAt) / 1000) * 8
  const entities = [0, 130, 260, -120, -240, 420, 900, -700].map((gap, i) => {
    const place = sampleRoad(road, startAlong + driven + gap)
    const { lat, lon } = toLatLon(place.x, place.y)
    const vehicle = [
      ...bytes(1, [...text(1, `trip-${i}`), ...text(5, route.id)]),
      ...bytes(2, [...float(1, lat), ...float(2, lon), ...float(3, place.heading)]),
      ...int(5, now),
      ...bytes(8, text(1, `BUS-${i}`)),
    ]
    return bytes(2, [...text(1, `BUS-${i}`), ...bytes(4, vehicle)])
  })
  return Buffer.from([...bytes(1, [...text(1, '2.0'), ...int(3, now)]), ...entities.flat()])
}

const server = await preview({ preview: { host: '127.0.0.1', port: 4473, open: false } })
const origin = server.resolvedUrls.local[0].replace(/\/$/, '')
const args = ['--ignore-gpu-blocklist', '--use-angle=d3d11', '--enable-gpu']
const browser = await chromium
  .launch({ channel: 'chrome', args })
  .catch(() => chromium.launch({ args: ['--enable-unsafe-swiftshader'] }))

/** Records the camera matrix of the 3D scene, whose origin is the ridden bus. */
function recordCamera() {
  const gl = WebGL2RenderingContext.prototype
  const { getUniformLocation, uniformMatrix4fv } = gl
  const projections = new WeakSet()
  gl.getUniformLocation = function (program, name) {
    const location = getUniformLocation.call(this, program, name)
    if (location && name === 'projectionMatrix') projections.add(location)
    return location
  }
  gl.uniformMatrix4fv = function (location, transpose, value, ...rest) {
    if (projections.has(location)) window.rideMatrix = Array.from(value)
    return uniformMatrix4fv.call(this, location, transpose, value, ...rest)
  }
  window.rideView = () => {
    const m = window.rideMatrix
    if (!m) return undefined
    const at = (x, y, z) => {
      const w = m[3] * x + m[7] * y + m[11] * z + m[15]
      return {
        x: (((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) / 2) * innerWidth,
        y: ((1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) / 2) * innerHeight,
        w,
      }
    }
    // MapLibre measures depth (w) in pixels, so its gradient is the view's pixels per metre
    const scale = Math.hypot(m[3], m[7], m[11])
    const focal = Math.hypot(m[1], m[5], m[9]) / scale
    const bus = at(0, 0, 1.6)
    const distance = bus.w / scale
    return { focal, bus, distance, scale }
  }
}

async function openPage(options = {}, path = '/', offsetMs = 0) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    timezoneId: 'Asia/Kolkata',
    ...options,
  })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  page.errors = []
  page.on('pageerror', (error) => page.errors.push(error.message))
  page.on('console', (message) => {
    if (/THREE|shader|WebGL|could not/i.test(message.text())) page.errors.push(message.text())
  })
  await page.addInitScript(recordCamera)
  if (offsetMs) {
    await page.addInitScript((ms) => {
      const real = Date.now.bind(Date)
      Date.now = () => real() + ms
    }, offsetMs)
  }
  const startedAt = Date.now()
  await page.route(/vehicle_positions\.pb/, (route) =>
    route.fulfill({ contentType: 'application/x-protobuf', body: feed(startedAt) }),
  )
  await page.goto(origin + path)
  return page
}

async function openRide(options, path) {
  const page = await openPage(options, path)
  await page.getByLabel('Search BMTC bus routes or stops').fill(startStop.name)
  await page.getByRole('button', { name: 'Stops', exact: true }).click()
  await page.locator('.search-popover .stop-result').first().click()
  await page.locator('.nearby-bus').first().click()
  await page.getByRole('button', { name: /Ride in 3D/ }).click()
  await page.getByLabel('3D bus ride controls').waitFor()
  await page.waitForFunction(() => window.rideView?.())
  return page
}

const CAMERAS = ['Chase', 'Front', 'Window', 'Side', 'Orbit', 'Aerial', 'Map']
const view = (page) => page.evaluate(() => window.rideView())
const settled = async (page) => {
  await page.waitForTimeout(1_300)
  return view(page)
}

// The controls hide themselves after a while; the number keys always work
const pressCamera = (page, name, names = CAMERAS) =>
  page.keyboard.press(String(names.indexOf(name) + 1))

async function checkZoom(page, names, prefix = '') {
  const report = {}
  for (const name of names) {
    await pressCamera(page, name, names)
    await page.mouse.move(640, 300)
    const start = await settled(page)
    await page.screenshot({ path: join(SHOTS, `${prefix}${name.toLowerCase()}.png`) })

    // Record every frame of a zoom in: it must only ever grow, without a jump
    const frames = page.evaluate(
      () =>
        new Promise((done) => {
          const values = []
          const until = performance.now() + 1_500
          const step = () => {
            const { scale, focal, distance } = window.rideView()
            values.push([scale, focal, distance])
            if (performance.now() < until) requestAnimationFrame(step)
            else done(values)
          }
          step()
        }),
    )
    for (let i = 0; i < 3; i++) {
      await page.mouse.wheel(0, -100)
      await page.waitForTimeout(60)
    }
    const inside = name === 'Front' || name === 'Window'
    const measure = ([scale, focal]) => (inside ? focal : scale)
    const values = (await frames).map(measure)
    const total = values.at(-1) / values[0]
    assert.ok(total > 1.3, `${name}: wheel zoomed in by ${total.toFixed(2)}`)
    let worst = 0
    for (let i = 1; i < values.length; i++) {
      const change = values[i] / values[i - 1]
      assert.ok(change > 0.985, `${name}: zoom went back by ${change.toFixed(3)}`)
      worst = Math.max(worst, change)
    }
    assert.ok(worst < 1.2, `${name}: zoom jumped by ${worst.toFixed(2)}`)

    // Scrolling far past the end must not have to be unwound
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -200)
    const closest = await settled(page)
    await page.mouse.wheel(0, 100)
    const back = await settled(page)
    const of = ({ scale, focal }) => (inside ? focal : scale)
    assert.ok(of(back) < of(closest) * 0.9, `${name}: zooming back out works at once`)
    if (inside) {
      assert.ok(Math.abs(closest.distance - start.distance) < 0.4, `${name}: the eye stays put`)
    }
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 200)
    const farthest = await settled(page)
    assert.ok(of(farthest) < of(start) * 0.95, `${name}: zooms out past the default`)
    await page.keyboard.press('0')
    const reset = await settled(page)
    assert.ok(Math.abs(of(reset) / of(start) - 1) < 0.08, `${name}: reset returns to the default`)
    report[name] = [of(farthest), of(start), of(closest)].map((v) => Number(v.toPrecision(3)))
  }

  return report
}

async function zoom() {
  const page = await openRide()
  await page.waitForTimeout(4_000)
  const report = await checkZoom(page, CAMERAS.slice(0, 6))
  const camera = (name) => pressCamera(page, name)
  await camera('Chase')
  const start = await settled(page)
  await page.getByRole('button', { name: 'Zoom ride view in' }).click()
  const button = await settled(page)
  assert.ok(button.scale > start.scale * 1.3, 'button zooms in')
  await page.keyboard.press('-')
  await page.keyboard.press('-')
  assert.ok((await settled(page)).scale < button.scale * 0.75, 'keys zoom out')

  await camera('Orbit')
  await settled(page)
  await page.mouse.move(500, 300)
  await page.mouse.down()
  await page.mouse.move(760, 340, { steps: 12 })
  await page.mouse.up()
  const dragged = await view(page)
  assert.ok(Math.abs(dragged.bus.x - 640) < 40, 'the bus stays centred while orbiting')

  assert.deepEqual(page.errors, [])
  pass('Zoom in, out and reset in every view', JSON.stringify(report))
  await page.context().close()
}

async function metro() {
  // 09:00 in Bengaluru, when trains run
  const page = await openPage({}, '/', Date.UTC(2026, 11, 22, 3, 30) - Date.now())
  await page.getByRole('radio', { name: 'Namma Metro' }).click()
  await page.getByText(/active trains on map/i).waitFor({ state: 'attached' })
  await page.getByRole('button', { name: 'Inspect active Metro trains' }).click()
  await page.locator('.metro-fleet-card').getByRole('button', { name: 'Ride in 3D' }).click()
  await page.getByText('Loading 3D Metro…').waitFor({ state: 'hidden' })
  await page.waitForFunction(() => window.rideView?.())
  await page.waitForTimeout(4_000)
  const report = await checkZoom(page, ['Front', 'Orbit', 'Chase'], 'metro-')
  assert.deepEqual(page.errors, [])
  pass('Zoom in, out and reset in every Metro view', JSON.stringify(report))
  await page.context().close()
}

async function touch() {
  const page = await openRide({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  const start = await settled(page)
  const cdp = await page.context().newCDPSession(page)
  const pinch = async (from, to) => {
    const points = (gap) => [
      { x: 195, y: 330 - gap, id: 1 },
      { x: 195, y: 330 + gap, id: 2 },
    ]
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(from) })
    for (let i = 1; i <= 10; i++) {
      const touchPoints = points(from + ((to - from) * i) / 10)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints })
      await page.waitForTimeout(16)
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await pinch(60, 110)
  const closer = await settled(page)
  assert.ok(closer.scale > start.scale * 1.4, `pinch out: ${closer.scale / start.scale}`)
  await pinch(120, 50)
  const wider = await settled(page)
  assert.ok(wider.scale < closer.scale * 0.65, `pinch in: ${wider.scale / closer.scale}`)
  await page.screenshot({ path: join(SHOTS, 'mobile.png') })
  assert.deepEqual(page.errors, [])
  pass('Pinch zoom on a phone')
  await page.context().close()
}

async function motion() {
  const page = await openRide()
  await page.waitForTimeout(3_000)
  // Long enough for two feed updates to arrive
  const samples = await page.evaluate(
    () =>
      new Promise((done) => {
        const frames = []
        const readouts = []
        const text = (selector) => document.querySelector(selector)?.textContent
        const timer = setInterval(
          () => readouts.push([text('.ride-speed-block strong'), text('.ride-next-stop small')]),
          500,
        )
        const until = performance.now() + 42_000
        let last = performance.now()
        const step = (now) => {
          const { bus } = window.rideView()
          frames.push([now - last, bus.x, bus.y])
          last = now
          if (now < until) requestAnimationFrame(step)
          else {
            clearInterval(timer)
            done({ frames, readouts })
          }
        }
        requestAnimationFrame(step)
      }),
  )
  const { frames, readouts } = samples
  let shake = 0
  for (let i = 2; i < frames.length; i++) {
    shake = Math.max(
      shake,
      Math.hypot(frames[i][1] - frames[i - 1][1], frames[i][2] - frames[i - 1][2]),
    )
  }
  assert.ok(shake < 6, `the bus moved ${shake.toFixed(1)} px between two frames`)
  const times = frames
    .slice(1)
    .map(([ms]) => ms)
    .sort((a, b) => a - b)
  const speeds = readouts.map(([speed]) => Number(speed)).filter(Number.isFinite)
  const moving = readouts.slice(-40)
  const distinct = new Set(moving.map(([, distance]) => distance)).size
  assert.ok(Math.max(...speeds) > 18 && Math.max(...speeds) < 90, `speeds ${speeds}`)
  assert.ok(distinct > 12, `the next stop readout changed only ${distinct} times in 20 s`)
  await page.screenshot({ path: join(SHOTS, 'moving.png') })
  assert.deepEqual(page.errors, [])
  pass(
    'Smooth motion',
    JSON.stringify({
      medianMs: times[times.length >> 1].toFixed(1),
      p99Ms: times[Math.floor(times.length * 0.99)].toFixed(1),
      shakePx: shake.toFixed(2),
      topSpeed: Math.max(...speeds),
      readouts: distinct,
    }),
  )
  await page.context().close()
}

async function christmas() {
  const page = await openRide({ colorScheme: 'dark' }, '/?christmas=1')
  await page.waitForTimeout(7_000)
  assert.equal(await page.locator('[data-christmas-snow="2d"]').count(), 0, 'no flat snow in 3D')
  await page.screenshot({ path: join(SHOTS, 'christmas-chase.png') })
  await page.keyboard.press('2')
  await page.waitForTimeout(2_500)
  await page.screenshot({ path: join(SHOTS, 'christmas-front.png') })
  await page.keyboard.press('7')
  await page.waitForTimeout(2_000)
  await page.screenshot({ path: join(SHOTS, 'christmas-map.png') })
  await page.mouse.move(640, 60)
  await page.getByRole('button', { name: 'Exit 3D Ride and return to map' }).first().click()
  await page.getByLabel('3D bus ride controls').waitFor({ state: 'hidden' })
  assert.deepEqual(page.errors, [])
  pass('Christmas Mode in the 3D bus ride')
  await page.context().close()
}

const sections = { zoom, metro, touch, motion, christmas }
try {
  const wanted = Object.entries(sections).filter(([name]) => runs(name))
  // Frame times are measured alone; the others do not depend on each other
  const [timed, rest] = [
    wanted.filter(([n]) => n === 'motion'),
    wanted.filter(([n]) => n !== 'motion'),
  ]
  const outcomes = await Promise.allSettled(rest.map(([, run]) => run()))
  for (const [, run] of timed) outcomes.push(...(await Promise.allSettled([run()])))
  const failed = outcomes.filter(({ status }) => status === 'rejected')
  for (const { reason } of failed) console.error('[FAIL]', reason)
  if (failed.length) process.exitCode = 1
} finally {
  await browser.close()
  await new Promise((done) => server.httpServer.close(done))
}
