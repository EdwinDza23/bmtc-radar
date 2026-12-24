import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'

const SCREENSHOT_DIR = resolve(
  process.env.PHASE2_INFRA_SCREENSHOT_DIR ||
    'C:/Users/Edwin/.gemini/antigravity/brain/c98cdf38-fed7-4043-adc5-bbfefe3ecbc3/scratch',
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

const server = await preview({ preview: { host: '127.0.0.1', port: 4431, open: false } })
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
  // 1. Desktop (1280x800): Ragigudda -> Central Silk Board Double-Decker + Jayadeva Interchange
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
    let infraLoaded = false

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
      if (res.url().includes('/data/metro/infrastructure.json') && res.status() === 200) {
        infraLoaded = true
      }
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
    assert.equal(infraLoaded, true, 'Expected /data/metro/infrastructure.json to load')

    // A. Yellow Line Double-Decker Corridor (Ragigudda -> Central Silk Board)
    const ridePanel = await planAndRide(page, {
      from: 'Ragigudda',
      to: 'Central Silk Board',
    })
    await wakeHud(page)
    await ridePanel.getByRole('button', { name: '4×', exact: true }).click()
    await page.waitForTimeout(3200)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase2-dd-ragigudda-silkboard-chase-day.png` })

    // Orbit camera shows all 3 levels (ground road, 8m flyover, 16m metro viaduct + double-decker piers)
    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
    await page.waitForTimeout(2200)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase2-dd-ragigudda-silkboard-orbit-day.png` })

    // Front camera looking down the 16m metro track over the 8m flyover
    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
    await page.waitForTimeout(1600)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase2-dd-ragigudda-silkboard-front-day.png` })

    // Sunset & Night lighting on double-decker corridor
    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Chase camera' }).click()
    await ridePanel.getByRole('button', { name: /Switch lighting to sunset/i }).click()
    await page.waitForTimeout(1400)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase2-dd-ragigudda-silkboard-chase-sunset.png` })

    await wakeHud(page)
    await ridePanel.getByRole('button', { name: /Switch lighting to night/i }).click()
    await page.waitForTimeout(1400)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase2-dd-ragigudda-silkboard-chase-night.png` })

    const perf = await measureFrameRate(page, 1200)
    console.log('Phase 2 Double-Decker 3D FPS (SwiftShader):', perf.fps.toFixed(1))
    assert.ok(perf.frames > 3, 'Expected active animation frames during Double-Decker 3D Ride')

    // Switch back to 2D Follow & return to planner
    await wakeHud(page)
    await ridePanel.getByRole('button', { name: '2D Follow' }).click()
    await page.getByRole('region', { name: 'Metro journey tracking' }).waitFor({ state: 'visible' })
    await page.getByRole('button', { name: 'Stop following Metro journey' }).click()

    // B. Transition check: RV Road -> Bommanahalli (Normal Elevated -> Double-Decker -> Normal Elevated)
    const rideTrans = await planAndRide(page, {
      from: 'Rashtreeya Vidyalaya',
      to: 'Bommanahalli',
    })
    await page.waitForTimeout(2200)
    await wakeHud(page)
    await rideTrans.getByRole('radio', { name: 'Orbit camera' }).click()
    await page.waitForTimeout(1400)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase2-transition-rvroad-orbit-day.png` })
    await wakeHud(page)
    await rideTrans.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()

    // C. BMTC Bus mode switch regression check
    await page.getByRole('radio', { name: 'BMTC Bus' }).click()
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })

    assert.deepEqual(localFailures, [], `Failed local requests: ${localFailures.join('; ')}`)
    assert.deepEqual(errors, [], `Desktop errors: ${errors.join('; ')}`)
    await context.close()
    console.log('Phase 2 Multi-Level Metro Infrastructure Desktop E2E OK')
  }

  // 2. Mobile (390x844): Ragigudda -> Central Silk Board Double-Decker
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
      path: `${SCREENSHOT_DIR}/phase2-dd-mobile-chase-day.png`,
      animations: 'disabled',
    })

    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    )
    assert.equal(hasOverflow, false, 'Mobile horizontal overflow detected')
    assert.deepEqual(errors, [], `Mobile errors: ${errors.join('; ')}`)
    await context.close()
    console.log('Phase 2 Multi-Level Metro Infrastructure Mobile E2E OK')
  }
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
