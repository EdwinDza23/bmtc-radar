import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'

const ARTIFACT_SCRATCH_DIR = resolve(tmpdir(), 'bmtcradar-metro-phase2-qa')
mkdirSync(ARTIFACT_SCRATCH_DIR, { recursive: true })

const bmtcNetwork = JSON.parse(readFileSync(resolve('public/data/network.json'), 'utf8'))
const sampleRoute = bmtcNetwork.routes.find((route) => route.patternCount > 0)
assert(sampleRoute, 'Expected at least one BMTC route')

const emptyMapStyle = JSON.stringify({
  version: 8,
  sources: {},
  layers: [],
})

const server = await preview({ preview: { host: '127.0.0.1', port: 4421, open: false } })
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

function rectsOverlap(a, b) {
  if (!a || !b) return false
  return !(a.x + a.width <= b.x + 2 || b.x + b.width <= a.x + 2 || a.y + a.height <= b.y + 2 || b.y + b.height <= a.y + 2)
}

const VIEWPORTS = [
  { name: 'mobile-360x640-portrait', viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true },
  { name: 'mobile-640x360-landscape', viewport: { width: 640, height: 360 }, isMobile: true, hasTouch: true },
  { name: 'mobile-390x844-portrait', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  { name: 'mobile-844x390-landscape', viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true },
  { name: 'desktop-1280x800', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
  { name: 'desktop-1440x900', viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false },
  { name: 'desktop-1920x1080', viewport: { width: 1920, height: 1080 }, isMobile: false, hasTouch: false },
]

const browser = await launchBrowser()
const layoutIssues = []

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

    // 1. Default mode is BMTC and zero Metro requests were issued.
    assert.deepEqual(metroRequests, [], `${profile.name}: Metro data should not load in BMTC mode`)
    const bmtcBtn = page.getByRole('radio', { name: 'BMTC Bus' })
    const metroBtn = page.getByRole('radio', { name: 'Namma Metro' })
    assert.equal(await bmtcBtn.getAttribute('aria-checked'), 'true')
    assert.equal(await metroBtn.getAttribute('aria-checked'), 'false')

    // 2. Touch target check on mode selector buttons
    const metroBox = await metroBtn.boundingBox()
    assert(metroBox, `${profile.name}: Metro mode button should have boundingBox`)
    if (profile.isMobile && metroBox.height < 44) {
      layoutIssues.push(`${profile.name}: Metro button height ${metroBox.height} < 44px`)
    }

    // 3. Select a BMTC route + enable Dark mode to verify cleanup + preference preservation.
    await page.getByRole('button', { name: 'Dark mode' }).click()
    assert.equal(
      await page.evaluate(() => document.documentElement.classList.contains('dark')),
      true,
    )

    const bmtcSearch = page.getByLabel('Search BMTC bus routes or stops')
    await bmtcSearch.fill(sampleRoute.number)
    await page.locator('.search-popover .route-result').first().click()
    await page.getByText('BMTC BUS ROUTE').waitFor({ state: 'visible' })

    // 4. Switch to Namma Metro via click/tap or keyboard on desktop.
    if (!profile.isMobile && profile.name === 'desktop-1280x800') {
      await bmtcBtn.focus()
      const focused1 = await page.evaluate(() => document.activeElement?.textContent?.trim())
      await page.keyboard.press('ArrowRight')
      await page.waitForTimeout(80)
      const focused2 = await page.evaluate(() => document.activeElement?.textContent?.trim())
      console.log('keyboard focus check:', { focused1, focused2 })
      await page.keyboard.press('Enter')
    } else {
      await metroBtn.click()
    }

    await page.getByRole('heading', { name: 'Explore Metro lines' }).waitFor({ state: 'visible' })
    assert.equal(await metroBtn.getAttribute('aria-checked'), 'true')
    assert.equal(await bmtcBtn.getAttribute('aria-checked'), 'false')
    assert.ok(metroRequests.length >= 2, `${profile.name}: expected Metro lazy data fetch`)

    // BMTC route details & service filter must be cleared/hidden.
    assert.equal(await page.getByText('BMTC BUS ROUTE').count(), 0)
    assert.equal(await page.getByLabel('Filter buses by service type').count(), 0)

    // Theme preference preserved.
    assert.equal(
      await page.evaluate(() => document.documentElement.classList.contains('dark')),
      true,
    )

    // Switch back to Light mode for light-mode coverage on alternating viewports.
    if (profile.name.includes('390x844') || profile.name.includes('1440x900')) {
      await page.getByRole('button', { name: 'Light mode' }).click()
    }

    // 5. Check horizontal overflow & overlapping HUD controls in Metro mode.
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    )
    assert.equal(hasOverflow, false, `${profile.name}: horizontal overflow detected in Metro mode`)

    const explorerBox = await page.locator('.explorer').boundingBox()
    const filterBox = await page.locator('.metro-filter-shell').boundingBox()
    const topCtrlBox = await page.locator('.map-top-controls').boundingBox()
    const railBox = await page.locator('.map-control-rail').boundingBox()

    if (profile.viewport.width > 700 && rectsOverlap(explorerBox, filterBox)) {
      layoutIssues.push(`${profile.name}: .explorer overlaps .metro-filter-shell`)
    }
    if (rectsOverlap(topCtrlBox, railBox)) {
      layoutIssues.push(`${profile.name}: .map-top-controls overlaps .map-control-rail`)
    }
    if (rectsOverlap(filterBox, railBox)) {
      layoutIssues.push(`${profile.name}: .metro-filter-shell overlaps .map-control-rail`)
    }

    await page.screenshot({ path: `${ARTIFACT_SCRATCH_DIR}/qa-${profile.name}-overview.png` })

    // 6. Test Network Filters & Legend popover
    const underConstFilter = page.getByRole('button', { name: /Under construction/ })
    const approvedFilter = page.getByRole('button', { name: /^Approved,/ })
    const plannedFilter = page.getByRole('button', { name: /^Planned,/ })
    const proposedFilter = page.getByRole('button', { name: /Proposed/ })

    await underConstFilter.click()
    await approvedFilter.click()
    await plannedFilter.click()
    await proposedFilter.click()

    await page.getByText('Blue Line (Phase 2A & 2B)').waitFor({ state: 'visible' })
    await page.getByText('Orange Line (Phase 3, Corridor 1)').waitFor({ state: 'visible' })
    await page.getByText('Red Line (Phase 3A)').waitFor({ state: 'visible' })

    const legendBtn = page.getByRole('button', { name: 'Toggle network status legend' })
    await legendBtn.click()
    await page.getByRole('region', { name: 'Metro network status legend' }).waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    await page.getByRole('region', { name: 'Metro network status legend' }).waitFor({ state: 'hidden' })

    // 7. Inspect Partially Operational line (Pink Line) and Under Construction line (Blue Line)
    await page.locator('.metro-line-row', { hasText: 'Pink Line' }).click()
    await page.getByText('Partially operational', { exact: true }).first().waitFor({ state: 'visible' })
    await page.getByText('Only the operational section is available for journeys.').waitFor({ state: 'visible' })
    await page.getByText('6 operational stations').waitFor({ state: 'visible' })

    await page.screenshot({ path: `${ARTIFACT_SCRATCH_DIR}/qa-${profile.name}-pink-detail.png` })

    await page.getByRole('button', { name: 'Metro network', exact: true }).click()
    await page.locator('.metro-line-row', { hasText: 'Blue Line (Phase 2A & 2B)' }).click()
    await page.getByText('Not available for journey planning').waitFor({ state: 'visible' })
    await page
      .getByText('This line is under construction and is not available for journeys yet.')
      .waitFor({ state: 'visible' })
    await page.getByText('29 stations', { exact: true }).waitFor({ state: 'visible' })
    assert.equal(
      await page.locator('.stop-timeline.is-future button').count(),
      0,
      'stations that are not open must not be selectable',
    )

    // 8. Search & inspect an interchange station (Majestic)
    const metroSearch = page.getByLabel('Search Namma Metro lines or stations')
    await metroSearch.fill('Majestic')
    await page.getByRole('button', { name: 'Stations', exact: true }).click()
    await page.locator('.search-popover .stop-result', { hasText: 'Majestic' }).first().click()
    await page.getByText('NAMMA METRO STATION · INTERCHANGE').waitFor({ state: 'visible' })
    await page.getByText('2 lines intersect').waitFor({ state: 'visible' })
    await page.getByText('Eligible for journey planning').waitFor({ state: 'visible' })

    // 9. Switch back to BMTC and verify clean restoration
    await bmtcBtn.click()
    await page.getByRole('heading', { name: 'Where’s your bus?' }).waitFor({ state: 'visible' })
    assert.equal(await page.getByLabel('Filter buses by service type').count(), 1)
    assert.equal(await page.getByText('NAMMA METRO STATION').count(), 0)

    assert.deepEqual(errors, [], `${profile.name} errors: ${errors.join('; ')}`)
    await context.close()
    console.log(`Metro Phase 2 QA OK (${profile.name})`)
  }

  assert.deepEqual(layoutIssues, [], `Layout overlaps/issues: ${layoutIssues.join('; ')}`)
} finally {
  await browser.close()
  await new Promise((resolveClose) => server.httpServer.close(resolveClose))
}
