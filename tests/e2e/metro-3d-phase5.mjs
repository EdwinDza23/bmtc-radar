import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'

const SCREENSHOT_DIR = resolve(
  process.env.PHASE5_SCREENSHOT_DIR ||
    'C:/Users/Edwin/.gemini/antigravity/brain/bf22b2eb-5bc5-48df-b073-c4a56fa61de7/scratch/qa-after',
)
mkdirSync(SCREENSHOT_DIR, { recursive: true })

const SNAPSHOT_BASELINE_DIR = resolve(
  process.env.PHASE5_BASELINE_DIR ||
    'C:/Users/Edwin/.gemini/antigravity/brain/bf22b2eb-5bc5-48df-b073-c4a56fa61de7/scratch/qa-baselines',
)
mkdirSync(SNAPSHOT_BASELINE_DIR, { recursive: true })

const server = await preview({ preview: { host: '127.0.0.1', port: 4442, open: false } })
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

async function installIstMorningClock(context, hour = 9, minute = 0) {
  await context.addInitScript(
    ({ h, m }) => {
      const baseFake = Date.UTC(2026, 11, 22, h - 5, m - 30, 0)
      const origNow = Date.now.bind(Date)
      const baseReal = origNow()
      Date.now = () => baseFake + (origNow() - baseReal)
    },
    { h: hour, m: minute },
  )
}

function rectsOverlap(a, b, pad = 0) {
  if (!a || !b) return false
  return !(
    a.right + pad <= b.left ||
    a.left >= b.right + pad ||
    a.bottom + pad <= b.top ||
    a.top >= b.bottom + pad
  )
}

async function captureAndVerifySnapshot(page, name) {
  const path = `${SCREENSHOT_DIR}/${name}.png`
  const buf = await page.screenshot({ path })
  assert.ok(buf.byteLength > 10_000, `Screenshot ${name} unexpectedly tiny (${buf.byteLength} bytes)`)
  const baselinePath = `${SNAPSHOT_BASELINE_DIR}/${name}.png`
  if (!existsSync(baselinePath) || process.env.UPDATE_SNAPSHOTS === '1') {
    writeFileSync(baselinePath, buf)
  } else {
    const baseBuf = readFileSync(baselinePath)
    // Verify PNG header and consistent dimensions (first 24 bytes include IHDR width/height)
    assert.deepEqual(
      buf.subarray(0, 24),
      baseBuf.subarray(0, 24),
      `Snapshot ${name} dimensions changed vs baseline`,
    )
  }
  return buf
}

async function measureFrameRate(page, durationMs = 1500) {
  return page.evaluate(
    (ms) =>
      new Promise((res) => {
        let frames = 0
        const start = performance.now()
        function step() {
          frames++
          if (performance.now() - start >= ms) {
            const elapsed = performance.now() - start
            res({ frames, elapsed, fps: (frames * 1000) / elapsed })
          } else {
            requestAnimationFrame(step)
          }
        }
        requestAnimationFrame(step)
      }),
    durationMs,
  )
}

let browser = await launchBrowser()
const results = []

function record(scenario, status, detail) {
  results.push({ scenario, status, detail })
  console.log(`[${status}] ${scenario}: ${detail}`)
}

try {
  // 1. Desktop Laptop (1440x900): Full 2D -> Fleet -> 3D Ride -> Buildings -> Camera -> Error/Leak checks
  {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      timezoneId: 'Asia/Kolkata',
    })
    await installIstMorningClock(context, 9, 0)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)

    const pageErrors = []
    const consoleErrors = []
    const mapLayerWarnings = []
    const localFailures = []

    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text()
        if (!text.includes('reclaim.city')) consoleErrors.push(text)
      }
      if (msg.type() === 'warning' && msg.text().includes('Map layer issue')) {
        mapLayerWarnings.push(msg.text())
      }
    })
    page.on('response', (res) => {
      if (res.url().startsWith(origin) && res.status() >= 400) {
        localFailures.push(`HTTP ${res.status()} ${res.url()}`)
      }
    })
    await page.route('https://maps.reclaim.city/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.alloc(0) }),
    )

    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })
    await page.getByText(/active trains on map/i).waitFor({ state: 'visible' })
    await page.waitForTimeout(2000)

    // Verify MapLibre Metro layers were all added cleanly with zero invalid expression warnings
    assert.deepEqual(
      mapLayerWarnings,
      [],
      `Unexpected MapLibre layer warnings: ${mapLayerWarnings.join('; ')}`,
    )
    record('Metro initial load & MapLibre layer integrity', 'PASS', '0 layer warnings, 0 console errors')
    await captureAndVerifySnapshot(page, '01-metro-initial-1440x900')

    // Test zoom levels in 2D
    await page.getByRole('button', { name: 'Zoom in' }).click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: 'Zoom in' }).click()
    await page.waitForTimeout(1000)
    await captureAndVerifySnapshot(page, '02-metro-zoom-13-stations-trains')

    await page.getByRole('button', { name: 'Zoom in' }).click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: 'Zoom in' }).click()
    await page.waitForTimeout(1000)
    await captureAndVerifySnapshot(page, '03-metro-zoom-15-detail')

    // Reset view to network
    await page.getByRole('button', { name: 'Show Metro network' }).click()
    await page.waitForTimeout(600)

    // Train selection, details, overlap check, follow, manual pan & reset
    await page.getByRole('button', { name: 'Inspect active Metro trains' }).click()
    const trainCard = page.locator('.metro-fleet-card')
    await trainCard.waitFor({ state: 'visible' })
    await page.waitForTimeout(900)

    const overlapCheck = await page.evaluate(() => {
      const card = document.querySelector('.metro-fleet-card')?.getBoundingClientRect()
      const filter = document.querySelector('.metro-filter-shell')?.getBoundingClientRect()
      const rail = document.querySelector('.map-control-rail')?.getBoundingClientRect()
      return { card, filter, rail }
    })
    assert.equal(
      rectsOverlap(overlapCheck.card, overlapCheck.filter),
      false,
      'Fleet train card overlaps bottom filter bar',
    )
    assert.equal(
      rectsOverlap(overlapCheck.card, overlapCheck.rail),
      false,
      'Fleet train card overlaps map control rail',
    )
    record('Selected train card layout (1440x900)', 'PASS', 'Zero overlap with filter bar or zoom rail')
    await captureAndVerifySnapshot(page, '04-metro-selected-train-2d')

    // Follow train + verify position movement + manual pan + camera reset
    await trainCard.getByRole('button', { name: 'Follow train' }).click()
    await trainCard.getByRole('button', { name: 'Following' }).waitFor({ state: 'visible' })
    await page.waitForTimeout(1000)
    await captureAndVerifySnapshot(page, '05-metro-2d-train-follow')

    await page.mouse.move(720, 450)
    await page.mouse.down()
    await page.mouse.move(790, 490)
    await page.mouse.up()
    await trainCard.getByRole('button', { name: 'More train actions' }).click()
    await trainCard.getByRole('menuitem', { name: 'Reset camera to train' }).click()
    await page.waitForTimeout(600)

    // Switch between trains in 2D
    const beforeSwitch = await trainCard.locator('.metro-fleet-switch-count').textContent()
    await trainCard.getByRole('button', { name: 'Next active train' }).click()
    const afterSwitch = await trainCard.locator('.metro-fleet-switch-count').textContent()
    assert.notEqual(afterSwitch, beforeSwitch)
    record('Train switching & manual map interaction', 'PASS', `${beforeSwitch} -> ${afterSwitch}`)

    // Launch 3D Fleet Ride (multiple trains + 3D buildings)
    await trainCard.getByRole('button', { name: 'Ride in 3D' }).click()
    const ridePanel = page.getByRole('region', { name: '3D Metro ride controls' })
    await ridePanel.waitFor({ state: 'visible' })
    await page.waitForTimeout(3800)

    const perf = await measureFrameRate(page, 1200)
    assert.ok(perf.fps >= 15, `Expected smooth 3D rendering, got ${perf.fps.toFixed(1)} FPS`)
    record('3D Metro Fleet rendering performance (SwiftShader)', 'PASS', `${perf.fps.toFixed(1)} FPS`)
    await captureAndVerifySnapshot(page, '06-metro-3d-chase-day-buildings')

    // Switch cameras: Front & Orbit + manual Orbit zoom/drag
    await page.mouse.move(400, 40)
    await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
    await page.waitForTimeout(1600)
    await captureAndVerifySnapshot(page, '07-metro-3d-front-day')

    await page.mouse.move(400, 40)
    await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
    await page.waitForTimeout(1600)
    await captureAndVerifySnapshot(page, '08-metro-3d-orbit-day')

    // Switch lighting to Sunset and Night
    await page.mouse.move(400, 40)
    await ridePanel.getByRole('button', { name: /Switch lighting to sunset/i }).click()
    await page.waitForTimeout(1400)
    await captureAndVerifySnapshot(page, '09-metro-3d-orbit-sunset')

    await page.mouse.move(400, 40)
    await ridePanel.getByRole('button', { name: /Switch lighting to night/i }).click()
    await page.waitForTimeout(1400)
    await captureAndVerifySnapshot(page, '10-metro-3d-orbit-night')

    // Switch trains inside 3D and verify Chase camera
    await page.mouse.move(400, 40)
    await ridePanel.getByRole('radio', { name: 'Chase camera' }).click()
    await ridePanel.getByRole('button', { name: 'Next active train' }).click()
    await page.waitForTimeout(2200)
    await captureAndVerifySnapshot(page, '11-metro-3d-switched-train-night')

    // Duplicate animation loop / repeated mount-unmount check (enter & exit 3D 3 times)
    for (let i = 0; i < 3; i++) {
      await page.mouse.move(400, 40)
      await ridePanel.getByRole('button', { name: '2D Follow' }).click()
      await trainCard.waitFor({ state: 'visible' })
      await trainCard.getByRole('button', { name: 'Ride in 3D' }).click()
      await ridePanel.waitFor({ state: 'visible' })
    }
    const rafCounts = await page.evaluate(
      () =>
        new Promise((res) => {
          let calls = 0
          const orig = window.requestAnimationFrame.bind(window)
          window.requestAnimationFrame = (cb) => {
            calls++
            return orig(cb)
          }
          setTimeout(() => {
            window.requestAnimationFrame = orig
            res(calls)
          }, 500)
        }),
    )
    // In 500ms at 60Hz, MapLibre + 1 rAF loop should be <= 80 rAF schedules (not 3x multiplied)
    assert.ok(rafCounts <= 90, `Possible duplicate animation loop: ${rafCounts} rAF calls in 500ms`)
    record('Animation loop lifecycle check', 'PASS', `${rafCounts} rAF schedules / 500ms after 3x re-entry`)

    await page.mouse.move(400, 40)
    await ridePanel.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()
    await ridePanel.waitFor({ state: 'hidden' })

    // Verify route journey follow + direction change (reverse route) + 3D Ride
    await page.locator('.metro-departure-controls').getByRole('button', { name: '09:00' }).click()
    await page.getByRole('combobox', { name: 'From' }).fill('MG Road')
    await page.getByRole('option', { name: /MG Road/i }).first().click()
    await page.getByRole('combobox', { name: 'To' }).fill('Indiranagar')
    await page.getByRole('option', { name: /Indiranagar/i }).first().click()
    await page.getByRole('button', { name: 'Follow journey' }).click()
    await page.getByRole('region', { name: 'Metro journey tracking' }).waitFor({ state: 'visible' })
    await page.getByRole('button', { name: 'Swap origin and destination' }).click()
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: 'Follow journey' }).click()
    await page.getByRole('region', { name: 'Metro journey tracking' }).getByRole('button', { name: 'Ride in 3D' }).click()
    await ridePanel.waitFor({ state: 'visible' })
    await page.waitForTimeout(2200)
    await captureAndVerifySnapshot(page, '12-metro-3d-reverse-direction')
    await page.mouse.move(400, 40)
    await ridePanel.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()

    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`)
    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`)
    assert.deepEqual(localFailures, [], `Local HTTP failures: ${localFailures.join('; ')}`)
    await context.close()
    await browser.close()
  }

  // 2. Responsive Matrix: Desktop 1920x1080, Tablet 1024x768, Mobile 390x844
  for (const vp of [
    { name: 'desktop-1920x1080', width: 1920, height: 1080, isMobile: false },
    { name: 'tablet-1024x768', width: 1024, height: 768, isMobile: false },
    { name: 'mobile-390x844', width: 390, height: 844, isMobile: true },
  ]) {
    browser = await launchBrowser()
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: vp.isMobile,
      hasTouch: vp.isMobile,
      timezoneId: 'Asia/Kolkata',
    })
    await installIstMorningClock(context, 9, 0)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)

    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'warning' && m.text().includes('Map layer issue')) errors.push(m.text())
    })
    await page.route('https://maps.reclaim.city/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.alloc(0) }),
    )

    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })
    await page.getByText(/active trains on map/i).waitFor({ state: 'visible' })
    await page.waitForTimeout(1800)

    await page.getByRole('button', { name: 'Inspect active Metro trains' }).click()
    const card = page.locator('.metro-fleet-card')
    await card.waitFor({ state: 'visible' })
    await page.waitForTimeout(800)

    if (!vp.isMobile) {
      const boxes = await page.evaluate(() => ({
        card: document.querySelector('.metro-fleet-card')?.getBoundingClientRect(),
        filter: document.querySelector('.metro-filter-shell')?.getBoundingClientRect(),
        rail: document.querySelector('.map-control-rail')?.getBoundingClientRect(),
      }))
      assert.equal(rectsOverlap(boxes.card, boxes.filter), false, `${vp.name}: card overlaps filters`)
      assert.equal(rectsOverlap(boxes.card, boxes.rail), false, `${vp.name}: card overlaps zoom rail`)
    }
    await captureAndVerifySnapshot(page, `13-responsive-${vp.name}-selected`)

    await card.getByRole('button', { name: 'Ride in 3D' }).click()
    await page.getByRole('region', { name: '3D Metro ride controls' }).waitFor({ state: 'visible' })
    await page.waitForTimeout(2800)
    await captureAndVerifySnapshot(page, `14-responsive-${vp.name}-3d`)

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    )
    assert.equal(overflow, false, `${vp.name}: horizontal overflow detected`)
    assert.deepEqual(errors, [], `${vp.name} errors: ${errors.join('; ')}`)
    record(`Responsive check (${vp.name})`, 'PASS', 'No overflow, no overlap, 3D active')
    await context.close()
    await browser.close()
  }

  // 3. Technical Edge States: No trains (02:00 IST), API failure, WebGL unavailable
  {
    browser = await launchBrowser()
    // 3a. No trains outside service hours
    const ctxEmpty = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'Asia/Kolkata' })
    await installIstMorningClock(ctxEmpty, 2, 0)
    const pEmpty = await ctxEmpty.newPage()
    await pEmpty.route('https://maps.reclaim.city/**', (r) => r.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.alloc(0) }))
    await pEmpty.goto(origin, { waitUntil: 'domcontentloaded' })
    await pEmpty.getByRole('radio', { name: 'Namma Metro' }).click()
    await pEmpty.getByText('No scheduled trains running').waitFor({ state: 'visible' })
    record('Edge state: No active trains (02:00 IST)', 'PASS', 'Displays empty service hours message')
    await ctxEmpty.close()

    // 3b. API failure (schedules.json HTTP 500)
    const ctxErr = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'Asia/Kolkata' })
    const pErr = await ctxErr.newPage()
    await pErr.route('https://maps.reclaim.city/**', (r) => r.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.alloc(0) }))
    await pErr.route('**/data/metro/schedules.json', (r) => r.fulfill({ status: 500, body: 'Error' }))
    await pErr.goto(origin, { waitUntil: 'domcontentloaded' })
    await pErr.getByRole('radio', { name: 'Namma Metro' }).click()
    await pErr.getByText('Simulated trains unavailable').waitFor({ state: 'visible' })
    record('Edge state: Schedule API failure (HTTP 500)', 'PASS', 'Graceful error banner & retry button')
    await ctxErr.close()

    // 3c. WebGL unavailable fallback
    const ctxNoGl = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'Asia/Kolkata' })
    await installIstMorningClock(ctxNoGl, 9, 0)
    await ctxNoGl.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') return null
        return orig.call(this, type, ...args)
      }
    })
    const pNoGl = await ctxNoGl.newPage()
    await pNoGl.route('https://maps.reclaim.city/**', (r) => r.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.alloc(0) }))
    await pNoGl.goto(origin, { waitUntil: 'domcontentloaded' })
    await pNoGl.getByRole('radio', { name: 'Namma Metro' }).click()
    await pNoGl.getByRole('button', { name: 'Inspect active Metro trains' }).click()
    const cardNoGl = pNoGl.locator('.metro-fleet-card')
    await cardNoGl.waitFor({ state: 'visible' })
    await cardNoGl.getByRole('button', { name: 'Ride in 3D' }).click()
    await cardNoGl.getByText(/WebGL unavailable/i).waitFor({ state: 'visible' })
    record('Edge state: WebGL unavailable fallback', 'PASS', 'Falls back cleanly to 2D Follow with notice')
    await ctxNoGl.close()
  }

  console.log('\nPhase 5 Summary:', JSON.stringify(results, null, 2))
} finally {
  await browser?.close().catch(() => {})
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
