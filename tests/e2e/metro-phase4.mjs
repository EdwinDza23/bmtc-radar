import assert from 'node:assert/strict'
import { preview } from 'vite'
import { chromium } from 'playwright'

const emptyMapStyle = JSON.stringify({
  version: 8,
  sources: {},
  layers: [],
})

const server = await preview({ preview: { host: '127.0.0.1', port: 4423, open: false } })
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

const VIEWPORTS = [
  { name: 'mobile-390x844', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  { name: 'desktop-1280x800', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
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
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)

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
      return route.fulfill({ status: 503, body: 'Offline QA route' })
    })

    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })

    // Plan MG Road -> Yeshwanthpur (Purple -> Green interchange at Majestic) at 09:00 IST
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

    // 1. Start Metro Follow
    await page.getByRole('button', { name: 'Follow journey' }).click()
    const followCard = page.getByRole('region', { name: 'Metro journey tracking' })
    await followCard.waitFor({ state: 'visible' })

    // Confirm transparent schedule labeling and NEVER Live GPS
    await followCard.getByText('Schedule-based').waitFor({ state: 'visible' })
    assert.equal(await followCard.getByText(/Live GPS/i).count(), 0)

    // Test playback speed 4x and Pause / Resume synchronization
    await followCard.getByRole('button', { name: '4×', exact: true }).click()
    await followCard.getByText('Playback speed: 4×').waitFor({ state: 'visible' })
    await followCard.getByRole('button', { name: 'Pause Metro follow' }).click()
    await followCard.getByText('Playback speed: Paused').waitFor({ state: 'visible' })
    await followCard.getByRole('button', { name: 'Resume Metro follow' }).click()

    // 2. Switch to Metro 3D Ride and verify all 3 cameras + speed sync
    await followCard.getByRole('button', { name: 'Ride in 3D' }).click()
    const ridePanel = page.getByRole('region', { name: '3D Metro ride controls' })
    await ridePanel.waitFor({ state: 'visible' })
    await ridePanel.getByText('km/h est.').waitFor({ state: 'visible' })
    assert.equal(await ridePanel.getByText(/Live GPS|km\/h actual/i).count(), 0)

    // Switch across all 7 cameras without resetting progress
    for (const cam of ['Front', 'Window', 'Side', 'Orbit', 'Aerial', 'Map', 'Chase']) {
      await ridePanel.getByRole('radio', { name: `${cam} camera` }).click()
    }

    // Verify Window seat Left/Right toggle appears and works in Window view
    await ridePanel.getByRole('radio', { name: 'Window camera' }).click()
    await ridePanel.getByRole('button', { name: 'Left window' }).click()
    await ridePanel.getByRole('button', { name: 'Right window' }).click()

    // Verify lighting cycle button works (day -> sunset -> night -> day)
    await ridePanel.getByRole('button', { name: /Switch lighting to/i }).click()
    await ridePanel.getByRole('button', { name: /Switch lighting to/i }).click()
    await ridePanel.getByRole('button', { name: /Switch lighting to/i }).click()

    // Verify Hide / Show controls toggle
    await ridePanel.getByRole('button', { name: 'Hide ride controls' }).click()
    await page.getByRole('button', { name: 'Show ride controls' }).click()
    await ridePanel.waitFor({ state: 'visible' })

    // Return to Chase camera
    await ridePanel.getByRole('radio', { name: 'Chase camera' }).click()

    // Change playback speed in 3D Ride
    await ridePanel.getByRole('button', { name: '2×', exact: true }).click()
    await ridePanel.getByText('2×', { exact: true }).first().waitFor({ state: 'visible' })

    // Switch back to 2D Follow from 3D Ride preserving Follow state
    await ridePanel.getByRole('button', { name: '2D Follow' }).click()
    await ridePanel.waitFor({ state: 'hidden' })
    await followCard.waitFor({ state: 'visible' })

    // Switch to BMTC Bus and confirm Metro tracking UI is completely cleaned up
    await page.getByRole('radio', { name: 'BMTC Bus' }).click()
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })
    assert.equal(await page.getByRole('region', { name: 'Metro journey tracking' }).count(), 0)
    assert.equal(await page.getByRole('region', { name: '3D Metro ride controls' }).count(), 0)

    // Confirm no horizontal overflow before finishing
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    )
    assert.equal(hasOverflow, false, `${profile.name}: horizontal overflow detected`)
    assert.deepEqual(errors, [], `${profile.name} errors: ${errors.join('; ')}`)
    await context.close()
    console.log(`Metro Phase 4 E2E OK (${profile.name})`)
  }

  // Dedicated WebGL-unavailable fallback E2E check
  {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      timezoneId: 'Asia/Kolkata',
    })
    await context.addInitScript(() => {
      const origGetContext = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') return null
        return origGetContext.call(this, type, ...args)
      }
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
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
      return route.fulfill({ status: 503, body: 'Offline QA route' })
    })
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.locator('.metro-departure-controls').getByRole('button', { name: '09:00' }).click()
    const fromInput = page.getByRole('combobox', { name: 'From' })
    await fromInput.click()
    await fromInput.fill('Indiranagar')
    await page.getByRole('option', { name: /Indiranagar/i }).click()
    const toInput = page.getByRole('combobox', { name: 'To' })
    await toInput.click()
    await toInput.fill('MG Road')
    await page.getByRole('option', { name: /MG Road/i }).click()
    await page.getByRole('button', { name: 'Ride in 3D' }).click()
    // Should fall back to 2D Metro Follow with explicit notice
    const followCard = page.getByRole('region', { name: 'Metro journey tracking' })
    await followCard.waitFor({ state: 'visible' })
    await followCard.getByText(/WebGL unavailable/i).waitFor({ state: 'visible' })
    await context.close()
    console.log('Metro Phase 4 WebGL fallback E2E OK')
  }
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
