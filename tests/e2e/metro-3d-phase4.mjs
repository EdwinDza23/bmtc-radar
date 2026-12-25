import assert from 'node:assert/strict'
import { preview } from 'vite'
import { chromium } from 'playwright'

const emptyMapStyle = JSON.stringify({
  version: 8,
  sources: {},
  layers: [],
})

const server = await preview({ preview: { host: '127.0.0.1', port: 4428, open: false } })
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

const VIEWPORTS = [
  { name: 'desktop-1280x800', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
  { name: 'mobile-390x844', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
]

const browser = await launchBrowser()

try {
  for (const profile of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: profile.viewport,
      isMobile: profile.isMobile,
      hasTouch: profile.hasTouch,
      timezoneId: 'Asia/Kolkata',
    })
    await installIstMorningClock(context)
    const page = await context.newPage()
    page.setDefaultTimeout(18_000)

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

    // 1. Wait for live-scheduled Metro fleet provider to populate trains
    await page.getByText(/active trains on map/i).waitFor({ state: 'visible' })
    const trackBtn = page.getByRole('button', { name: 'Inspect active Metro trains' })
    await trackBtn.waitFor({ state: 'visible' })
    await trackBtn.click()

    // 2. Selected train details card opens with Scheduled / Estimated attribution (never Live GPS)
    const trainCard = page.locator('.metro-fleet-card')
    await trainCard.waitFor({ state: 'visible' })
    await trainCard.getByText('Simulated (scheduled)').waitFor({ state: 'visible' })
    await trainCard.getByText('Timetable simulation · not live GPS').waitFor({ state: 'visible' })
    assert.equal(await trainCard.getByText(/^Live GPS$/i).count(), 0)

    const initialCounter = await trainCard.locator('.metro-fleet-switch-count').textContent()
    assert.ok(initialCounter && initialCounter.replace(/\s/g, '').startsWith('1/'))

    // 3. Switch between trains in 2D and verify card updates
    await trainCard.getByRole('button', { name: 'Next active train' }).click()
    const secondCounter = await trainCard.locator('.metro-fleet-switch-count').textContent()
    assert.ok(secondCounter && secondCounter.replace(/\s/g, '').startsWith('2/'))
    await trainCard.getByRole('button', { name: 'Previous active train' }).click()
    assert.equal(await trainCard.locator('.metro-fleet-switch-count').textContent(), initialCounter)

    // 4. Follow selected train + manual map drag + Camera reset
    await trainCard.getByRole('button', { name: 'Follow train' }).click()
    await trainCard.getByRole('button', { name: 'Following' }).waitFor({ state: 'visible' })

    // Manual map drag interaction
    await page.mouse.move(profile.viewport.width / 2, profile.viewport.height / 2)
    await page.mouse.down()
    await page.mouse.move(profile.viewport.width / 2 + 40, profile.viewport.height / 2 + 25)
    await page.mouse.up()

    // Reset camera to train
    await trainCard.getByRole('button', { name: 'More train actions' }).click()
    await trainCard.getByRole('menuitem', { name: 'Reset camera to train' }).click()

    // 5. Launch 3D Metro Experience for the fleet train
    await trainCard.getByRole('button', { name: 'Ride in 3D' }).click()
    const ridePanel = page.getByRole('region', { name: '3D Metro ride controls' })
    await ridePanel.waitFor({ state: 'visible' })
    await ridePanel.getByText('Scheduled / Estimated').waitFor({ state: 'visible' })
    await ridePanel.getByText('km/h est.').waitFor({ state: 'visible' })

    // Verify camera modes (Front, Orbit, Chase)
    for (const cam of ['Front', 'Orbit', 'Chase']) {
      await ridePanel.getByRole('radio', { name: `${cam} camera` }).click()
      await page.waitForTimeout(250)
    }

    // Verify train switching inside 3D experience & lighting + camera reset
    const countBefore = await ridePanel.locator('.ride-fleet-count').textContent()
    await ridePanel.getByRole('button', { name: 'Next active train' }).click()
    const countAfter = await ridePanel.locator('.ride-fleet-count').textContent()
    assert.notEqual(countAfter, countBefore, 'Expected active train index to advance in 3D Ride')

    await ridePanel.getByRole('button', { name: 'Reset camera' }).click()
    await ridePanel.getByRole('button', { name: /Switch lighting to/i }).click()

    // Verify switching back to 2D Follow restores the train card in Following state
    await ridePanel.getByRole('button', { name: '2D Follow' }).click()
    await ridePanel.waitFor({ state: 'hidden' })
    await trainCard.waitFor({ state: 'visible' })
    await trainCard.getByRole('button', { name: 'Following' }).waitFor({ state: 'visible' })

    // Close train card and switch to BMTC Bus -> verify clean teardown and zero regressions
    await trainCard.getByRole('button', { name: 'Close train details' }).click()
    await trainCard.waitFor({ state: 'hidden' })

    await page.getByRole('radio', { name: 'BMTC Bus' }).click()
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })
    assert.equal(await page.locator('.metro-fleet-card').count(), 0)
    assert.equal(await page.getByRole('region', { name: '3D Metro ride controls' }).count(), 0)

    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    )
    assert.equal(hasOverflow, false, `${profile.name}: horizontal overflow detected`)
    assert.deepEqual(errors, [], `${profile.name} errors: ${errors.join('; ')}`)
    await context.close()
    console.log(`Phase 4 Live Fleet + 3D E2E OK (${profile.name})`)
  }

  // WebGL-unavailable fallback for fleet 3D Ride
  {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      timezoneId: 'Asia/Kolkata',
    })
    await installIstMorningClock(context)
    await context.addInitScript(() => {
      const origGetContext = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') return null
        return origGetContext.call(this, type, ...args)
      }
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    await page.route('https://**/*', (route) => {
      if (route.request().url().includes('basemaps.cartocdn.com')) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: emptyMapStyle,
          headers: { 'access-control-allow-origin': '*' },
        })
      }
      return route.fulfill({ status: 503, body: 'Offline QA route' })
    })

    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('button', { name: 'Inspect active Metro trains' }).click()
    const trainCard = page.locator('.metro-fleet-card')
    await trainCard.waitFor({ state: 'visible' })
    await trainCard.getByRole('button', { name: 'Ride in 3D' }).click()
    await trainCard.getByText(/WebGL unavailable/i).waitFor({ state: 'visible' })
    await trainCard.getByRole('button', { name: 'Following' }).waitFor({ state: 'visible' })
    await context.close()
    console.log('Phase 4 Fleet WebGL fallback E2E OK')
  }
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
