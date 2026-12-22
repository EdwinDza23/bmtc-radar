import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'

const ARTIFACT_DIR =
  process.env.QA_SCREENSHOT_DIR ||
  'C:/Users/Edwin/.gemini/antigravity/brain/6fcaeed9-7891-4f36-8eb3-86aa62850995'
mkdirSync(ARTIFACT_DIR, { recursive: true })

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
  const trip = [...fieldString(1, 'qa-trip-1'), ...fieldString(5, routeId)]
  const position = [
    ...fieldFixed32(1, stop.lat),
    ...fieldFixed32(2, stop.lon),
    ...fieldFixed32(3, 90),
    ...fieldFixed32(5, 9.2),
  ]
  const vehicle = [
    ...fieldBytes(1, trip),
    ...fieldBytes(2, position),
    ...fieldVarint(6, nowSeconds),
  ]
  const entity = [...fieldString(1, 'QA-BUS-1'), ...fieldBytes(4, vehicle)]
  return Buffer.from([...fieldBytes(1, header), ...fieldBytes(2, entity)])
}

const bmtcNetwork = JSON.parse(readFileSync(resolve('public/data/network.json'), 'utf8'))
const sampleRoute = bmtcNetwork.routes.find((r) => r.patternCount > 0)
assert(sampleRoute, 'Expected a BMTC route with patterns')
const patterns = JSON.parse(
  readFileSync(
    resolve(`public/data/patterns/${String(sampleRoute.patternBucket).padStart(2, '0')}.json`),
    'utf8',
  ),
)
const samplePattern = patterns.find((p) => p.routeId === sampleRoute.id && p.stopIds.length >= 2)
assert(samplePattern, 'Expected sample pattern')
const stopsById = new Map(bmtcNetwork.stops.map((s) => [s.id, s]))
const originStop = stopsById.get(samplePattern.stopIds[0])
const destStop = stopsById.get(samplePattern.stopIds[1])
assert(originStop && destStop, 'Expected sample stops')
const syntheticFeed = buildSyntheticFeed(sampleRoute.id, originStop)

const emptyMapStyle = JSON.stringify({ version: 8, sources: {}, layers: [] })

const VIEWPORTS = [
  { name: 'mobile-360x640', width: 360, height: 640, isMobile: true, hasTouch: true },
  { name: 'mobile-390x844', width: 390, height: 844, isMobile: true, hasTouch: true },
  { name: 'mobile-landscape-844x390', width: 844, height: 390, isMobile: true, hasTouch: true },
  { name: 'laptop-1280x800', width: 1280, height: 800, isMobile: false, hasTouch: false },
  { name: 'laptop-1440x900', width: 1440, height: 900, isMobile: false, hasTouch: false },
  { name: 'desktop-1920x1080', width: 1920, height: 1080, isMobile: false, hasTouch: false },
]

function rectsOverlap(a, b) {
  if (!a || !b) return false
  return !(
    a.x + a.width <= b.x + 2 ||
    b.x + b.width <= a.x + 2 ||
    a.y + a.height <= b.y + 2 ||
    b.y + b.height <= a.y + 2
  )
}

async function assertCleanLayout(page, label, isMetro) {
  const audit = await page.evaluate((metroMode) => {
    const overflow = document.documentElement.scrollWidth > window.innerWidth
    const box = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden') return null
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }
    return {
      overflow,
      explorer: box('.explorer'),
      filter: box(metroMode ? '.metro-filter-shell' : '.service-filter'),
      topCtrl: box('.map-top-controls'),
      rail: box('.map-control-rail'),
      status: box('.map-status'),
    }
  }, isMetro)

  assert.equal(audit.overflow, false, `${label}: horizontal overflow detected`)
  assert.equal(rectsOverlap(audit.explorer, audit.filter), false, `${label}: explorer overlaps filter`)
  assert.equal(rectsOverlap(audit.explorer, audit.rail), false, `${label}: explorer overlaps rail`)
  assert.equal(rectsOverlap(audit.topCtrl, audit.rail), false, `${label}: topCtrl overlaps rail`)
  assert.equal(rectsOverlap(audit.filter, audit.rail), false, `${label}: filter overlaps rail`)
  assert.equal(rectsOverlap(audit.status, audit.topCtrl), false, `${label}: status overlaps topCtrl`)
}

async function setupRoutes(page, origin, metroRequests) {
  page.on('request', (req) => {
    if (req.url().includes('/data/metro/')) metroRequests.push(req.url())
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
    return route.fulfill({ status: 503, body: 'Offline QA' })
  })
}

const server = await preview({ preview: { host: '127.0.0.1', port: 4435, open: false } })
const origin = server.resolvedUrls.local[0].replace(/\/$/, '')

async function launchBrowser() {
  try {
    return await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
  } catch {
    return await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
  }
}

const browser = await launchBrowser()

try {
  // 1. Validate all 6 viewports across BMTC & Metro flows + screenshots
  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: vp.isMobile,
      hasTouch: vp.hasTouch,
      timezoneId: 'Asia/Kolkata',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)

    const errors = []
    const metroRequests = []
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    page.on('response', (res) => {
      if (res.url().startsWith(origin) && res.status() >= 400) {
        errors.push(`http ${res.status()} ${res.url()}`)
      }
    })
    await setupRoutes(page, origin, metroRequests)

    const navStart = Date.now()
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })
    const bootMs = Date.now() - navStart
    assert.deepEqual(metroRequests, [], `${vp.name}: Metro assets must stay lazy on BMTC load`)

    await assertCleanLayout(page, `${vp.name}-bmtc`, false)
    if (vp.name === 'laptop-1280x800' || vp.name === 'mobile-390x844') {
      await page.screenshot({ path: `${ARTIFACT_DIR}/qa-${vp.name}-bmtc.png` })
    }

    // Outside click closes BMTC search popover
    const bmtcSearch = page.getByLabel('Search BMTC bus routes or stops')
    await bmtcSearch.click()
    await page.locator('.search-popover').waitFor({ state: 'visible' })
    await page.locator('.city-tag').click()
    await page.locator('.search-popover').waitFor({ state: 'hidden' })

    // Switch to Metro
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })
    await assertCleanLayout(page, `${vp.name}-metro`, true)

    // Deterministic 09:00 IST route planning (MG Road -> Yeshwanthpur)
    await page.locator('.metro-departure-controls').getByRole('button', { name: '09:00' }).click()
    const fromInput = page.getByRole('combobox', { name: 'From' })
    await fromInput.click()
    await fromInput.fill('MG Road')
    await page.getByRole('option', { name: /MG Road/i }).click()

    const toInput = page.getByRole('combobox', { name: 'To' })
    await toInput.click()
    await toInput.fill('Yeshwanthpur')
    await page.getByRole('option', { name: /Yeshwanthpur/i }).click()

    await page.getByRole('radiogroup', { name: 'Metro route options' }).waitFor({ state: 'visible' })
    const fareCard = page.getByRole('region', { name: 'Metro fare estimate' })
    await fareCard.waitFor({ state: 'visible' })

    if (vp.name === 'desktop-1920x1080' || vp.name === 'mobile-360x640' || vp.name === 'mobile-landscape-844x390') {
      await page.screenshot({ path: `${ARTIFACT_DIR}/qa-${vp.name}-metro-journey.png` })
    }

    // Follow -> 3D Ride -> Front/Orbit/Chase -> 2D Follow -> Exit
    await page.getByRole('button', { name: 'Follow journey' }).click()
    const followCard = page.getByRole('region', { name: 'Metro journey tracking' })
    await followCard.waitFor({ state: 'visible' })
    await followCard.getByRole('button', { name: 'Ride in 3D' }).click()

    const ridePanel = page.getByRole('region', { name: '3D Metro ride controls' })
    await ridePanel.waitFor({ state: 'visible' })
    const rideBounds = await ridePanel.boundingBox()
    assert(rideBounds && rideBounds.y >= 0 && rideBounds.y + rideBounds.height <= vp.height, `${vp.name}: Ride panel out of viewport`)
    const timelineContained = await page.evaluate(() => {
      const panel = document.querySelector('.ride-panel')?.getBoundingClientRect()
      const row = document.querySelector('.ride-timeline-row')?.getBoundingClientRect()
      const endLabel = document.querySelector('.ride-timeline-row > span:last-child')?.getBoundingClientRect()
      if (!panel || !row || !endLabel) return false
      return row.right <= panel.right + 1 && endLabel.right <= panel.right + 1
    })
    assert.equal(timelineContained, true, `${vp.name}: Ride timeline slider overflowed .ride-panel`)

    await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
    await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
    await ridePanel.getByRole('radio', { name: 'Chase camera' }).click()

    if (vp.name === 'laptop-1440x900' || vp.name === 'mobile-390x844') {
      await page.screenshot({ path: `${ARTIFACT_DIR}/qa-${vp.name}-metro-3d-ride.png` })
    }

    await ridePanel.getByRole('button', { name: '2D Follow' }).click()
    await followCard.waitFor({ state: 'visible' })
    await followCard.getByRole('button', { name: 'Stop following Metro journey' }).click()

    // Touch target minimum 24x24 check on Metro interactive controls
    if (vp.isMobile) {
      const smallTargets = await page.evaluate(() => {
        const els = document.querySelectorAll(
          '.mode-switcher-item, .metro-fare-tab, .metro-preset-chip, .journey-swap, .metro-field-clear, .map-control-button, .theme-button',
        )
        return [...els]
          .filter((el) => getComputedStyle(el).display !== 'none')
          .map((el) => {
            const r = el.getBoundingClientRect()
            return { cls: el.className, w: Math.round(r.width), h: Math.round(r.height) }
          })
          .filter((x) => x.w > 0 && x.h > 0 && (x.w < 24 || x.h < 24))
      })
      assert.deepEqual(smallTargets, [], `${vp.name}: sub-24px touch targets: ${JSON.stringify(smallTargets)}`)
    }

    assert.deepEqual(errors, [], `${vp.name} errors: ${errors.join('; ')}`)
    await context.close()
    console.log(`Release QA viewport OK: ${vp.name} (boot ${bootMs}ms)`)
  }

  // 2. Accessibility, Keyboard Navigation, Dynamic Resize, Stability & Error Resilience
  {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      timezoneId: 'Asia/Kolkata',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    const errors = []
    const metroRequests = []
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    await setupRoutes(page, origin, metroRequests)

    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })

    // Keyboard combobox navigation in Metro
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })
    await page.locator('.metro-departure-controls').getByRole('button', { name: '09:00' }).click()

    const fromInput = page.getByRole('combobox', { name: 'From' })
    await fromInput.focus()
    await fromInput.fill('Indiranagar')
    const activedescendant = await fromInput.getAttribute('aria-activedescendant')
    assert.ok(activedescendant, 'Expected aria-activedescendant on Metro combobox')
    await page.keyboard.press('Enter')

    const toInput = page.getByRole('combobox', { name: 'To' })
    await toInput.focus()
    await toInput.fill('MG')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')

    // Peak (09:00) vs Off-peak (14:00) Smart Card discount check
    const fareCard = page.getByRole('region', { name: 'Metro fare estimate' })
    await fareCard.waitFor({ state: 'visible' })
    await page.locator('.metro-departure-controls').getByRole('button', { name: '14:00' }).click()
    await fareCard.getByText(/10% off/i).waitFor({ state: 'visible' })

    // Repeated mode switches + Follow <-> 3D Ride stability stress check
    for (let i = 0; i < 3; i++) {
      await page.getByRole('button', { name: 'Ride in 3D' }).first().click()
      await page.getByRole('region', { name: '3D Metro ride controls' }).waitFor({ state: 'visible' })
      await page.getByRole('button', { name: '2D Follow' }).click()
      await page.getByRole('region', { name: 'Metro journey tracking' }).waitFor({ state: 'visible' })
    }
    await page.getByRole('button', { name: 'Stop following Metro journey' }).click()

    for (let i = 0; i < 4; i++) {
      await page.getByRole('radio', { name: 'BMTC Bus' }).click()
      await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })
      await page.getByRole('radio', { name: 'Namma Metro' }).click()
      await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })
    }

    // Dynamic viewport resize & orientation change check (1280x800 -> 390x844 -> 844x390 -> 1440x900)
    for (const [w, h] of [
      [390, 844],
      [844, 390],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width: w, height: h })
      await assertCleanLayout(page, `resize-${w}x${h}`, true)
    }

    // Dark mode screenshot at 1440x900
    await page.getByRole('button', { name: 'Dark mode' }).click()
    await page.getByRole('button', { name: /Under construction/ }).click()
    await page.screenshot({ path: `${ARTIFACT_DIR}/qa-laptop-1440x900-metro-dark.png` })

    assert.deepEqual(errors, [], `Stability/a11y errors: ${errors.join('; ')}`)
    await context.close()
    console.log('Release QA a11y, resize, and stability checks OK')
  }

  // 2b. Reduced-motion preference verification
  {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
      timezoneId: 'Asia/Kolkata',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    await setupRoutes(page, origin, [])
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })
    const reducedTransition = await page.evaluate(() => {
      const btn = document.querySelector('.mode-switcher-item')
      return btn ? getComputedStyle(btn).transitionDuration : ''
    })
    assert.ok(parseFloat(reducedTransition) <= 0.001, `Expected reduced motion transition, got ${reducedTransition}`)
    await assertCleanLayout(page, 'reduced-motion-390x844', false)
    await context.close()
    console.log('Release QA reduced-motion check OK')
  }

  // 3. Failed Metro network JSON graceful fallback (BMTC remains healthy)
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    const errors = []
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    await setupRoutes(page, origin, [])
    await page.route('**/data/metro/network.json', (route) =>
      route.fulfill({ status: 503, contentType: 'application/json', body: 'Unavailable' }),
    )
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Metro network unavailable' }).waitFor({ state: 'visible' })
    // Switch back to BMTC -> works cleanly
    await page.getByRole('radio', { name: 'BMTC Bus' }).click()
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })
    assert.deepEqual(errors, [])
    await context.close()
    console.log('Release QA Metro network outage fallback OK')
  }
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
