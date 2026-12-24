import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'

const SCREENSHOT_DIR = resolve(
  process.env.PHASE3_IMMERSIVE_SCREENSHOT_DIR ||
    'C:/Users/Edwin/.gemini/antigravity/brain/7f608230-9e35-4943-b3df-c94c29e0a845/scratch',
)
mkdirSync(SCREENSHOT_DIR, { recursive: true })

const emptyMapStyle = JSON.stringify({
  version: 8,
  sources: {},
  layers: [
    {
      id: 'background',
      type: 'background',
      paint: { 'background-color': '#e6e5df' },
    },
  ],
})

const server = await preview({ preview: { host: '127.0.0.1', port: 4439, open: false } })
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

async function installIstMorningClock(context) {
  await context.addInitScript(() => {
    const baseFake = Date.UTC(2026, 11, 22, 3, 30, 0) // 09:00:00 IST on weekday 2026-12-22
    const origNow = Date.now.bind(Date)
    const baseReal = origNow()
    Date.now = () => baseFake + (origNow() - baseReal)
  })
}

async function wakeHud(page) {
  await page.mouse.move(320, 40)
  await page.waitForTimeout(120)
}

async function planAndRide(page, { from, to, time = '09:00' }) {
  await page.locator('.metro-departure-controls').getByRole('button', { name: time }).click()
  const clearFrom = page.getByRole('button', { name: 'Clear From station' })
  if (await clearFrom.isVisible().catch(() => false)) await clearFrom.click()
  const fromInput = page.getByRole('combobox', { name: 'From' })
  await fromInput.click()
  await fromInput.fill(from)
  await page.getByRole('option', { name: new RegExp(from, 'i') }).first().click()

  const clearTo = page.getByRole('button', { name: 'Clear To station' })
  if (await clearTo.isVisible().catch(() => false)) await clearTo.click()
  const toInput = page.getByRole('combobox', { name: 'To' })
  await toInput.click()
  await toInput.fill(to)
  await page.getByRole('option', { name: new RegExp(to, 'i') }).first().click()

  await page.getByRole('radiogroup', { name: 'Metro route options' }).waitFor({ state: 'visible' })
  await page.getByRole('button', { name: 'Follow journey' }).click()
  const followCard = page.getByRole('region', { name: 'Metro journey tracking' })
  await followCard.waitFor({ state: 'visible' })
  await followCard.getByRole('button', { name: 'Ride in 3D' }).click()
  const ridePanel = page.getByRole('region', { name: '3D Metro ride controls' })
  await ridePanel.waitFor({ state: 'visible' })
  return ridePanel
}

async function measureFrameRate(page, durationMs = 1200) {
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

const browser = await launchBrowser()

try {
  // 1. Desktop (1280x800): Immersive 3D + Traffic + Concrete/Shadows + All 3 Camera Modes + Transitions
  {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      timezoneId: 'Asia/Kolkata',
    })
    await installIstMorningClock(context)
    const page = await context.newPage()
    page.setDefaultTimeout(22_000)

    const errors = []
    const localFailures = []
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text()
        if (!text.includes('reclaim.city') && !text.includes('ERR_NAME_NOT_RESOLVED')) {
          errors.push(`console.error: ${text}`)
        }
      }
    })
    page.on('response', (res) => {
      if (res.url().startsWith(origin) && res.status() >= 400) {
        localFailures.push(`http ${res.status()} ${res.url()}`)
      }
    })

    await page.route('https://**/*', (route) => {
      const url = route.request().url()
      if (url.includes('basemaps.cartocdn.com')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: emptyMapStyle,
          headers: { 'access-control-allow-origin': '*' },
        })
      }
      if (url.includes('maps.reclaim.city')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/octet-stream',
          body: Buffer.alloc(0),
          headers: { 'access-control-allow-origin': '*' },
        })
      }
      return route.fulfill({ status: 503, body: 'Offline QA route' })
    })

    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })

    // A. Yellow Line Double-Decker Corridor (Ragigudda -> Central Silk Board)
    const ridePanel = await planAndRide(page, {
      from: 'Ragigudda',
      to: 'Central Silk Board',
    })
    await wakeHud(page)
    await ridePanel.getByRole('button', { name: '4×', exact: true }).click()
    await page.waitForTimeout(2800)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-immersive-chase-day.png` })

    // Orbit camera + live pointer drag around moving train
    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
    await page.waitForTimeout(1400)
    await page.mouse.move(640, 400)
    await page.mouse.down()
    await page.mouse.move(740, 380, { steps: 6 })
    await page.mouse.up()
    await page.waitForTimeout(800)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-immersive-orbit-day.png` })

    // Front camera + gentle look interaction
    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
    await page.waitForTimeout(1400)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-immersive-front-day.png` })

    // Sunset & Night lighting showing traffic headlights/taillights & streetlamps
    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Chase camera' }).click()
    await ridePanel.getByRole('button', { name: /Switch lighting to sunset/i }).click()
    await page.waitForTimeout(1300)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-immersive-chase-sunset.png` })

    await wakeHud(page)
    await ridePanel.getByRole('button', { name: /Switch lighting to night/i }).click()
    await page.waitForTimeout(1300)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-immersive-chase-night.png` })

    const perf = await measureFrameRate(page, 1200)
    console.log('Phase 3 Immersive 3D FPS (SwiftShader):', perf.fps.toFixed(1))
    assert.ok(perf.frames > 3, 'Expected active animation frames during Immersive 3D Ride')

    await wakeHud(page)
    await ridePanel.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()

    // B. Multi-train Fleet 3D Ride check
    await page.getByRole('button', { name: 'Inspect active Metro trains' }).click()
    const trainCard = page.locator('.metro-fleet-card')
    await trainCard.waitFor({ state: 'visible' })
    await trainCard.getByRole('button', { name: 'Ride in 3D' }).click()
    await ridePanel.waitFor({ state: 'visible' })
    await page.waitForTimeout(1600)
    await wakeHud(page)
    await ridePanel.getByRole('button', { name: 'Next active train' }).click()
    await page.waitForTimeout(1000)
    await wakeHud(page)
    await ridePanel.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()

    // C. BMTC Bus mode regression check
    await page.getByRole('radio', { name: 'BMTC Bus' }).click()
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })

    assert.deepEqual(localFailures, [], `Failed local requests: ${localFailures.join('; ')}`)
    assert.deepEqual(errors, [], `Desktop errors: ${errors.join('; ')}`)
    await context.close()
    console.log('Phase 3 Immersive Desktop E2E OK')
  }

  // 2. Mobile (390x844): Ragigudda -> Central Silk Board
  {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      timezoneId: 'Asia/Kolkata',
    })
    await installIstMorningClock(context)
    const page = await context.newPage()
    page.setDefaultTimeout(22_000)

    const errors = []
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('response', (res) => {
      if (res.url().startsWith(origin) && res.status() >= 400) {
        errors.push(`http ${res.status()} ${res.url()}`)
      }
    })
    await page.route('https://**/*', (route) => {
      const url = route.request().url()
      if (url.includes('basemaps.cartocdn.com')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: emptyMapStyle,
          headers: { 'access-control-allow-origin': '*' },
        })
      }
      if (url.includes('maps.reclaim.city')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/octet-stream',
          body: Buffer.alloc(0),
          headers: { 'access-control-allow-origin': '*' },
        })
      }
      return route.fulfill({ status: 503, body: 'Offline QA route' })
    })

    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })

    const ridePanel = await planAndRide(page, {
      from: 'Ragigudda',
      to: 'Central Silk Board',
    })
    await page.waitForTimeout(1600)
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/phase3-immersive-mobile-chase-day.png`,
      animations: 'disabled',
    })

    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
    await page.waitForTimeout(1200)
    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
    await page.waitForTimeout(1200)

    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    )
    assert.equal(hasOverflow, false, 'Mobile horizontal overflow detected')
    assert.deepEqual(errors, [], `Mobile errors: ${errors.join('; ')}`)
    await context.close()
    console.log('Phase 3 Immersive Mobile E2E OK')
  }
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
