import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'

function encodeVarint(value) {
  const bytes = []
  let v = value >>> 0
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  bytes.push(v)
  return bytes
}

function encodeVarint64(value) {
  const bytes = []
  let v = BigInt(value)
  while (v >= 0x80n) {
    bytes.push(Number(v & 0x7fn) | 0x80)
    v >>= 7n
  }
  bytes.push(Number(v))
  return bytes
}

function fieldBytes(fieldNumber, data) {
  return [...encodeVarint((fieldNumber << 3) | 2), ...encodeVarint(data.length), ...data]
}

function fieldVarint(fieldNumber, value) {
  return [...encodeVarint((fieldNumber << 3) | 0), ...encodeVarint64(value)]
}

function fieldFixed32(fieldNumber, value) {
  const buffer = new ArrayBuffer(4)
  new DataView(buffer).setFloat32(0, value, true)
  return [...encodeVarint((fieldNumber << 3) | 5), ...new Uint8Array(buffer)]
}

function fieldString(fieldNumber, text) {
  return fieldBytes(fieldNumber, [...new TextEncoder().encode(text)])
}

function buildSyntheticFeed(routeId, stop) {
  const nowSeconds = Math.floor(Date.now() / 1000)
  const header = [...fieldString(1, '2.0'), ...fieldVarint(3, nowSeconds)]
  const trip = [...fieldString(1, 'smoke-trip-1'), ...fieldString(5, routeId)]
  const position = [
    ...fieldFixed32(1, stop.lat),
    ...fieldFixed32(2, stop.lon),
    ...fieldFixed32(3, 90),
    ...fieldFixed32(5, 8.5),
  ]
  const vehicle = [
    ...fieldBytes(1, trip),
    ...fieldBytes(2, position),
    ...fieldVarint(6, nowSeconds),
  ]
  const entity = [...fieldString(1, 'SMOKE-BUS-1'), ...fieldBytes(4, vehicle)]
  return Buffer.from([...fieldBytes(1, header), ...fieldBytes(2, entity)])
}

const network = JSON.parse(readFileSync(resolve('public/data/network.json'), 'utf8'))
const sampleRoute = network.routes.find((route) => route.patternCount > 0)
assert(sampleRoute, 'Expected at least one BMTC route with patterns')
const bucketFile = resolve(
  `public/data/patterns/${String(sampleRoute.patternBucket).padStart(2, '0')}.json`,
)
const patterns = JSON.parse(readFileSync(bucketFile, 'utf8'))
const samplePattern = patterns.find(
  (pattern) => pattern.routeId === sampleRoute.id && pattern.stopIds.length >= 2,
)
assert(samplePattern, 'Expected a sample pattern with at least 2 stops')
const stopsById = new Map(network.stops.map((stop) => [stop.id, stop]))
const originStop = stopsById.get(samplePattern.stopIds[0])
const destinationStop = stopsById.get(samplePattern.stopIds[1])
assert(originStop && destinationStop, 'Expected valid origin and destination stops')

const syntheticFeed = buildSyntheticFeed(sampleRoute.id, originStop)
const emptyMapStyle = JSON.stringify({
  version: 8,
  sources: {},
  layers: [],
})

const server = await preview({ preview: { host: '127.0.0.1', port: 4419, open: false } })
const origin = server.resolvedUrls.local[0].replace(/\/$/, '')

async function launchBrowser() {
  try {
    return await chromium.launch({
      channel: 'chrome',
      args: ['--enable-unsafe-swiftshader'],
    })
  } catch {
    return await chromium.launch({
      args: ['--enable-unsafe-swiftshader'],
    })
  }
}

const browser = await launchBrowser()

try {
  for (const profile of [
    { name: 'desktop', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
    { name: 'mobile', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  ]) {
    const context = await browser.newContext({
      viewport: profile.viewport,
      isMobile: profile.isMobile,
      hasTouch: profile.hasTouch,
      timezoneId: 'Asia/Kolkata',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)

    const errors = []
    const metroRequests = []
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('request', (req) => {
      if (req.url().includes('/data/metro/')) metroRequests.push(req.url())
    })
    page.on('response', (res) => {
      if (res.url().startsWith(origin) && res.status() >= 400) {
        errors.push(`http ${res.status()} ${res.url()}`)
      }
    })

    await page.route('https://**/*', (route) => {
      const url = route.request().url()
      if (url.includes('vehicle_positions.pb')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/x-protobuf',
          body: syntheticFeed,
          headers: { 'access-control-allow-origin': '*' },
        })
      }
      if (url.includes('basemaps.cartocdn.com')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: emptyMapStyle,
          headers: { 'access-control-allow-origin': '*' },
        })
      }
      return route.fulfill({ status: 503, body: 'Offline test block' })
    })

    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })
    await page.getByText('BMTC buses on map').waitFor({ state: 'visible' })

    // No horizontal page overflow
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    )
    assert.equal(hasOverflow, false, `${profile.name}: unexpected horizontal overflow`)

    // Route search works
    const searchInput = page.getByLabel('Search BMTC bus routes or stops')
    await searchInput.fill(sampleRoute.number)
    await page.locator('.search-popover .route-result').first().click()
    await page.getByText('BMTC BUS ROUTE').waitFor({ state: 'visible' })

    // Return to Explore and test direct journey planner
    await page.getByRole('button', { name: /Explore/ }).click()
    const fromInput = page.getByPlaceholder('Search starting stop')
    await fromInput.fill(originStop.name)
    await page.locator('.journey-suggestions button').first().click()
    const toInput = page.getByPlaceholder('Search destination stop')
    await toInput.fill(destinationStop.name)
    await page.locator('.journey-suggestions button').first().click()
    await page.getByRole('button', { name: 'Find buses' }).click()
    await page.locator('.journey-results button').first().waitFor({ state: 'visible' })

    // Open origin stop via search, open nearby synthetic vehicle, test Follow and 3D Ride
    await searchInput.fill(originStop.name)
    await page.getByRole('button', { name: 'Stops', exact: true }).click()
    await page.locator('.search-popover .stop-result').first().click()
    await page.locator('.nearby-bus').first().click()
    await page.getByText('LIVE VEHICLE').waitFor({ state: 'visible' })

    const followBtn = page.getByRole('button', { name: /Follow bus/ })
    await followBtn.click()
    await page.getByRole('button', { name: /Stop following/ }).waitFor({ state: 'visible' })

    await page.getByRole('button', { name: /Ride in 3D/ }).click()
    await page.getByLabel('3D bus ride controls').waitFor({ state: 'visible' })
    await page.getByRole('radio', { name: 'Front camera' }).click()
    await page.getByRole('radio', { name: 'Orbit camera' }).click()
    await page.getByRole('radio', { name: 'Chase camera' }).click()
    await page.getByRole('button', { name: 'Exit 3D Ride and return to map' }).first().click()
    await page.getByLabel('3D bus ride controls').waitFor({ state: 'hidden' })

    // Verify theme toggle works
    await page.getByRole('button', { name: 'Dark mode' }).click()
    assert.equal(
      await page.evaluate(() => document.documentElement.classList.contains('dark')),
      true,
    )
    await page.getByRole('button', { name: 'Light mode' }).click()

    // Confirm BMTC mode does not eagerly load Metro snapshots
    assert.deepEqual(metroRequests, [], `${profile.name}: unexpected eager Metro fetch`)

    // Confirm Metro generated snapshot is served cleanly by preview
    const metroMeta = await page.evaluate(async () => {
      const res = await fetch('/data/metro/network.json')
      if (!res.ok) return { ok: false, status: res.status }
      const json = await res.json()
      return { ok: true, lines: json.counts?.lines, stations: json.counts?.stations }
    })
    assert.equal(metroMeta.ok, true)
    assert.equal(metroMeta.lines, 4)
    assert.equal(metroMeta.stations, 88)

    assert.deepEqual(errors, [], `${profile.name} errors: ${errors.join('; ')}`)
    await context.close()
    console.log(`BMTC smoke OK (${profile.name})`)
  }
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
