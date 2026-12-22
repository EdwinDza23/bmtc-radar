import assert from 'node:assert/strict'
import { preview } from 'vite'
import { chromium } from 'playwright'

const emptyMapStyle = JSON.stringify({
  version: 8,
  sources: {},
  layers: [],
})

const server = await preview({ preview: { host: '127.0.0.1', port: 4424, open: false } })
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

try {
  // 1. Happy path: shows concise Verified badge, Last verified, Effective from, Last checked
  {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      timezoneId: 'Asia/Kolkata',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)

    const errors = []
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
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
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })
    await page.locator('.metro-departure-controls').getByRole('button', { name: '09:00' }).click()

    const fromInput = page.getByRole('combobox', { name: 'From' })
    await fromInput.click()
    await fromInput.fill('Majestic')
    await page.getByRole('option', { name: /Majestic/i }).click()

    const toInput = page.getByRole('combobox', { name: 'To' })
    await toInput.click()
    await toInput.fill('MG')
    await page.getByRole('option', { name: /MG Road/i }).click()

    const fareCard = page.getByRole('region', { name: 'Metro fare estimate' })
    await fareCard.waitFor({ state: 'visible' })
    await fareCard.getByText('Verified', { exact: true }).waitFor({ state: 'visible' })
    await fareCard.getByText('Last checked').waitFor({ state: 'visible' })
    assert.deepEqual(errors, [])
    await context.close()
  }

  // 2. Graceful degradation: corrupted/unavailable fares.json does NOT break Metro journey planning
  {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      timezoneId: 'Asia/Kolkata',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)

    const errors = []
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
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
    await page.route('**/data/metro/fares.json', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ schema: 999, broken: true }),
      }),
    )

    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })
    await page.locator('.metro-departure-controls').getByRole('button', { name: '09:00' }).click()

    const fromInput = page.getByRole('combobox', { name: 'From' })
    await fromInput.click()
    await fromInput.fill('Majestic')
    await page.getByRole('option', { name: /Majestic/i }).click()

    const toInput = page.getByRole('combobox', { name: 'To' })
    await toInput.click()
    await toInput.fill('MG')
    await page.getByRole('option', { name: /MG Road/i }).click()

    await page
      .getByRole('radiogroup', { name: 'Metro route options' })
      .waitFor({ state: 'visible' })
    const fareCard = page.getByRole('region', { name: 'Metro fare estimate' })
    await fareCard.getByText('Fare estimate unavailable').waitFor({ state: 'visible' })
    assert.deepEqual(errors, [])
    await context.close()
  }

  console.log('Metro Phase 5 E2E fare monitoring UI checks passed.')
} finally {
  await browser.close()
  server.httpServer.close()
}
