import assert from 'node:assert/strict'
import { preview } from 'vite'
import { chromium } from 'playwright'

const emptyMapStyle = JSON.stringify({
  version: 8,
  sources: {},
  layers: [],
})

const server = await preview({ preview: { host: '127.0.0.1', port: 4422, open: false } })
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
    const metroRequests = []
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    page.on('request', (req) => {
      if (req.url().includes('/data/metro/')) metroRequests.push(req.url())
    })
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
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })
    assert.deepEqual(metroRequests, [], `${profile.name}: Metro assets must load lazily`)

    // Switch to Namma Metro
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })

    // Select 09:00 IST departure for deterministic daytime route check
    await page.locator('.metro-departure-controls').getByRole('button', { name: '09:00' }).click()

    // Search and select origin: MG Road
    const fromInput = page.getByRole('combobox', { name: 'From' })
    await fromInput.click()
    await fromInput.fill('MG')
    // Non-operational planned Blue Line station must not appear
    assert.equal(await page.getByRole('option', { name: /Blue Line/i }).count(), 0)
    await page.getByRole('option', { name: /MG Road/i }).click()

    // Search and select destination: Kalena Agrahara (Pink Line, 3 interchanges!)
    const toInput = page.getByRole('combobox', { name: 'To' })
    await toInput.click()
    await toInput.fill('Kalena')
    await page.getByRole('option', { name: /Kalena Agrahara/i }).click()

    // Verify route calculation & interchange details
    await page.getByRole('radiogroup', { name: 'Metro route options' }).waitFor({ state: 'visible' })
    await page.getByText('3 interchanges', { exact: true }).waitFor({ state: 'visible' })
    await page.getByText(/Change at/i).first().waitFor({ state: 'visible' })

    // Verify Fare Panel across all 5 ticket categories
    const fareCard = page.getByRole('region', { name: 'Metro fare estimate' })
    await fareCard.waitFor({ state: 'visible' })
    await fareCard.getByText(/does not sell or issue Metro tickets/i).waitFor({ state: 'visible' })

    await fareCard.getByRole('tab', { name: 'Token' }).click()
    await fareCard.getByText(/₹\d+/).first().waitFor({ state: 'visible' })

    await fareCard.getByRole('tab', { name: 'QR Ticket' }).click()
    await fareCard.getByText(/₹\d+/).first().waitFor({ state: 'visible' })

    await fareCard.getByRole('tab', { name: 'Smart Card' }).click()
    await fareCard.getByText(/% off/i).waitFor({ state: 'visible' })

    await fareCard.getByRole('tab', { name: 'Group Ticket' }).click()
    await fareCard.getByLabel('Passengers').fill('10')
    await fareCard.getByText(/25–1,000 passengers/i).waitFor({ state: 'visible' })
    await fareCard.getByRole('button', { name: '25', exact: true }).click()
    await fareCard.getByText(/15% group concession/i).waitFor({ state: 'visible' })

    await fareCard.getByRole('tab', { name: 'Day Pass' }).click()
    await fareCard.getByText('1-Day Mobile QR Pass').waitFor({ state: 'visible' })

    // Swap origin & destination
    await page.getByRole('button', { name: 'Swap origin and destination Metro stations' }).click()
    assert.equal(await fromInput.inputValue(), 'Kalena Agrahara')
    assert.equal(await toInput.inputValue(), 'MG Road')

    // No horizontal overflow
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    )
    assert.equal(hasOverflow, false, `${profile.name}: horizontal overflow detected`)

    // Switch back to BMTC and verify BMTC planner works cleanly
    await page.getByRole('radio', { name: 'BMTC Bus' }).click()
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })
    assert.equal(await page.getByRole('region', { name: 'Metro fare estimate' }).count(), 0)

    assert.deepEqual(errors, [], `${profile.name} errors: ${errors.join('; ')}`)
    await context.close()
    console.log(`Metro Phase 3 E2E OK (${profile.name})`)
  }
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
