import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { preview } from 'vite'
import { chromium } from 'playwright'

// Pass section names (persist, modes, sound, layout) to run only those; they are independent.
// CHRISTMAS_LIVE_MAP=1 uses the real base map (nicer screenshots); by default tiles are stubbed.
const only = process.argv.slice(2)
const runs = (section) => !only.length || only.includes(section)
const SHOTS = process.env.CHRISTMAS_SCREENSHOT_DIR || join(tmpdir(), 'bmtcradar-christmas-phase4')
mkdirSync(SHOTS, { recursive: true })

const server = await preview({ preview: { host: '127.0.0.1', port: 4447, open: false } })
const origin = server.resolvedUrls.local[0].replace(/\/$/, '')
const args = ['--enable-unsafe-swiftshader', '--autoplay-policy=document-user-activation-required']
const browser = await chromium
  .launch({ channel: 'chrome', args })
  .catch(() => chromium.launch({ args }))

const pass = (name, detail = '') => console.log(`[PASS] ${name}${detail ? `: ${detail}` : ''}`)

async function open(options = {}, { path = '/', init } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    timezoneId: 'Asia/Kolkata',
    ...options,
  })
  await context.addInitScript(() => {
    // 09:00 IST, so Metro trains are running
    const real = Date.now.bind(Date)
    const offset = Date.UTC(2026, 11, 22, 3, 30) - real()
    Date.now = () => real() + offset
    window.songs = []
    window.Audio = class extends Audio {
      constructor(...rest) {
        super(...rest)
        window.songs.push(this)
      }
    }
  })
  if (init) await context.addInitScript(init)
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  page.errors = []
  page.on('pageerror', (error) => page.errors.push(error.message))
  if (process.env.CHRISTMAS_LIVE_MAP !== '1') {
    await page.route('https://maps.reclaim.city/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        body: Buffer.alloc(0),
      }),
    )
  }
  await page.goto(origin + path, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Christmas Mode' }).waitFor()
  return page
}

const toggle = (page) => page.getByRole('button', { name: 'Christmas Mode' })
const music = (page) => page.getByRole('button', { name: 'Christmas music' })
const greeting = (page) => page.getByText('Merry Christmas, Bengaluru')
const pressed = (locator) => locator.getAttribute('aria-pressed')
const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`) })
const layers = (page) =>
  page.evaluate(() => ({
    overlays: document.querySelectorAll('[data-christmas-snow="2d"]').length,
    canvases: document.querySelectorAll('[data-christmas-snow="2d"] canvas').length,
    allCanvases: document.querySelectorAll('canvas').length,
  }))
async function expectSnow2d(page, count) {
  await page.waitForFunction(
    (n) => document.querySelectorAll('[data-christmas-snow="2d"] canvas').length === n,
    count,
  )
  assert.equal((await layers(page)).overlays, count)
}
const startFleetRide = async (page) => {
  await page.getByRole('button', { name: 'Inspect active Metro trains' }).click()
  await page.locator('.metro-fleet-card').getByRole('button', { name: 'Ride in 3D' }).click()
  const hud = page.getByRole('region', { name: '3D Metro ride controls' })
  await hud.waitFor()
  await page.getByText('Loading 3D Metro…').waitFor({ state: 'hidden' })
  return hud
}

try {
  // Off by default, persists on and off, URL query does not outlive the user's choice
  if (runs('persist')) {
    const page = await open()
    assert.equal(await pressed(toggle(page)), 'false')
    assert.equal(await music(page).count(), 0)
    assert.equal(await greeting(page).count(), 0)
    assert.equal((await layers(page)).overlays, 0)
    const chunks = await page.evaluate(() =>
      performance.getEntriesByType('resource').map((entry) => entry.name),
    )
    assert.ok(!chunks.some((name) => /christmas-(greeting|snow-overlay)/.test(name)))
    await shot(page, '01-default-off')

    await toggle(page).click()
    await greeting(page).waitFor()
    await expectSnow2d(page, 1)
    await page.keyboard.press('Tab')
    // The button transitions its outline colour
    await page.evaluate(() =>
      Promise.all(document.activeElement.getAnimations().map((animation) => animation.finished)),
    )
    const ring = await page.evaluate(() => {
      const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(document.activeElement)
      return [
        document.activeElement.getAttribute('aria-label'),
        outlineStyle,
        outlineWidth,
        outlineColor,
      ]
    })
    assert.deepEqual(ring, ['Christmas music', 'solid', '3px', 'rgb(12, 89, 69)'])
    await shot(page, '10-focus-ring')
    assert.equal(await pressed(toggle(page)), 'true')
    await page.reload()
    await greeting(page).waitFor()
    assert.equal(await pressed(toggle(page)), 'true')

    await page.getByRole('button', { name: 'Dismiss Christmas greeting' }).click()
    await greeting(page).waitFor({ state: 'detached' })
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
      'Christmas Mode',
    )
    await page.reload()
    await expectSnow2d(page, 1)
    assert.equal(await greeting(page).count(), 0)

    await toggle(page).click()
    await expectSnow2d(page, 0)
    await page.reload()
    await toggle(page).waitFor()
    assert.equal(await pressed(toggle(page)), 'false')

    await page.goto(`${origin}/?christmas=1`)
    await greeting(page).waitFor()
    await toggle(page).click()
    assert.ok(!page.url().includes('christmas='))
    await page.reload()
    await toggle(page).waitFor()
    assert.equal(await pressed(toggle(page)), 'false')
    assert.deepEqual(page.errors, [])
    pass('Default off, persistence, reload, greeting dismissal, URL override')
    await page.context().close()
  }

  // Mode switching keeps exactly one snowfall
  if (runs('modes')) {
    const page = await open({}, { path: '/?christmas=1' })
    await greeting(page).waitFor()
    await expectSnow2d(page, 1)
    await page.waitForTimeout(3000)
    const flake = await page.evaluate(() => {
      const canvas = document.querySelector('[data-christmas-snow="2d"] canvas')
      const copy = document.createElement('canvas')
      copy.width = canvas.width
      copy.height = canvas.height
      const context = copy.getContext('2d')
      context.drawImage(canvas, 0, 0)
      const { data } = context.getImageData(0, 0, copy.width, copy.height)
      let strongest = 0
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] > data[strongest + 3]) strongest = i
      return [...data.slice(strongest, strongest + 4)]
    })
    assert.ok(flake[3] > 60 && flake[0] < 150, `flakes must show on the light map: ${flake}`)
    await shot(page, '02-bmtc-light')
    for (let round = 0; round < 2; round++) {
      await page.getByRole('radio', { name: 'Namma Metro' }).click()
      await page.getByText(/active trains on map/i).waitFor()
      await expectSnow2d(page, 1)
      if (!round) await shot(page, '03-metro-2d-light')
      const hud = await startFleetRide(page)
      await expectSnow2d(page, 0)
      if (!round) {
        await page.waitForTimeout(9000)
        await page.mouse.move(400, 40)
        await shot(page, '04-metro-3d-day')
        // Off and on inside the ride
        await toggle(page).click()
        await page.waitForTimeout(1200)
        assert.equal((await layers(page)).overlays, 0)
        await shot(page, '05-metro-3d-off')
        await toggle(page).click()
        assert.equal((await layers(page)).overlays, 0)
        await hud.getByRole('button', { name: /lighting to sunset/i }).click()
        await hud.getByRole('button', { name: /lighting to night/i }).click()
        await page.waitForTimeout(9000)
        await page.mouse.move(400, 42)
        await shot(page, '06-metro-3d-night')
      }
      await hud.getByRole('button', { name: 'Exit 3D Ride and return to map' }).click()
      await hud.waitFor({ state: 'hidden' })
      await expectSnow2d(page, 1)
      await page.getByRole('radio', { name: 'BMTC Bus' }).click()
      await expectSnow2d(page, 1)
    }
    for (let i = 0; i < 7; i++) await toggle(page).click()
    await expectSnow2d(page, 0)
    assert.equal((await layers(page)).allCanvases, 1)
    assert.deepEqual(page.errors, [])
    pass('BMTC / Metro 2D / Metro 3D switching', 'one 2D layer on maps, none in 3D, no leaks')
    await page.context().close()
  }

  // Sound: starts with the mode, plays three real songs in turn, silent after a page load
  if (runs('sound')) {
    const page = await open()
    const songs = () =>
      page.evaluate(() =>
        window.songs.map(({ src, paused, currentTime, volume }) => ({
          file: src.split('/').at(-1),
          paused,
          currentTime,
          volume,
        })),
      )
    const playing = (file) =>
      page.waitForFunction(
        (name) =>
          window.songs.some((a) => a.src.endsWith(name) && !a.paused && a.currentTime > 0.3),
        file,
      )
    assert.deepEqual(await songs(), [])
    await toggle(page).click()
    await playing('jingle-bells.mp3')
    assert.equal(await pressed(music(page)), 'true')
    await page.waitForFunction(() => window.songs[0].volume > 0.45)
    const next = page.getByRole('button', { name: 'Next Christmas song' })
    await next.click()
    await playing('we-wish-you-a-merry-christmas.mp3')
    await next.click()
    await playing('joy-to-the-world.mp3')
    // The end of the last song starts the first again
    await page.evaluate(() => (window.songs[0].currentTime = window.songs[0].duration - 0.4))
    await playing('jingle-bells.mp3')
    for (const hidden of [true, false]) {
      await page.evaluate((value) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => value })
        document.dispatchEvent(new Event('visibilitychange'))
      }, hidden)
      await page.waitForFunction((want) => window.songs[0].paused === want, hidden)
    }
    await music(page).focus()
    await page.keyboard.press('Space')
    assert.equal(await pressed(music(page)), 'false')
    assert.ok((await songs()).every(({ paused }) => paused))
    await music(page).click()
    await page.waitForFunction(() => window.songs[1] && !window.songs[1].paused)
    await toggle(page).click()
    assert.ok((await songs()).every(({ paused }) => paused), 'music stops with the mode')
    await toggle(page).click()
    await page.reload()
    await music(page).waitFor()
    assert.equal(await pressed(music(page)), 'false')
    assert.deepEqual(await songs(), [])
    assert.deepEqual(page.errors, [])
    pass('Sound', 'three songs, skip, repeat, pause while hidden, silent after reload')
    await page.context().close()

    const blocked = await open(
      {},
      {
        path: '/?christmas=1',
        init: () => {
          HTMLMediaElement.prototype.play = () =>
            Promise.reject(new DOMException('blocked', 'NotAllowedError'))
        },
      },
    )
    await music(blocked).click()
    await blocked
      .getByRole('status')
      .filter({ hasText: 'browser blocked' })
      .waitFor({ state: 'attached' })
    assert.equal(await pressed(music(blocked)), 'false')
    assert.deepEqual(blocked.errors, [])
    pass('Blocked audio returns to off and is announced')
    await blocked.context().close()
  }

  // Layouts: controls on screen and clear of each other, in both themes
  for (const [name, width, height] of [
    ['desktop', 1440, 900],
    ['tablet', 820, 1180],
    ['mobile', 390, 844],
    ['small', 320, 640],
    ['landscape', 844, 390],
  ]) {
    if (!runs('layout')) break
    const mobile = width < 700
    const page = await open(
      {
        viewport: { width, height },
        isMobile: mobile,
        hasTouch: mobile,
        colorScheme: 'dark',
        reducedMotion: 'reduce',
      },
      { path: '/?christmas=1' },
    )
    await greeting(page).waitFor({ state: height > 480 ? 'visible' : 'attached' })
    await expectSnow2d(page, 1)
    await page.waitForTimeout(1500)
    await shot(page, `07-${name}-bmtc-dark`)
    const checkButtons = async (where) => {
      const bad = await page.evaluate(() => {
        const buttons = [...document.querySelectorAll('.christmas-button')].filter(
          (button) => button.offsetParent,
        )
        return buttons.flatMap((button) => {
          const box = button.getBoundingClientRect()
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          const inside = box.left >= 0 && box.right <= innerWidth && box.width >= 24
          return inside && button.contains(hit) ? [] : [button.getAttribute('aria-label')]
        })
      })
      assert.deepEqual(bad, [], `${name} ${where}`)
      const covered = await page.evaluate(() => {
        const [status, controls, rail] = [
          '.map-status',
          '.map-top-controls',
          '.map-control-rail',
        ].map((selector) => document.querySelector(selector).getBoundingClientRect())
        return [controls, rail].some(
          (box) =>
            box.width > 0 &&
            status.left < box.right &&
            status.right > box.left &&
            status.top < box.bottom &&
            status.bottom > box.top,
        )
      })
      assert.equal(covered, false, `${name} ${where}: live status is covered`)
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
      )
    }
    await checkButtons('map')
    await page.getByRole('radio', { name: 'Namma Metro' }).click()
    await page.getByText(/active trains on map/i).waitFor({ state: 'attached' })
    await checkButtons('metro map')
    await shot(page, `08-${name}-metro-dark`)
    const hud = await startFleetRide(page)
    await expectSnow2d(page, 0)
    await page.waitForTimeout(3500)
    await page.mouse.move(150, 200)
    await page.mouse.move(152, 202)
    await page.waitForTimeout(400)
    await checkButtons('3D ride')
    await shot(page, `09-${name}-3d-dark`)
    await toggle(page).focus()
    await page.keyboard.press('Space')
    assert.equal(await pressed(toggle(page)), 'false')
    assert.ok(await hud.isVisible())
    assert.deepEqual(page.errors, [])
    pass(`Layout ${name} ${width}x${height}`)
    await page.context().close()
  }
} finally {
  await browser.close()
  await server.close()
}
process.exit(0)
