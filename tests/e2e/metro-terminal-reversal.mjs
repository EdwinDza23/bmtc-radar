import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'

const SCREENSHOT_DIR = resolve(
  process.env.REVERSAL_SCREENSHOT_DIR ||
    'C:/Users/Edwin/.gemini/antigravity/brain/91c54a38-1b78-4634-9e0a-58ffba4227ac/scratch',
)
mkdirSync(SCREENSHOT_DIR, { recursive: true })

// Moment pink-MF-T01 enters SG Palya (tavarekere) platform_dwell (09:07:20 IST Tue 2026-12-22). It
// follows from the turnaround times in DEFAULT_METRO_TERMINAL_TIMING
const DWELL_START_MS = 1797910640000

const emptyMapStyle = JSON.stringify({
  version: 8,
  sources: {},
  layers: [
    {
      id: 'background',
      type: 'background',
      paint: { 'background-color': '#ecebe4' },
    },
  ],
})

const server = await preview({ preview: { host: '127.0.0.1', port: 4449, open: false } })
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

async function wakeHud(page) {
  await page.mouse.move(320, 40)
  await page.waitForTimeout(150)
}

async function selectTrainByLineAndStatus(page, { lineName, maxSteps = 55 }) {
  await page.getByRole('button', { name: 'Inspect active Metro trains' }).click()
  const card = page.locator('.metro-fleet-card')
  await card.waitFor({ state: 'visible' })
  for (let i = 0; i < maxSteps; i++) {
    const text = (await card.innerText()).replace(/\s+/g, ' ')
    if (text.includes(lineName) && (text.includes('Reversing') || text.includes('Terminal dwell') || text.includes('Crossover'))) {
      return text
    }
    const nextBtn = card.getByRole('button', { name: 'Next active train' })
    if (!(await nextBtn.isVisible().catch(() => false))) break
    await nextBtn.click()
    await page.waitForTimeout(60)
  }
  throw new Error(`Could not find reversing train on ${lineName}`)
}

const browser = await launchBrowser()
const errors = []

try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    timezoneId: 'Asia/Kolkata',
  })
  // Controllable deterministic IST clock so we can inspect every reversal phase cleanly
  await context.addInitScript((startMs) => {
    let offsetMs = 0
    const origNow = Date.now.bind(Date)
    const baseReal = origNow()
    Date.now = () => startMs + offsetMs + (origNow() - baseReal) * 0.05
    window.__jumpSimOffsetSec = (sec) => {
      offsetMs = sec * 1000
    }
  }, DWELL_START_MS)

  const page = await context.newPage()
  page.setDefaultTimeout(25_000)

  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text()
      if (!text.includes('reclaim.city') && !text.includes('ERR_NAME_NOT_RESOLVED')) {
        errors.push(`console.error: ${text}`)
      }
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
  await page.waitForTimeout(2200)

  // 1. 2D overview with all cycling trains
  await page.screenshot({ path: `${SCREENSHOT_DIR}/tr-2d-overview.png` })

  // 2. Select the reversing Pink Line train (SG Palya platform_dwell)
  const cardTextDwell = await selectTrainByLineAndStatus(page, { lineName: 'Pink Line' })
  console.log('DWELL CARD:', cardTextDwell)
  assert.match(cardTextDwell, /Reversing/i)
  assert.match(cardTextDwell, /Terminal dwell/i)
  assert.match(cardTextDwell, /Outbound/i)
  await page.waitForTimeout(1600)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/tr-2d-terminal-dwell.png` })

  // 3. Jump to mid-crossover_out (+39s) and verify UI updates to Crossover to reverse
  await page.evaluate(() => window.__jumpSimOffsetSec(39))
  await page.waitForTimeout(2600)
  const cardTextXover = (await page.locator('.metro-fleet-card').innerText()).replace(/\s+/g, ' ')
  console.log('CROSSOVER CARD:', cardTextXover)
  assert.match(cardTextXover, /Crossover to reverse/i)
  assert.match(cardTextXover, /Turnaround crossover/i)

  // Zoom in 2D to inspect parallel tracks + train reversing
  await page.mouse.move(780, 400)
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, -600)
    await page.waitForTimeout(120)
  }
  await page.waitForTimeout(1000)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/tr-2d-crossover-zoom.png` })

  // 4. Enter 3D Ride at platform_dwell (+10s)
  await page.evaluate(() => window.__jumpSimOffsetSec(10))
  await page.waitForTimeout(2400)
  await page.locator('.metro-fleet-card').getByRole('button', { name: 'Ride in 3D' }).click()
  const ridePanel = page.getByRole('region', { name: '3D Metro ride controls' })
  await ridePanel.waitFor({ state: 'visible' })
  await page.waitForTimeout(2200)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/tr-3d-dwell-chase.png` })

  // 5. Jump to mid-crossover_out (+39s): Chase & Orbit showing six-car train on scissors crossover!
  await page.evaluate(() => window.__jumpSimOffsetSec(39))
  await page.waitForTimeout(2800)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/tr-3d-crossover-chase.png` })

  await wakeHud(page)
  await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
  await page.waitForTimeout(1500)
  await page.mouse.move(640, 400)
  await page.mouse.down()
  await page.mouse.move(800, 310, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(1200)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/tr-3d-crossover-orbit.png` })

  // 6. Jump to reversing_pause after cab switch (+68s)
  await page.evaluate(() => window.__jumpSimOffsetSec(68))
  await page.waitForTimeout(2600)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/tr-3d-cab-switch-orbit.png` })

  // 7. Jump to active RETURN journey on opposite track (+165s)
  await page.evaluate(() => window.__jumpSimOffsetSec(165))
  await page.waitForTimeout(2600)
  await wakeHud(page)
  await ridePanel.getByRole('radio', { name: 'Chase camera' }).click()
  await page.waitForTimeout(2200)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/tr-3d-return-chase.png` })

  await wakeHud(page)
  await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
  await page.waitForTimeout(1800)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/tr-3d-return-front.png` })

  // 8. Exit 3D Ride and verify card shows RETURN · Direction 1 with updated headsign!
  await wakeHud(page)
  await ridePanel.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()
  await page.waitForTimeout(1500)
  const cardTextReturn = (await page.locator('.metro-fleet-card').innerText()).replace(/\s+/g, ' ')
  console.log('RETURN CARD:', cardTextReturn)
  assert.match(cardTextReturn, /Return/i)
  assert.match(cardTextReturn, /Kalena Agrahara/i)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/tr-2d-return-card.png` })

  // Verify clean switch back to BMTC
  await page.getByRole('radio', { name: 'BMTC Bus' }).click()
  await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })

  assert.deepEqual(errors, [], `Browser errors: ${errors.join('; ')}`)
  console.log('ALL PHASE 2 TERMINAL REVERSAL E2E CHECKS PASSED')
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
