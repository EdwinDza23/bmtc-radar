import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'

const SCREENSHOT_DIR = resolve(
  process.env.PHASE4_SCREENSHOT_DIR ||
    'C:/Users/Edwin/.gemini/antigravity/brain/eb1ad102-7516-4ac8-94ee-1781a03196f2/scratch/phase4-screenshots',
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

const server = await preview({ preview: { host: '127.0.0.1', port: 4442, open: false } })
const origin = server.resolvedUrls.local[0].replace(/\/$/, '')

async function launchBrowser() {
  try {
    return await chromium.launch({
      channel: 'chrome',
      args: ['--enable-unsafe-swiftshader', '--enable-precise-memory-info'],
    })
  } catch {
    return await chromium.launch({
      args: ['--enable-unsafe-swiftshader', '--enable-precise-memory-info'],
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

async function attachOfflineRoutes(page) {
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
}

async function wakeHud(page) {
  await page.mouse.move(320, 40)
  await page.waitForTimeout(140)
}

async function planAndRide(page, { from, to, time = '09:00' }) {
  const stopBtn = page.getByRole('button', { name: 'Stop following Metro journey' })
  if (await stopBtn.isVisible().catch(() => false)) {
    await stopBtn.click()
    await page.waitForTimeout(200)
  }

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
  const tClick = Date.now()
  await followCard.getByRole('button', { name: 'Ride in 3D' }).click()
  const ridePanel = page.getByRole('region', { name: '3D Metro ride controls' })
  await ridePanel.waitFor({ state: 'visible' })
  const rideOpenMs = Date.now() - tClick
  return { ridePanel, rideOpenMs }
}

async function samplePerf(page, durationMs = 1500) {
  return page.evaluate(
    (ms) =>
      new Promise((res) => {
        const deltas = []
        let last = performance.now()
        const start = last
        function step(now) {
          deltas.push(now - last)
          last = now
          if (now - start >= ms) {
            const elapsed = now - start
            const sorted = [...deltas].slice(1).sort((a, b) => a - b)
            const avgMs = sorted.length
              ? sorted.reduce((s, x) => s + x, 0) / sorted.length
              : 0
            const p95Ms = sorted.length
              ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
              : 0
            const maxMs = sorted.length ? sorted[sorted.length - 1] : 0
            const mem = performance.memory
              ? {
                  usedJSHeapMB: Number((performance.memory.usedJSHeapSize / 1048576).toFixed(1)),
                  totalJSHeapMB: Number((performance.memory.totalJSHeapSize / 1048576).toFixed(1)),
                }
              : null
            res({
              frames: deltas.length,
              elapsedMs: Number(elapsed.toFixed(1)),
              fps: Number(((deltas.length * 1000) / elapsed).toFixed(1)),
              avgFrameMs: Number(avgMs.toFixed(1)),
              p95FrameMs: Number(p95Ms.toFixed(1)),
              maxFrameMs: Number(maxMs.toFixed(1)),
              memory: mem,
            })
          } else {
            requestAnimationFrame(step)
          }
        }
        requestAnimationFrame(step)
      }),
    durationMs,
  )
}

async function exitRide(page, ridePanel) {
  await wakeHud(page)
  await ridePanel.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()
  await page.waitForTimeout(350)
}

const report = {
  timestamp: new Date().toISOString(),
  desktop: {},
  mobile: {},
  lowEnd: {},
}

const browser = await launchBrowser()

try {
  // =========================================================================
  // 1. Desktop (1280x800): All 5 infrastructure types, 3 cameras, Fleet, Regression
  // =========================================================================
  {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      timezoneId: 'Asia/Kolkata',
    })
    await installIstMorningClock(context)
    const page = await context.newPage()
    page.setDefaultTimeout(25_000)

    const errors = []
    const localFailures = []
    const loadMetrics = {}
    const tNavStart = Date.now()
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
      if (res.url().includes('/data/metro/infrastructure.json')) {
        loadMetrics.infraStatus = res.status()
      }
      if (res.url().startsWith(origin) && res.status() >= 400) {
        localFailures.push(`http ${res.status()} ${res.url()}`)
      }
    })

    await attachOfflineRoutes(page)
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    loadMetrics.domContentLoadedMs = Date.now() - tNavStart

    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })
    loadMetrics.metroReadyMs = Date.now() - tNavStart

    // A. Double-Decker + Interchange (Yellow: Ragigudda -> Central Silk Board)
    {
      const { ridePanel, rideOpenMs } = await planAndRide(page, {
        from: 'Ragigudda',
        to: 'Central Silk Board',
      })
      loadMetrics.firstRideOpenMs = rideOpenMs
      await wakeHud(page)
      await ridePanel.getByRole('button', { name: '4×', exact: true }).click()
      await page.waitForTimeout(2600)
      const chasePerf = await samplePerf(page, 1400)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-dd-chase-day.png` })

      // Orbit camera + pointer drag + wheel zoom test
      await wakeHud(page)
      await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
      await page.waitForTimeout(1300)
      await page.mouse.move(640, 400)
      await page.mouse.down()
      await page.mouse.move(760, 360, { steps: 6 })
      await page.mouse.up()
      await page.mouse.wheel(0, 240)
      await page.waitForTimeout(900)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-dd-orbit-zoomout-day.png` })
      const orbitPerf = await samplePerf(page, 1200)

      // Front camera along double-decker grade
      await wakeHud(page)
      await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
      await page.waitForTimeout(1300)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-dd-front-day.png` })
      const frontPerf = await samplePerf(page, 1200)

      // Sunset & Night lighting check
      await wakeHud(page)
      await ridePanel.getByRole('radio', { name: 'Chase camera' }).click()
      await ridePanel.getByRole('button', { name: /Switch lighting to sunset/i }).click()
      await page.waitForTimeout(900)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-dd-chase-sunset.png` })
      await wakeHud(page)
      await ridePanel.getByRole('button', { name: /Switch lighting to night/i }).click()
      await page.waitForTimeout(1200)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-dd-chase-night.png` })

      report.desktop.doubleDecker = { chasePerf, orbitPerf, frontPerf }
      await exitRide(page, ridePanel)
    }

    // B. Normal Elevated -> At-Grade -> Elevated (Purple: Indiranagar -> Baiyappanahalli)
    {
      const { ridePanel } = await planAndRide(page, {
        from: 'Indiranagar',
        to: 'Baiyappanahalli',
      })
      await wakeHud(page)
      await ridePanel.getByRole('button', { name: '4×', exact: true }).click()
      await page.waitForTimeout(2400)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-purple-atgrade-chase.png` })
      await wakeHud(page)
      await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
      await page.waitForTimeout(1200)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-purple-atgrade-orbit.png` })
      report.desktop.atGradePerf = await samplePerf(page, 1200)
      await exitRide(page, ridePanel)
    }

    // C. Underground Tunnel Section (Purple: Cubbon Park -> KSR Railway Station)
    {
      const { ridePanel } = await planAndRide(page, {
        from: 'Cubbon Park',
        to: 'KSR Railway',
      })
      await wakeHud(page)
      await ridePanel.getByRole('button', { name: '4×', exact: true }).click()
      await page.waitForTimeout(2200)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-purple-underground-chase.png` })
      await wakeHud(page)
      await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
      await page.waitForTimeout(1100)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-purple-underground-front.png` })
      report.desktop.undergroundPerf = await samplePerf(page, 1200)
      await exitRide(page, ridePanel)
    }

    // D. Green Line Curve + Underground Transition (Mantri Square -> Chickpete)
    {
      const { ridePanel } = await planAndRide(page, {
        from: 'Mantri Square',
        to: 'Chickpete',
      })
      await wakeHud(page)
      await ridePanel.getByRole('button', { name: '4×', exact: true }).click()
      await page.waitForTimeout(2000)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-green-underground-chase.png` })
      await exitRide(page, ridePanel)
    }

    // E. Jayadeva Interchange Transition (Yellow: RV Road -> Bommanahalli)
    {
      const { ridePanel } = await planAndRide(page, {
        from: 'Rashtreeya Vidyalaya',
        to: 'Bommanahalli',
      })
      await wakeHud(page)
      await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
      await page.waitForTimeout(2000)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-jayadeva-interchange-orbit.png` })
      await exitRide(page, ridePanel)
    }

    // F. Multiple Simultaneous Trains (Fleet 3D Ride + switching)
    {
      await page.getByRole('button', { name: 'Inspect active Metro trains' }).click()
      const trainCard = page.locator('.metro-fleet-card')
      await trainCard.waitFor({ state: 'visible' })
      await trainCard.getByRole('button', { name: 'Ride in 3D' }).click()
      const ridePanel = page.getByRole('region', { name: '3D Metro ride controls' })
      await ridePanel.waitFor({ state: 'visible' })
      await page.waitForTimeout(1800)
      const fleetPerf = await samplePerf(page, 1500)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-fleet-multitrain-chase.png` })
      await wakeHud(page)
      await ridePanel.getByRole('button', { name: 'Next active train' }).click()
      await page.waitForTimeout(1200)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-fleet-switched-train.png` })
      report.desktop.fleetPerf = fleetPerf
      await exitRide(page, ridePanel)
    }

    // G. BMTC Regression Check
    await page.getByRole('radio', { name: 'BMTC Bus' }).click()
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })

    // Re-enter Metro to verify clean teardown/re-init memory stability
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })
    const postReinitMem = await page.evaluate(() =>
      performance.memory
        ? Number((performance.memory.usedJSHeapSize / 1048576).toFixed(1))
        : null,
    )

    report.desktop.loadMetrics = loadMetrics
    report.desktop.postReinitHeapMB = postReinitMem
    report.desktop.errors = errors
    report.desktop.localFailures = localFailures

    assert.equal(loadMetrics.infraStatus, 200, 'Expected infrastructure.json 200')
    assert.deepEqual(localFailures, [], `Desktop local failures: ${localFailures.join('; ')}`)
    assert.deepEqual(errors, [], `Desktop errors: ${errors.join('; ')}`)
    await context.close()
  }

  // =========================================================================
  // 2. Mobile (390x844, touch)
  // =========================================================================
  {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      timezoneId: 'Asia/Kolkata',
    })
    await installIstMorningClock(context)
    const page = await context.newPage()
    page.setDefaultTimeout(25_000)

    const errors = []
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('response', (res) => {
      if (res.url().startsWith(origin) && res.status() >= 400) {
        errors.push(`http ${res.status()} ${res.url()}`)
      }
    })
    await attachOfflineRoutes(page)
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })

    const { ridePanel, rideOpenMs } = await planAndRide(page, {
      from: 'Ragigudda',
      to: 'Central Silk Board',
    })
    await page.waitForTimeout(1800)
    const perf = await samplePerf(page, 1400)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/p4-mobile-dd-chase.png` })

    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    )
    assert.equal(hasOverflow, false, 'Mobile horizontal overflow detected')
    assert.deepEqual(errors, [], `Mobile errors: ${errors.join('; ')}`)

    report.mobile = { rideOpenMs, perf, hasOverflow }
    await exitRide(page, ridePanel)
    await context.close()
  }

  // =========================================================================
  // 3. Lower-End Device Simulation (640x480 + 4x CPU Throttling)
  // =========================================================================
  {
    const context = await browser.newContext({
      viewport: { width: 640, height: 480 },
      timezoneId: 'Asia/Kolkata',
    })
    await installIstMorningClock(context)
    const page = await context.newPage()
    const client = await context.newCDPSession(page)
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    page.setDefaultTimeout(35_000)

    const errors = []
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    await attachOfflineRoutes(page)
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })

    const { ridePanel, rideOpenMs } = await planAndRide(page, {
      from: 'Ragigudda',
      to: 'Central Silk Board',
    })
    await page.waitForTimeout(2000)
    const perf = await samplePerf(page, 1500)
    report.lowEnd = { rideOpenMs, perf, errors }
    assert.deepEqual(errors, [], `Low-end errors: ${errors.join('; ')}`)
    await exitRide(page, ridePanel)
    await context.close()
  }

  console.log('PHASE4_REPORT_JSON:', JSON.stringify(report, null, 2))
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
