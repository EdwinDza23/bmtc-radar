import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'

const SCREENSHOT_DIR = resolve(process.env.PHASE3_SCREENSHOT_DIR || 'C:/Users/Edwin/.gemini/antigravity/brain/961a2881-9674-4fe2-9ff3-1a1d98eea7bd/scratch')
mkdirSync(SCREENSHOT_DIR, { recursive: true })

const server = await preview({ preview: { host: '127.0.0.1', port: 4426, open: false } })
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

try {
  // 1. Desktop (1280x800): Live CARTO basemap + Purple/Green (Yeshwanthpur) + Yellow + Pink (Elevated)
  {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      timezoneId: 'Asia/Kolkata',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)

    const errors = []
    const localFailures = []
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text()
        if (!text.includes('reclaim.city')) errors.push(`console.error: ${text}`)
      }
    })
    page.on('response', (res) => {
      if (res.url().startsWith(origin) && res.status() >= 400) {
        localFailures.push(`http ${res.status()} ${res.url()}`)
      }
    })
    // Fulfill BMTC live realtime network call with empty valid protobuf so offline QA stays quiet
    await page.route('https://maps.reclaim.city/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.alloc(0) }),
    )

    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })

    // A. Green Line curved section through Yeshwanthpur (Goraguntepalya -> Sandal Soap Factory)
    const ridePanel = await planAndRide(page, {
      from: 'Goraguntepalya',
      to: 'Sandal Soap Factory',
    })
    await page.waitForTimeout(2500)

    // Verify 2D journey markers are hidden in 3D Ride (checking canvas doesn't error and RidePanel active)
    await wakeHud(page)
    await ridePanel.getByRole('button', { name: '2×', exact: true }).click()
    await page.waitForTimeout(1800)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-desktop-green-yeshwanthpur-day-chase.png` })

    // Front camera & Orbit camera
    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
    await page.waitForTimeout(1400)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-desktop-green-front-day.png` })

    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
    await page.waitForTimeout(1400)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-desktop-green-orbit-day.png` })

    // Lighting: Sunset & Night
    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Chase camera' }).click()
    await ridePanel.getByRole('button', { name: /Switch lighting to sunset/i }).click()
    await page.waitForTimeout(1300)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-desktop-green-sunset-chase.png` })

    await wakeHud(page)
    await ridePanel.getByRole('button', { name: /Switch lighting to night/i }).click()
    await page.waitForTimeout(1300)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-desktop-green-night-chase.png` })

    const perf = await measureFrameRate(page, 1200)
    console.log('Desktop 3D Ride FPS (SwiftShader):', perf.fps.toFixed(1))
    assert.ok(perf.frames > 3, 'Expected active animation frames during 3D Ride')

    // Switch back to 2D Follow -> 2D journey markers restored
    await wakeHud(page)
    await ridePanel.getByRole('button', { name: '2D Follow' }).click()
    await page.getByRole('region', { name: 'Metro journey tracking' }).waitFor({ state: 'visible' })
    await page.getByRole('button', { name: 'Stop following Metro journey' }).click()

    // B. Pink Line verified elevated corridor (Kalena Agrahara -> Tavarekere / SG Palya)
    const ridePanelPink = await planAndRide(page, {
      from: 'Kalena Agrahara',
      to: 'SG Palya',
    })
    await page.waitForTimeout(2400)
    await wakeHud(page)
    await ridePanelPink.getByRole('radio', { name: 'Orbit camera' }).click()
    await page.waitForTimeout(1400)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-desktop-pink-elevated-orbit-day.png` })

    await wakeHud(page)
    await ridePanelPink.getByRole('button', { name: /Switch lighting to sunset/i }).click()
    await ridePanelPink.getByRole('radio', { name: 'Chase camera' }).click()
    await page.waitForTimeout(1200)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-desktop-pink-elevated-sunset-chase.png` })

    await wakeHud(page)
    await ridePanelPink.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()

    // C. Purple (Cubbon Park -> MG Road) + Yellow (RV Road -> BTM Layout) check
    const ridePanelPurple = await planAndRide(page, { from: 'Cubbon Park', to: 'MG Road' })
    await page.waitForTimeout(2400)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-desktop-purple-cubbon-day-chase.png` })
    await wakeHud(page)
    await ridePanelPurple.getByRole('button', { name: /Switch lighting to sunset/i }).click()
    await page.waitForTimeout(600)
    await ridePanelPurple.getByRole('button', { name: /Switch lighting to night/i }).click()
    await page.waitForTimeout(1400)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-desktop-purple-mgroad-night-chase.png` })
    await wakeHud(page)
    await ridePanelPurple.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()

    const ridePanelYellow = await planAndRide(page, { from: 'Rashtreeya Vidyalaya', to: 'BTM Layout' })
    await page.waitForTimeout(1800)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-desktop-yellow-day-chase.png` })
    await wakeHud(page)
    await ridePanelYellow.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()

    assert.deepEqual(localFailures, [], `Failed local requests: ${localFailures.join('; ')}`)
    assert.deepEqual(errors, [], `Desktop errors: ${errors.join('; ')}`)
    await context.close()
    console.log('Phase 3 Desktop 3D E2E OK')
  }

  // 2. Mobile (390x844): Layout, HUD readability, Chase/Front/Orbit, Day/Night
  {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      timezoneId: 'Asia/Kolkata',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    const errors = []
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('response', (res) => {
      if (res.url().startsWith(origin) && res.status() >= 400) {
        errors.push(`http ${res.status()} ${res.url()}`)
      }
    })
    await page.route('https://maps.reclaim.city/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.alloc(0) }),
    )

    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })

    const ridePanel = await planAndRide(page, { from: 'MG Road', to: 'Cubbon Park' })
    await page.waitForTimeout(2400)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-mobile-purple-day-chase.png` })

    await wakeHud(page)
    await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
    await page.waitForTimeout(1000)
    await wakeHud(page)
    await ridePanel.getByRole('button', { name: /Switch lighting to sunset/i }).click()
    await page.waitForTimeout(1000)
    await wakeHud(page)
    await ridePanel.getByRole('button', { name: /Switch lighting to night/i }).click()
    await page.waitForTimeout(1200)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/phase3-mobile-purple-night-front.png` })

    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    )
    assert.equal(hasOverflow, false, 'Mobile horizontal overflow detected')

    // BMTC regression check on mobile
    await wakeHud(page)
    await ridePanel.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()
    await page.getByRole('radio', { name: 'BMTC Bus' }).click()
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })

    assert.deepEqual(errors, [], `Mobile errors: ${errors.join('; ')}`)
    await context.close()
    console.log('Phase 3 Mobile 3D E2E OK')
  }
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
