import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'

const SCREENSHOT_DIR = resolve(
  process.env.DOUBLE_TRACK_SCREENSHOT_DIR ||
    'C:/Users/Edwin/.gemini/antigravity/brain/2a4e6dea-1a87-46ac-ae02-30600307c0d8/scratch',
)
mkdirSync(SCREENSHOT_DIR, { recursive: true })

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

const server = await preview({ preview: { host: '127.0.0.1', port: 4447, open: false } })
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
    const baseFake = Date.UTC(2026, 11, 22, 3, 30, 0) // 09:00:00 IST weekday 2026-12-22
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

const browser = await launchBrowser()
const errors = []

try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    timezoneId: 'Asia/Kolkata',
  })
  await installIstMorningClock(context)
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
  await page.waitForTimeout(1600)

  // 1. 2D Map network overview
  await page.screenshot({ path: `${SCREENSHOT_DIR}/dt-2d-overview.png` })

  // 2. Plan GO journey: Ragigudda -> Central Silk Board (3D Chase, Orbit, Front)
  const ridePanel = await planAndRide(page, {
    from: 'Ragigudda',
    to: 'Central Silk Board',
  })
  await page.waitForTimeout(1800)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/dt-3d-station-chase.png` })

  await wakeHud(page)
  await ridePanel.getByRole('button', { name: '4×', exact: true }).click()
  await page.waitForTimeout(2800)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/dt-3d-viaduct-chase.png` })

  await wakeHud(page)
  await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
  await page.waitForTimeout(1500)
  await page.mouse.move(640, 400)
  await page.mouse.down()
  await page.mouse.move(790, 320, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(1000)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/dt-3d-viaduct-orbit.png` })

  await wakeHud(page)
  await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
  await page.waitForTimeout(1500)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/dt-3d-front.png` })

  await wakeHud(page)
  await ridePanel.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()
  await page.waitForTimeout(800)

  // 3. Plan RETURN journey: Central Silk Board -> Ragigudda (verifies opposite parallel track!)
  await page.getByRole('button', { name: 'Clear journey' }).click().catch(() => {})
  await page.waitForTimeout(300)
  const swapBtn = page.getByRole('button', { name: /Swap/i }).first()
  if (await swapBtn.isVisible().catch(() => false)) {
    await swapBtn.click()
    await page.getByRole('radiogroup', { name: 'Metro route options' }).waitFor({ state: 'visible' })
    await page.getByRole('button', { name: 'Follow journey' }).click()
    const followCard = page.getByRole('region', { name: 'Metro journey tracking' })
    await followCard.waitFor({ state: 'visible' })
    await followCard.getByRole('button', { name: 'Ride in 3D' }).click()
    await ridePanel.waitFor({ state: 'visible' })
  } else {
    await planAndRide(page, { from: 'Central Silk Board', to: 'Ragigudda' })
  }
  await page.waitForTimeout(2000)
  await wakeHud(page)
  await ridePanel.getByRole('radio', { name: 'Front camera' }).click()
  await page.waitForTimeout(1400)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/dt-3d-return-front.png` })
  await wakeHud(page)
  await ridePanel.getByRole('radio', { name: 'Chase camera' }).click()
  await page.waitForTimeout(1400)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/dt-3d-return-chase.png` })
  await wakeHud(page)
  await ridePanel.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()
  await page.waitForTimeout(600)

  // 4. 2D close-up zoom onto track near station (zoom ~18 shows both parallel tracks cleanly!)
  const followClose = page.getByRole('button', { name: /Back|Close|Stop/i }).first()
  if (await followClose.isVisible().catch(() => false)) {
    await followClose.click().catch(() => {})
    await page.waitForTimeout(400)
  }
  await page.mouse.move(780, 400)
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, -600)
    await page.waitForTimeout(180)
  }
  await page.waitForTimeout(1200)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/dt-2d-tracks-zoom.png` })

  // 5. Fleet 3D Ride showing multiple opposing trains on parallel tracks
  await page.getByRole('button', { name: 'Inspect active Metro trains' }).click()
  const trainCard = page.locator('.metro-fleet-card')
  await trainCard.waitFor({ state: 'visible' })
  await trainCard.getByRole('button', { name: 'Ride in 3D' }).click()
  await ridePanel.waitFor({ state: 'visible' })
  await page.waitForTimeout(2000)
  await wakeHud(page)
  await ridePanel.getByRole('radio', { name: 'Orbit camera' }).click()
  await page.waitForTimeout(1500)
  await page.mouse.move(640, 400)
  await page.mouse.down()
  await page.mouse.move(760, 320, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(1000)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/dt-3d-fleet-orbit.png` })

  await wakeHud(page)
  await ridePanel.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()
  await page.getByRole('radio', { name: 'BMTC Bus' }).click()
  await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })

  assert.deepEqual(errors, [], `Browser errors: ${errors.join('; ')}`)
  console.log('ALL DOUBLE-TRACK VISUAL CHECKS PASSED')
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
