import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as THREE from 'three'
import { createThreeResourceTracker } from '../../src/core/ride3d-utils.ts'
import {
  CHRISTMAS_MODE_DEFAULT,
  CHRISTMAS_SNOW_3D_MAX_PARTICLES,
  CHRISTMAS_SNOW_3D_REDUCED_PARTICLES,
  CHRISTMAS_SNOW_LIGHTING,
  CHRISTMAS_STORAGE_KEY,
  createChristmasSnowSystem,
  isChristmasModeEnvEnabled,
  resolveInitialChristmasMode,
  resolveSnowParticleBudget,
  saveChristmasMode,
} from '../../src/features/christmas/index.ts'

describe('Christmas Mode Phase 1 feature flag & GPU 3D snowfall', () => {
  it('keeps christmasMode disabled by default', () => {
    assert.equal(CHRISTMAS_MODE_DEFAULT, false)
    assert.equal(isChristmasModeEnvEnabled(undefined), false)
    assert.equal(isChristmasModeEnvEnabled(''), false)
    assert.equal(isChristmasModeEnvEnabled('false'), false)
    assert.equal(isChristmasModeEnvEnabled('true'), true)
    assert.equal(isChristmasModeEnvEnabled(' TRUE '), true)
    assert.equal(isChristmasModeEnvEnabled(true), true)

    assert.equal(resolveInitialChristmasMode({ envValue: undefined, search: '' }), false)
    assert.equal(resolveInitialChristmasMode({ envValue: 'true', search: '' }), true)
    assert.equal(resolveInitialChristmasMode({ envValue: 'false', search: '?christmas=1' }), true)
    assert.equal(resolveInitialChristmasMode({ envValue: 'true', search: '?christmas=0' }), false)
  })

  it('prefers the URL, then the saved choice, then the build flag', () => {
    const resolve = (saved: string | null, search = '', envValue = 'false') =>
      resolveInitialChristmasMode({ saved, search, envValue })
    assert.equal(resolve('on'), true)
    assert.equal(resolve('off', '', 'true'), false)
    assert.equal(resolve('on', '?christmas=0'), false)
    assert.equal(resolve('off', '?christmas=1'), true)
    assert.equal(resolve(null), false)
    assert.equal(resolve('corrupt', '', 'true'), true)
  })

  it('saves the choice and drops the query that would override it on reload', () => {
    const saved = new Map<string, string>()
    let url = ''
    const globals = globalThis as Record<string, unknown>
    const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { setItem: (key: string, value: string) => saved.set(key, value) },
    })
    globals.window = {
      location: { href: 'https://example.test/?christmas=1&x=2' },
      history: {
        state: null,
        replaceState: (_s: unknown, _t: string, next: URL) => (url = `${next}`),
      },
    }
    try {
      saveChristmasMode(false)
      assert.equal(saved.get(CHRISTMAS_STORAGE_KEY), 'off')
      assert.equal(url, 'https://example.test/?x=2')
    } finally {
      delete globals.window
      if (before) Object.defineProperty(globalThis, 'localStorage', before)
      else delete globals.localStorage
    }
  })

  it('clamps particle budget and honors reduced motion', () => {
    const normal = resolveSnowParticleBudget(false, 999999)
    assert.equal(normal.maxCount, CHRISTMAS_SNOW_3D_MAX_PARTICLES)
    assert.equal(normal.activeCount, CHRISTMAS_SNOW_3D_MAX_PARTICLES)
    assert.equal(normal.speedMultiplier, 1)

    const reduced = resolveSnowParticleBudget(true, CHRISTMAS_SNOW_3D_MAX_PARTICLES)
    assert.equal(reduced.activeCount, CHRISTMAS_SNOW_3D_REDUCED_PARTICLES)
    assert.ok(reduced.speedMultiplier < normal.speedMultiplier)
    assert.ok(reduced.driftMultiplier < normal.driftMultiplier)
    assert.equal(reduced.fpsLimit, 30)

    const tiny = resolveSnowParticleBudget(true, 100)
    assert.equal(tiny.activeCount, 100)
  })

  it('builds a GPU-driven Three.js Points snow system with custom ShaderMaterial', () => {
    const snow = createChristmasSnowSystem({
      particleCount: 600,
      lighting: 'day',
      reducedMotion: false,
      seed: 42,
    })

    assert.equal(snow.isDisposed, false)
    assert.equal(snow.stats.maxParticleCount, 600)
    assert.equal(snow.stats.activeParticleCount, 600)
    assert.ok(snow.points instanceof THREE.Points)
    assert.ok(snow.points.material instanceof THREE.ShaderMaterial)
    assert.equal(snow.points.frustumCulled, false)
    assert.equal(snow.points.castShadow, false)
    assert.equal(snow.points.material.depthWrite, false)
    assert.equal(snow.points.material.transparent, true)

    const geo = snow.points.geometry
    assert.equal(geo.getAttribute('position')?.count, 600)
    assert.equal(geo.getAttribute('aSeed')?.count, 600)
    assert.equal(geo.getAttribute('aSize')?.count, 600)
    assert.equal(geo.getAttribute('aDrift')?.count, 600)
    assert.equal(geo.drawRange.count, 600)

    snow.dispose()
    assert.equal(snow.isDisposed, true)
    assert.equal(snow.group.children.length, 0)
  })

  it('updates time, elevation, lighting tint, visibility, and reduced motion dynamically', () => {
    const snow = createChristmasSnowSystem({ particleCount: 1000, lighting: 'day' })

    snow.update({
      timeSec: 12.5,
      lighting: 'night',
      reducedMotion: true,
      baseZMeters: 10.18,
    })

    const uniforms = snow.points.material.uniforms
    assert.equal(uniforms.uTime?.value, 12.5)
    assert.equal(uniforms.uBaseZ?.value, 10.18)
    assert.equal(snow.stats.activeParticleCount, CHRISTMAS_SNOW_3D_REDUCED_PARTICLES)
    assert.equal(snow.points.geometry.drawRange.count, CHRISTMAS_SNOW_3D_REDUCED_PARTICLES)
    assert.equal(uniforms.uOpacity?.value, CHRISTMAS_SNOW_LIGHTING.night.opacity)

    snow.setVisible(false)
    assert.equal(snow.group.visible, false)
    snow.setVisible(true)
    assert.equal(snow.group.visible, true)

    snow.dispose()
  })

  it('tracks and disposes geometry and material via owned or external tracker', () => {
    let ownedGeoDisposed = 0
    let ownedMatDisposed = 0
    const snow = createChristmasSnowSystem({ particleCount: 128 })
    const origGeoDispose = snow.points.geometry.dispose.bind(snow.points.geometry)
    const origMatDispose = snow.points.material.dispose.bind(snow.points.material)
    snow.points.geometry.dispose = () => {
      ownedGeoDisposed++
      origGeoDispose()
    }
    snow.points.material.dispose = () => {
      ownedMatDisposed++
      origMatDispose()
    }
    snow.dispose()
    snow.dispose() // idempotent
    assert.equal(ownedGeoDisposed, 1)
    assert.equal(ownedMatDisposed, 1)

    const externalTracker = createThreeResourceTracker()
    let extGeoDisposed = 0
    let extMatDisposed = 0
    const snowExt = createChristmasSnowSystem({
      particleCount: 128,
      tracker: externalTracker,
    })
    const origExtGeo = snowExt.points.geometry.dispose.bind(snowExt.points.geometry)
    const origExtMat = snowExt.points.material.dispose.bind(snowExt.points.material)
    snowExt.points.geometry.dispose = () => {
      extGeoDisposed++
      origExtGeo()
    }
    snowExt.points.material.dispose = () => {
      extMatDisposed++
      origExtMat()
    }

    snowExt.dispose()
    assert.equal(extGeoDisposed, 0)
    assert.equal(extMatDisposed, 0)
    externalTracker.disposeAll()
    assert.equal(extGeoDisposed, 1)
    assert.equal(extMatDisposed, 1)
  })
})
