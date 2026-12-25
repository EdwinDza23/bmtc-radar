import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { MercatorCoordinate } from 'maplibre-gl'
import * as THREE from 'three'
import {
  createChristmasRideScene,
  type ChristmasRideFrame,
  type ChristmasRideLeg,
} from '../../src/features/christmas/index.ts'
import {
  CHRISTMAS_TRACK_SNOW_VISIBLE_METERS,
  CHRISTMAS_TRACK_SNOW_VISIBLE_COMPACT_METERS,
} from '../../src/features/christmas/christmas-config.ts'
import { buildTrackFrameSampler } from '../../src/features/metro/metro-environment3d.ts'

const METRES = 1e-8
const TRACK_METERS = 12_000

/** Straight elevated corridor heading north from the anchor. */
function buildLeg(): ChristmasRideLeg {
  return {
    lineId: 'purple',
    group: new THREE.Group(),
    anchor: { x: 0.5, y: 0.5, z: 0 } as MercatorCoordinate,
    metres: METRES,
    frameSampler: buildTrackFrameSampler([
      { x: 0, y: 0 },
      { x: 0, y: TRACK_METERS },
    ]),
    elevSampler: {
      knots: [],
      sampleAt: () => ({ metroZ: 10, pitchRad: 0, structure: 'elevated' }),
    } as unknown as ChristmasRideLeg['elevSampler'],
    stationCenters: [600],
  }
}

function buildScene(options: { compact?: boolean } = {}) {
  const compiled = new Set<THREE.Material>()
  const deletedShaders: unknown[] = []
  const program = { vertexShader: 'vertex', fragmentShader: 'fragment' }
  let finishCompile = () => {}
  const compiling = new Promise<void>((done) => {
    finishCompile = done
  })
  const leg = buildLeg()
  const worldGroup = new THREE.Group()
  const roots: THREE.Object3D[] = []
  const christmas = createChristmasRideScene({
    renderer: {
      compileAsync: async (root: THREE.Object3D) => {
        roots.push(root)
        root.traverse((o) => {
          if (o instanceof THREE.Mesh || o instanceof THREE.Points) compiled.add(o.material)
        })
        await compiling
        return root
      },
      getContext: () => ({ deleteShader: (s: unknown) => deletedShaders.push(s) }),
      properties: {
        get: (m: THREE.Material) =>
          compiled.has(m) ? { programs: new Map([['key', program]]) } : {},
      },
    } as unknown as THREE.WebGLRenderer,
    scene: new THREE.Scene(),
    camera: new THREE.Camera(),
    worldGroup,
    legs: [leg],
    cityGroup: new THREE.Group(),
    lighting: 'day',
    reducedMotion: false,
    compact: options.compact ?? false,
  })
  let timeSec = 100
  /** Renders one frame with the train `north` metres up the line. */
  const frame = (north = 0, extra: Partial<ChristmasRideFrame> = {}) => {
    timeSec += 1 / 60
    christmas.update({
      timeSec,
      dtSec: 1 / 60,
      lighting: 'day',
      reducedMotion: false,
      frameOrigin: { x: 0.5, y: 0.5 - north * METRES, z: 0 } as MercatorCoordinate,
      frameMetres: METRES,
      baseZMeters: 10,
      surfaceVisible: true,
      trainsVisible: true,
      cars: [],
      consists: [],
      projectLonLat: () => ({ x: 0, y: 0 }),
      projection: new THREE.Matrix4().makePerspective(-1, 1, 1, -1, 1, 1000),
      viewportWidth: 1440,
      viewportHeight: 900,
      ...extra,
    })
  }
  const ribbon = () =>
    leg.group.children.find((o) => o instanceof THREE.Mesh && o.geometry.userData.chunks) as
      THREE.Mesh | undefined
  const snowfall = () => {
    let found: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | undefined
    worldGroup.traverse((o) => {
      if (o instanceof THREE.Points && o.geometry.getAttribute('aDrift')) found = o as typeof found
    })
    return found!
  }
  const becomeReady = async () => {
    for (let i = 0; i < 6; i++) frame()
    finishCompile()
    await new Promise((done) => setImmediate(done))
    frame()
  }
  return {
    christmas,
    leg,
    worldGroup,
    roots,
    compiled,
    deletedShaders,
    frame,
    ribbon,
    snowfall,
    becomeReady,
  }
}

const shown = (object: THREE.Object3D) => {
  let visible = true
  object.traverseAncestors((o) => {
    visible &&= o.visible
  })
  return visible && object.visible
}

describe('Christmas ride scene', () => {
  it('builds one piece per frame and stays hidden until its shaders are compiled', async () => {
    const s = buildScene()
    s.frame()
    assert.ok(s.snowfall(), 'snowfall comes first')
    assert.equal(s.ribbon(), undefined, 'the track snow waits for a later frame')
    for (let i = 0; i < 5; i++) s.frame()
    assert.equal(s.christmas.isReady, false)
    assert.equal(shown(s.snowfall()), false)
    assert.equal(shown(s.ribbon()!), false)

    await s.becomeReady()
    assert.equal(s.christmas.isReady, true)
    assert.equal(shown(s.snowfall()), true)
    assert.equal(shown(s.ribbon()!), true)
    s.christmas.dispose()
  })

  it('compiles the city props with the shader variant that real props use', async () => {
    const s = buildScene()
    await s.becomeReady()
    const sample = s.roots.find((root) => !root.parent) as THREE.Mesh
    // Three.js switches to flat shading when a geometry has no normals
    assert.ok(sample.geometry.getAttribute('normal') && sample.geometry.getAttribute('position'))
    s.christmas.dispose()
  })

  it('can be switched off at any moment, including while shaders compile', async () => {
    for (let frames = 0; frames < 8; frames++) {
      const s = buildScene()
      for (let i = 0; i < frames; i++) s.frame()
      s.christmas.dispose()
      s.christmas.dispose()
      await s.becomeReady()
      assert.equal(s.christmas.isReady, false, `after ${frames} frames`)
      assert.equal(s.worldGroup.children.length, 0, `after ${frames} frames`)
      assert.equal(s.leg.group.children.length, 0, `after ${frames} frames`)
      assert.equal(s.deletedShaders.length, s.compiled.size * 2, `after ${frames} frames`)
    }
  })

  it('keeps flakes fixed in the world while the train moves', async () => {
    const s = buildScene()
    await s.becomeReady()
    const { uOrigin, uVolume } = s.snowfall().material.uniforms
    s.frame(25)
    assert.ok(Math.abs(uOrigin!.value.y - 25) < 1e-3)
    // Whole repeats of the volume look the same, so the offset stays small for shader precision
    s.frame(uVolume!.value.y * 40 + 25)
    assert.ok(Math.abs(uOrigin!.value.y - 25) < 1e-2)
    s.christmas.dispose()
  })

  it('sizes flakes for the drawing buffer and follows a live reduced-motion change', async () => {
    const s = buildScene()
    await s.becomeReady()
    const points = s.snowfall()
    const normal = points.geometry.drawRange.count
    s.frame(0, { viewportHeight: 2532, reducedMotion: true })
    assert.equal(points.material.uniforms.uViewportHeight!.value, 2532)
    assert.ok(points.geometry.drawRange.count < normal / 2)
    s.christmas.dispose()
  })

  it('draws only the track snow near the train', async () => {
    for (const compact of [false, true]) {
      const s = buildScene({ compact })
      await s.becomeReady()
      const geometry = s.ribbon()!.geometry
      const total = geometry.index!.count
      const reach = compact
        ? CHRISTMAS_TRACK_SNOW_VISIBLE_COMPACT_METERS
        : CHRISTMAS_TRACK_SNOW_VISIBLE_METERS
      const north = TRACK_METERS / 2
      s.frame(north)
      const { start, count } = geometry.drawRange
      assert.ok(count < total / 2, `${count} of ${total}`)

      const drawn = { min: Infinity, max: -Infinity }
      const position = geometry.getAttribute('position')
      for (let i = start; i < start + count; i++) {
        const y = position.getY(geometry.index!.getX(i))
        drawn.min = Math.min(drawn.min, y)
        drawn.max = Math.max(drawn.max, y)
      }
      assert.ok(drawn.min <= north - reach && drawn.max >= north + reach, 'no gap within reach')

      s.frame(TRACK_METERS + 50_000)
      assert.equal(geometry.drawRange.count, 0, 'nothing is drawn far from the line')
      s.christmas.dispose()
    }
  })

  it('uploads the displacement field at 20 Hz however fast the screen refreshes', async () => {
    const s = buildScene()
    await s.becomeReady()
    let field: THREE.Texture | undefined
    for (const u of Object.values((s.ribbon()!.material as THREE.ShaderMaterial).uniforms)) {
      if (u.value instanceof THREE.DataTexture) field = u.value
    }
    const cars = [
      {
        lat: 0,
        lon: 0,
        bearing: 0,
        zMeters: 10,
        localX: 0,
        localY: 0,
        carKey: 'a:0',
        isLead: true,
      },
    ]
    s.frame(500, { cars })
    const before = field!.version
    for (let i = 0; i < 60; i++) s.frame(500 + i * 0.4, { cars })
    const uploads = field!.version - before
    assert.ok(uploads >= 15 && uploads <= 21, `${uploads} uploads in 60 frames`)
    s.christmas.dispose()
  })
})
