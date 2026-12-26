import * as THREE from 'three'
import type { MercatorCoordinate } from 'maplibre-gl'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import { RIDE_SKIES, type GroundLight } from './city-atmosphere3d.ts'
import {
  CITY_ANCHOR,
  FIRST_PLAIN_KIND,
  facingCarriageway,
  junctionClearance,
  tileKeyAt,
  type CityPoint,
  type CityRoad,
  type RoadNetwork,
} from './city-roads.ts'

const FOOTPATH_M = 1.9
const LAMP_SPACING_M = 32
const POLES_WITHIN_M = 420
/** Room beside the kerb for the soft, dusty edge. */
const SHOULDER_M = 0.9
/** Carriageways further apart than this are two separate roads. */
const MAX_MEDIAN_M = 16

export type RoadStrip = {
  position: number[]
  /** Metres left of the middle, metres along, half the carriageway's width, lane width. */
  lane: number[]
  /** Where the markings begin and end along the road, and whether a crossing is painted there. */
  ends: number[]
  /**
   * Class, 0 for two-way or 1 for one-way plus half the median's width, lanes per direction, 0..1
   * random number.
   */
  look: number[]
  index: number[]
}

/** Appends one road as a flat strip, wide enough for its footpaths and its half of the median. */
export function addRoadStrip(
  strip: RoadStrip,
  road: CityRoad,
  origin: CityPoint,
  medianAt: (at: CityPoint, heading: { dx: number; dy: number }) => number = () => 0,
) {
  const { xs, ys, along, width, length, kind } = road
  const half = width / 2
  const beside = kind < FIRST_PLAIN_KIND ? FOOTPATH_M + SHOULDER_M : SHOULDER_M
  const count = xs.length
  const startRoom = junctionClearance(road, true)
  const endRoom = junctionClearance(road, false)
  // Painted where streets of some size meet, not at every lane
  const crossingAt = (node: CityRoad['start']) =>
    kind < 4 && node.ends.filter((end) => end.road.kind <= 4 && !end.road.slip).length > 2 ? 1 : 0
  const seed = Math.abs(Math.sin(xs[0]! * 12.9 + ys[0]! * 78.2)) % 1

  for (let i = 0; i < count; i++) {
    const before = i > 0 ? i - 1 : 0
    const after = i < count - 1 ? i + 1 : count - 1
    const inLength = along[i]! - along[before]! || 1
    const outLength = along[after]! - along[i]! || 1
    const inX = (xs[i]! - xs[before]!) / inLength
    const inY = (ys[i]! - ys[before]!) / inLength
    const outX = (xs[after]! - xs[i]!) / outLength
    const outY = (ys[after]! - ys[i]!) / outLength
    const dx = i === 0 ? outX : i === count - 1 ? inX : inX + outX
    const dy = i === 0 ? outY : i === count - 1 ? inY : inY + outY
    const size = Math.hypot(dx, dy) || 1
    const ux = dx / size
    const uy = dy / size
    // Wider at a bend, so that both edges stay parallel to the middle
    const cos = i === 0 || i === count - 1 ? 1 : Math.max(0.6, ux * outX + uy * outY)
    // Ends reach into the junction, where the roads that meet cover each other
    const push = i === 0 ? -Math.min(half * 0.4, 2) : i === count - 1 ? Math.min(half * 0.4, 2) : 0
    const hasMore = (i === 0 ? road.start : road.end).ends.length > 1
    const shift = hasMore ? push : 0
    const base = strip.position.length / 3
    const median = medianAt({ x: xs[i]!, y: ys[i]! }, { dx: ux, dy: uy }) / 2
    for (const side of [1, -1]) {
      const reach = half + (side < 0 && median > 0 ? Math.max(beside, median + 0.2) : beside)
      strip.position.push(
        xs[i]! - origin.x + ux * shift - (uy * reach * side) / cos,
        ys[i]! - origin.y + uy * shift + (ux * reach * side) / cos,
        0,
      )
      strip.lane.push(reach * side, along[i]! + shift, half, road.laneWidth)
      strip.ends.push(startRoom, length - endRoom, crossingAt(road.start), crossingAt(road.end))
      strip.look.push(kind, road.oneWay ? 1 + median : 0, road.lanes.length, seed)
    }
    if (i > 0) strip.index.push(base - 2, base - 1, base, base, base - 1, base + 1)
  }
}

/** Grain, patches, cracks and stains in one repeating texture, one kind of noise per channel. */
export function createGroundNoise(size = 256): THREE.DataTexture {
  let state = 11
  const random = () => (state = (state * 16807) % 2147483647) / 2147483647
  const smooth = (cells: number) => {
    const grid = Float32Array.from({ length: cells * cells }, random)
    return (x: number, y: number) => {
      const gx = (x / size) * cells
      const gy = (y / size) * cells
      const x0 = Math.floor(gx)
      const y0 = Math.floor(gy)
      const fx = THREE.MathUtils.smoothstep(gx - x0, 0, 1)
      const fy = THREE.MathUtils.smoothstep(gy - y0, 0, 1)
      const at = (a: number, b: number) => grid[(a % cells) + (b % cells) * cells]!
      return THREE.MathUtils.lerp(
        THREE.MathUtils.lerp(at(x0, y0), at(x0 + 1, y0), fx),
        THREE.MathUtils.lerp(at(x0, y0 + 1), at(x0 + 1, y0 + 1), fx),
        fy,
      )
    }
  }
  const [large, middle, small, ridge, ridgeFine] = [4, 11, 37, 7, 19].map(smooth)
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const crack = Math.abs(ridge!(x, y) + 0.35 * ridgeFine!(x, y) - 0.68)
      data[i] = 255 * random()
      data[i + 1] = 255 * (0.55 * large!(x, y) + 0.45 * middle!(x, y))
      data[i + 2] = 255 * (0.5 * middle!(x, y) + 0.5 * small!(x, y))
      data[i + 3] = 255 * Math.min(1, crack * 22)
    }
  }
  const texture = new THREE.DataTexture(data, size, size)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.anisotropy = 8
  texture.needsUpdate = true
  return texture
}

/**
 * Asphalt with worn markings, kerbs and footpaths. It covers the satellite photo near the camera,
 * where the photo is blurred and full of parked cars, and dissolves into it further away.
 */
function createRoadMaterial(noise: THREE.Texture, light: GroundLight) {
  const uniforms = {
    noiseMap: { value: noise },
    photoTone: light.tone,
    photoShade: light.shade,
    lampGlow: { value: 0 },
    snowShare: { value: 0 },
  }
  const material = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false })
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = `
      attribute vec4 lane; attribute vec4 ends; attribute vec4 look;
      varying vec4 vLane; varying vec4 vEnds; varying vec4 vLook; varying vec2 vSpot;
      ${shader.vertexShader
        .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 0.0, 1.0);')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vLane = lane; vEnds = ends; vLook = look; vSpot = position.xy;`,
        )}`
    shader.fragmentShader = `
      uniform sampler2D noiseMap; uniform vec3 photoTone; uniform float photoShade;
      uniform float lampGlow; uniform float snowShare;
      varying vec4 vLane; varying vec4 vEnds; varying vec4 vLook; varying vec2 vSpot;
      // A painted line of a given width, as sharp as the pixels allow
      float stripe(float at, float halfWidth, float blur) {
        return (1.0 - smoothstep(halfWidth - blur, halfWidth + blur, abs(at))) * min(1.0, halfWidth / blur);
      }
      ${shader.fragmentShader
        .replace(
          '#include <shadowmap_pars_fragment>',
          '#include <shadowmap_pars_fragment>\n#include <shadowmask_pars_fragment>',
        )
        .replace(
          '#include <map_fragment>',
          `
          float across = vLane.x;
          float along = vLane.y;
          float halfWidth = vLane.z;
          float laneWidth = vLane.w;
          float kind = vLook.x;
          bool oneWay = vLook.y > 0.5;
          float lanes = vLook.z;
          float far = vViewPosition.z;
          vec4 fine = texture2D(noiseMap, vSpot * 0.55);
          vec4 wide = texture2D(noiseMap, vSpot * 0.043 + vLook.w);
          vec4 worn = texture2D(noiseMap, vSpot * 0.13 + 0.37);
          float blurAcross = max(0.012, fwidth(across) * 0.75);
          float blurAlong = max(0.02, fwidth(along) * 0.75);
          bool city = kind < ${FIRST_PLAIN_KIND - 0.5};
          float fromEdge = halfWidth - abs(across);

          // Asphalt: bleached and dusty, darker where tyres and dripping oil have polished it
          vec3 asphalt = mix(vec3(0.112, 0.108, 0.103), vec3(0.2, 0.19, 0.176), wide.g);
          asphalt *= 0.72 + 0.4 * fine.r * smoothstep(60.0, 8.0, far) + 0.2 * worn.b;
          float inLane = mod(halfWidth - ${(0.35).toFixed(2)} - (oneWay ? across : abs(across)), laneWidth) / laneWidth;
          float tracks = stripe(abs(inLane - 0.5) - 0.24, 0.09, 0.09);
          asphalt *= 1.0 - (city ? 0.13 : 0.07) * tracks;
          asphalt *= 1.0 - 0.1 * stripe(inLane - 0.5, 0.05, 0.08) * worn.g;
          // Repair patches and cracks
          float patchy = smoothstep(0.6, 0.72, texture2D(noiseMap, vec2(across * 0.05, along * 0.012) + vLook.w).b);
          asphalt = mix(asphalt, vec3(0.085, 0.084, 0.082) * (0.8 + 0.5 * fine.r), patchy * 0.38);
          asphalt *= 1.0 - 0.45 * (1.0 - fine.a) * smoothstep(0.45, 0.75, worn.g) * smoothstep(50.0, 10.0, far);
          vec3 dust = mix(vec3(0.33, 0.27, 0.2), vec3(0.42, 0.36, 0.28), worn.g);
          asphalt = mix(asphalt, dust, 0.75 * smoothstep(city ? 0.7 : 1.1, 0.0, fromEdge + 0.5 * worn.b - 0.25));

          // Markings stop short of a junction
          float toMouth = min(along - vEnds.x, vEnds.y - along);
          float open = smoothstep(4.6, 5.0, toMouth);
          float marks = 0.0;
          float yellow = 0.0;
          if (city && far < 260.0) {
            float wear = smoothstep(0.24, 0.6, 0.55 * worn.g + 0.45 * fine.b + 0.12);
            float dash = 1.0 - smoothstep(1.5 - blurAlong, 1.5 + blurAlong, abs(mod(along, 9.0) - 4.5));
            for (float i = 1.0; i < lanes; i++) {
              float line = halfWidth - ${(0.35).toFixed(2)} - laneWidth * i;
              marks += dash * stripe((oneWay ? across : abs(across)) - line, 0.06, blurAcross);
            }
            if (!oneWay) {
              float middle = kind < 3.5 ? stripe(abs(across) - 0.13, 0.055, blurAcross) : dash * stripe(across, 0.06, blurAcross);
              if (kind < 3.5) yellow = middle * open * wear; else marks += middle;
            }
            marks += 0.8 * stripe(fromEdge - 0.32, 0.055, blurAcross);
            marks *= open;
            // Zebra crossings and stop lines
            float mouth = along - vEnds.x < vEnds.y - along ? vEnds.z : vEnds.w;
            if (mouth > 0.5) {
              float bar = 1.0 - smoothstep(0.25 - blurAcross, 0.25 + blurAcross, abs(mod(across, 1.0) - 0.5));
              marks += bar * smoothstep(0.5 - blurAlong, 0.5 + blurAlong, toMouth) * smoothstep(3.1 + blurAlong, 3.1 - blurAlong, toMouth) * step(0.3, fromEdge);
              marks += stripe(toMouth - 4.1, 0.14, blurAlong) * step(0.3, fromEdge);
            }
            marks *= wear;
          }
          asphalt = mix(asphalt, vec3(0.62, 0.61, 0.57), min(1.0, marks) * 0.85);
          asphalt = mix(asphalt, vec3(0.62, 0.42, 0.09), min(1.0, yellow) * 0.85);

          float sheet = 1.0;
          diffuseColor.rgb = asphalt;
          if (city) {
            // Kerb stones, painted black and yellow beside a median, then a paved footpath
            float past = -fromEdge;
            float middle = vLook.y - 1.0;
            bool median = middle > 0.05 && across < 0.0;
            float kerb = smoothstep(-blurAcross, blurAcross, past);
            float paint = step(0.5, fract(along / 1.6));
            vec3 bare = vec3(0.36, 0.35, 0.33);
            // Half the medians were painted once, and dust has dulled the paint
            float coat = median ? step(0.45, vLook.w) * (0.25 + 0.6 * smoothstep(0.35, 0.7, worn.g)) * smoothstep(110.0, 25.0, far) : 0.0;
            vec3 stone = mix(bare, mix(vec3(0.06), vec3(0.5, 0.37, 0.1), paint), coat);
            stone *= 0.65 + 0.5 * worn.g;
            vec2 slab = abs(fract(vec2(past, along) / 0.6) - 0.5);
            float joint = smoothstep(0.47, 0.49, max(slab.x, slab.y)) * smoothstep(45.0, 12.0, far);
            vec3 paving = mix(vec3(0.3, 0.27, 0.24), vec3(0.39, 0.36, 0.32), worn.b) * (1.0 - 0.4 * joint);
            // Between the carriageways: dry earth with patches of planting
            float green = smoothstep(0.42, 0.62, 0.6 * worn.b + 0.4 * wide.g);
            vec3 planted = mix(vec3(0.27, 0.21, 0.15), mix(vec3(0.07, 0.1, 0.035), vec3(0.15, 0.18, 0.07), fine.b), green);
            planted *= 0.7 + 0.5 * fine.r * smoothstep(60.0, 8.0, far) + 0.2 * worn.g;
            vec3 beside = mix(stone, median ? planted : paving, smoothstep(0.24 - blurAcross, 0.24 + blurAcross, past));
            // The kerb throws a thin line of shade onto the road
            diffuseColor.rgb *= 1.0 - 0.45 * stripe(past + 0.05, 0.05, blurAcross);
            diffuseColor.rgb = mix(diffuseColor.rgb, beside, kerb);
            float ends = smoothstep(-0.4, 0.6, toMouth);
            float width = median ? middle + 0.2 : ${FOOTPATH_M.toFixed(1)};
            sheet = median ? 1.0 : 1.0 - smoothstep(width, width + 0.35, past + 0.4 * (worn.b - 0.5));
            sheet *= mix(1.0, ends, kerb);
          } else {
            sheet = smoothstep(-${(SHOULDER_M * 0.8).toFixed(2)}, 0.35, fromEdge + 0.9 * (worn.b - 0.5));
          }
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.89, 0.93), snowShare * (1.0 - 0.75 * smoothstep(0.0, 0.8, fromEdge)) );
          // Further away the photo itself is sharp enough
          diffuseColor.a = sheet * mix(0.97, 0.3, smoothstep(70.0, 420.0, far));`,
        )
        .replace(
          '#include <opaque_fragment>',
          `outgoingLight = diffuseColor.rgb * photoTone * mix(photoShade, 1.0, getShadowMask());
          if (lampGlow > 0.0 && city) {
            // Pools of light under the street lamps
            float run = mod(along, ${LAMP_SPACING_M.toFixed(1)}) - ${(LAMP_SPACING_M / 2).toFixed(1)};
            float side = halfWidth - 1.4;
            float reach = across - side;
            if (!oneWay && halfWidth > 5.0) reach = abs(across) - side;
            float pool = exp(-(run * run / 60.0 + reach * reach / 34.0));
            outgoingLight += diffuseColor.rgb * vec3(1.0, 0.8, 0.55) * pool * lampGlow;
          }
          #include <opaque_fragment>`,
        )}`
  }
  material.customProgramCacheKey = () => 'city-road'
  return { material, uniforms }
}

function createLampGeometry() {
  const pole = new THREE.CylinderGeometry(0.055, 0.1, 8.4, 6, 1, true)
    .rotateX(Math.PI / 2)
    .translate(0, 0, 4.2)
  const arm = new THREE.CylinderGeometry(0.035, 0.05, 2, 5, 1, true)
    .rotateZ(Math.PI / 2 + 0.12)
    .rotateX(Math.PI / 2)
    .translate(1, 0, 8.45)
  const head = new THREE.BoxGeometry(0.75, 0.26, 0.09).translate(2.15, 0, 8.56)
  return { pole, arm, head }
}

export type CityRoadSurface = {
  group: THREE.Group
  update: (frame: {
    frameOrigin: MercatorCoordinate
    frameMetres: number
    lighting: RideLightingMode
    snowy: boolean
  }) => void
  dispose: () => void
}

/** Draws the streets of a road network, one mesh per tile, with their street lights. */
export function createCityRoadSurface(params: {
  network: RoadNetwork
  tracker: ThreeResourceTracker
  light: GroundLight
  noise: THREE.Texture
  prepareMaterial?: (material: THREE.Material) => void
}): CityRoadSurface {
  const { network, tracker, light, noise, prepareMaterial } = params
  const { trackGeo, trackMat } = tracker
  const group = new THREE.Group()
  const surface = createRoadMaterial(noise, light)
  trackMat(surface.material)

  const steel = trackMat(new THREE.MeshLambertMaterial({ color: 0x8b9094 }))
  const lens = trackMat(
    new THREE.MeshLambertMaterial({ color: 0xd9dcdc, emissive: 0xffd9a0, emissiveIntensity: 0 }),
  )
  prepareMaterial?.(steel)
  prepareMaterial?.(lens)
  const lamp = createLampGeometry()
  const lampParts = [
    [trackGeo(lamp.pole), steel],
    [trackGeo(lamp.arm), steel],
    [trackGeo(lamp.head), lens],
  ] as const

  type Drawn = {
    origin: CityPoint
    group: THREE.Group
    /** Tiles that may hold an opposite carriageway but were not loaded yet. */
    unknown: ReadonlySet<string>
    dispose: () => void
  }
  const drawn = new Map<string, Drawn>()
  let version = -1
  let lastLighting: RideLightingMode | undefined

  const draw = (roads: readonly CityRoad[]): Drawn => {
    const first = roads.find((road) => !road.apart) ?? roads[0]
    const origin = { x: first?.xs[0] ?? 0, y: first?.ys[0] ?? 0 }
    const tileGroup = new THREE.Group()
    const strip: RoadStrip = { position: [], lane: [], ends: [], look: [], index: [] }
    const lamps: THREE.Matrix4[] = []
    const unknown = new Set<string>()
    // The biggest roads last, so that they run through the junctions
    for (const road of [...roads].sort((a, b) => b.kind - a.kind)) {
      if (road.apart) continue
      addRoadStrip(strip, road, origin, (at, heading) => {
        const facing = facingCarriageway(network.match, road, at, heading)
        if (facing) {
          const gap = facing.away - (road.width + facing.road.width) / 2
          return gap < MAX_MEDIAN_M ? Math.max(0.3, gap) : 0
        }
        if (road.oneWay && road.kind < FIRST_PLAIN_KIND) {
          const beside = tileKeyAt({ x: at.x + heading.dy * 12, y: at.y - heading.dx * 12 })
          if (!network.tiles.has(beside)) unknown.add(beside)
        }
        return 0
      })
      if (road.kind >= FIRST_PLAIN_KIND) continue
      const from = junctionClearance(road, true) + 2
      const to = road.length - junctionClearance(road, false) - 2
      const both = !road.oneWay && road.width > 10
      for (let at = LAMP_SPACING_M / 2; at < road.length; at += LAMP_SPACING_M) {
        if (at < from || at > to) continue
        let i = 0
        while (road.along[i + 1]! < at) i++
        const span = road.along[i + 1]! - road.along[i]!
        const t = (at - road.along[i]!) / span
        const ux = (road.xs[i + 1]! - road.xs[i]!) / span
        const uy = (road.ys[i + 1]! - road.ys[i]!) / span
        const x = road.xs[i]! + ux * span * t - origin.x
        const y = road.ys[i]! + uy * span * t - origin.y
        const beside = road.width / 2 + 0.55
        for (const side of both ? [1, -1] : [1]) {
          // The arm points from the kerb over the road
          lamps.push(
            new THREE.Matrix4()
              .makeRotationZ(Math.atan2(-ux * side, uy * side))
              .setPosition(x - uy * beside * side, y + ux * beside * side, 0),
          )
        }
      }
    }
    const owned: { dispose: () => void }[] = []
    if (strip.index.length > 0) {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(strip.position, 3))
      geometry.setAttribute('lane', new THREE.Float32BufferAttribute(strip.lane, 4))
      geometry.setAttribute('ends', new THREE.Float32BufferAttribute(strip.ends, 4))
      geometry.setAttribute('look', new THREE.Float32BufferAttribute(strip.look, 4))
      geometry.setIndex(strip.index)
      geometry.computeBoundingSphere()
      const mesh = new THREE.Mesh(geometry, surface.material)
      mesh.receiveShadow = true
      mesh.renderOrder = -20
      mesh.position.z = 0.02
      tileGroup.add(mesh)
      owned.push(geometry)
    }
    if (lamps.length > 0) {
      for (const [geometry, material] of lampParts) {
        const mesh = new THREE.InstancedMesh(geometry, material, lamps.length)
        lamps.forEach((place, i) => mesh.setMatrixAt(i, place))
        mesh.computeBoundingSphere()
        mesh.name = 'street-lamp'
        tileGroup.add(mesh)
        owned.push(mesh)
      }
    }
    group.add(tileGroup)
    return {
      origin,
      group: tileGroup,
      unknown,
      dispose() {
        tileGroup.removeFromParent()
        for (const item of owned) item.dispose()
      },
    }
  }

  return {
    group,
    update({ frameOrigin, frameMetres, lighting, snowy }) {
      if (lighting !== lastLighting) {
        lastLighting = lighting
        const night = { day: 0, sunset: 0.35, night: 1 }[lighting]
        surface.uniforms.lampGlow.value = night * 2.4
        lens.emissiveIntensity = night * 3.2
        steel.color.setHex(lighting === 'night' ? 0x4a5058 : 0x8b9094)
        lens.color.setHex(RIDE_SKIES[lighting].photo)
      }
      surface.uniforms.snowShare.value = snowy ? 0.8 : 0
      if (version !== network.version()) {
        let settled = true
        for (const [key, tile] of drawn) {
          if (network.tiles.has(key)) continue
          tile.dispose()
          drawn.delete(key)
        }
        for (const [key, roads] of network.tiles) {
          const known = drawn.get(key)
          if (known && ![...known.unknown].some((other) => network.tiles.has(other))) continue
          // One tile per frame keeps the ride smooth
          if (!settled) continue
          settled = false
          known?.dispose()
          drawn.set(key, draw(roads))
        }
        if (settled) version = network.version()
      }
      const scale = CITY_ANCHOR.metres / frameMetres
      const x = (CITY_ANCHOR.x - frameOrigin.x) / frameMetres
      const y = (frameOrigin.y - CITY_ANCHOR.y) / frameMetres
      for (const tile of drawn.values()) {
        const { position } = tile.group
        position.set(x + tile.origin.x * scale, y + tile.origin.y * scale, 0)
        tile.group.scale.setScalar(scale)
        for (const child of tile.group.children) {
          if (child.name !== 'street-lamp') continue
          const { center, radius } = (child as THREE.InstancedMesh).boundingSphere!
          child.visible =
            Math.hypot(position.x + center.x, position.y + center.y) - radius < POLES_WITHIN_M
        }
      }
    },
    dispose() {
      for (const tile of drawn.values()) tile.dispose()
      drawn.clear()
      group.clear()
    },
  }
}
