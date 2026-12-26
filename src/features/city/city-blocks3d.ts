import * as THREE from 'three'
import { MercatorCoordinate } from 'maplibre-gl'
import type { SightlineClip, ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import { RIDE_SKIES, type GroundLight } from './city-atmosphere3d.ts'
import {
  CITY_TILE_UNITS,
  CITY_TILE_ZOOM,
  type CityTile,
  type CityTileSource,
} from './city-tiles.ts'
import {
  createLeafTexture,
  createTreeGeometry,
  TREE_MODEL_HEIGHT,
  TREE_MODEL_RADIUS,
} from './city-trees.ts'

/** Each tile is drawn as four blocks, about 300 m wide, so that culling and textures stay local. */
const BLOCK_ZOOM = CITY_TILE_ZOOM + 1
const BLOCK_UNITS = CITY_TILE_UNITS / 2
const BLOCKS_PER_WORLD = 2 ** BLOCK_ZOOM
const PARAPET_METERS = 0.9
const DEPTH_PASS = 'city-depth'
/** Blocks stay loaded this far beyond the visible city, in case the vehicle turns back. */
const EVICT_MARGIN_M = 420
/** Beyond this, a block's smallest trees are left out. */
const THIN_TREES_M = 300
/** How far the ride travels before nearby trees are given their level of detail again. */
const TREE_STEP_M = 10
const FLOOR_METERS = 3.2

/** Wall styles: which facade modules (see scripts/build_facade_atlas.py) a building may use. */
const STYLES = [
  { name: 'house', upper: [1, 2, 0, 4, 1, 5, 3, 6], ground: [12, 1, 2, 0, 1, 12, 0, 2] },
  { name: 'apartments', upper: [4, 1, 5, 1, 6, 4, 3, 1], ground: [12, 12, 12, 0, 12, 12, 1, 12] },
  { name: 'shops', upper: [1, 7, 1, 0, 6, 1, 7, 2], ground: [10, 11, 10, 11, 10, 11, 0, 10] },
  { name: 'ribbon', upper: [7, 7, 7, 7, 7, 7, 7, 7], ground: [9, 9, 12, 9, 9, 9, 12, 9] },
  { name: 'panels', upper: [8, 8, 8, 8, 8, 8, 8, 8], ground: [9, 9, 9, 12, 9, 9, 9, 9] },
  { name: 'glass', upper: [9, 9, 9, 9, 9, 9, 9, 9], ground: [9, 9, 9, 9, 9, 9, 9, 9] },
  {
    name: 'brick',
    upper: [13, 13, 13, 13, 13, 13, 13, 13],
    ground: [13, 12, 13, 13, 12, 13, 13, 13],
  },
  { name: 'plain', upper: [0, 0, 0, 0, 0, 0, 0, 0], ground: [0, 0, 0, 0, 0, 0, 0, 0] },
  {
    name: 'shed',
    upper: [14, 14, 14, 14, 14, 14, 14, 14],
    ground: [14, 14, 14, 10, 14, 14, 14, 14],
  },
  { name: 'civic', upper: [15, 1, 15, 15, 1, 15, 15, 1], ground: [15, 15, 1, 15, 15, 15, 1, 15] },
] as const
type StyleName = (typeof STYLES)[number]['name']
const STYLE_INDEX = Object.fromEntries(STYLES.map((s, i) => [s.name, i])) as Record<
  StyleName,
  number
>

/** Painted plaster seen across the city: mostly off-whites and creams, with a few stronger colours. */
const PAINTS = [
  0xe9e4d8, 0xe4dccb, 0xdedad1, 0xf0ece2, 0xd9cdb6, 0xe6d3ab, 0xd8c7a0, 0xe3c4a4, 0xd2a98a,
  0xc9d2c4, 0xb9c9cd, 0xd7d9d8, 0xc4c1ba, 0xb5afa5, 0xcf9d86, 0xdcc9c0,
]

function seeded(seed: number): number {
  const s = Math.sin(seed * 12.9898) * 43758.5453
  return s - Math.floor(s)
}

/** Walls are representative: the style follows a building's mapped use, footprint and height. */
export function pickWallStyle(
  kind: number,
  areaM2: number,
  heightM: number,
  seed: number,
): StyleName {
  if (kind === 3) return heightM < 14 ? 'shed' : 'panels'
  if (kind === 4) return seed < 0.55 ? 'civic' : 'house'
  if (kind === 2 || heightM > 45 || (areaM2 > 900 && heightM > 16)) {
    if (kind === 1) return 'apartments'
    if (heightM < 11 && areaM2 < 700) return 'shops'
    return seed < 0.4 ? 'ribbon' : seed < 0.72 ? 'panels' : 'glass'
  }
  if (areaM2 > 1500 && heightM < 9) return 'shed'
  if (heightM > 12.5 || areaM2 > 420) return seed < 0.2 ? 'shops' : 'apartments'
  return seed < 0.2 ? 'shops' : seed < 0.27 ? 'brick' : 'house'
}

export type CityBlockGeometry = {
  walls: THREE.BufferGeometry | null
  roofs: THREE.BufferGeometry | null
  /** x, y, height, seed for each tree. */
  trees: Float32Array
}

/** Builds quarter `quarter` (0 NW, 1 NE, 2 SW, 3 SE) of a tile around that quarter's NW corner. */
export function buildCityBlock(
  tile: CityTile,
  quarter: number,
  metersPerUnit: number,
): CityBlockGeometry {
  const originX = (quarter & 1) * BLOCK_UNITS
  const originY = (quarter >> 1) * BLOCK_UNITS
  const inBlock = (x: number, y: number) =>
    x >= CITY_TILE_UNITS / 2 === Boolean(quarter & 1) &&
    y >= CITY_TILE_UNITS / 2 === Boolean(quarter >> 1)

  const wallPos: number[] = []
  const wallNormal: number[] = []
  const wallRooms: number[] = []
  const wallFacade: number[] = []
  const wallIndex: number[] = []
  const roofPos: number[] = []
  const roofTint: number[] = []
  const roofIndex: number[] = []
  const paint = new THREE.Color()

  let first = 0
  for (let b = 0; b < tile.vertexCounts.length; b++) {
    const count = tile.vertexCounts[b]!
    const start = first
    first += count
    let cx = 0
    let cy = 0
    for (let i = 0; i < count; i++) {
      cx += tile.vertices[(start + i) * 2]!
      cy += tile.vertices[(start + i) * 2 + 1]!
    }
    if (!inBlock(cx / count, cy / count)) continue

    // Rings are counter-clockwise seen from above, once y points north
    const ring: THREE.Vector2[] = []
    for (let i = 0; i < count; i++) {
      ring.push(
        new THREE.Vector2(
          (tile.vertices[(start + i) * 2]! - originX) * metersPerUnit,
          (originY - tile.vertices[(start + i) * 2 + 1]!) * metersPerUnit,
        ),
      )
    }
    const area = Math.abs(THREE.ShapeUtils.area(ring))
    const height = tile.heights[b]! / 2
    const seed = 0.001 + 0.998 * seeded(cx * 0.37 + cy * 0.73 + count)
    const style = pickWallStyle(tile.kinds[b]!, area, height, seeded(seed * 91.7))
    const floors = Math.max(1, Math.round(height / FLOOR_METERS))
    const top = height + (style === 'shed' ? 0 : PARAPET_METERS)
    paint.setHex(PAINTS[Math.floor(seeded(seed * 57.3) * PAINTS.length)]!, THREE.SRGBColorSpace)
    const { r, g, b: blue } = paint
    // Roof heights differ by centimetres so touching buildings never flicker
    const roofZ = height + seed * 0.12

    const roofBase = roofPos.length / 3
    for (const p of ring) {
      roofPos.push(p.x, p.y, roofZ)
      roofTint.push(seed)
    }
    for (const [i0, i1, i2] of THREE.ShapeUtils.triangulateShape(ring, [])) {
      roofIndex.push(roofBase + i0!, roofBase + i1!, roofBase + i2!)
    }

    for (let i = 0; i < count; i++) {
      const p = ring[i]!
      const q = ring[(i + 1) % count]!
      const length = p.distanceTo(q)
      if (length < 0.05) continue
      if (top > roofZ) {
        // The inside of the parapet, seen across the roof
        const r0 = roofPos.length / 3
        roofPos.push(q.x, q.y, roofZ, p.x, p.y, roofZ, p.x, p.y, top, q.x, q.y, top)
        roofTint.push(-1, -1, -1, -1)
        roofIndex.push(r0, r0 + 1, r0 + 2, r0, r0 + 2, r0 + 3)
      }
      const nx = (q.y - p.y) / length
      const ny = (p.x - q.x) / length
      const plain = length < 1.9
      const bays = plain ? length / 3.2 : Math.max(1, Math.round(length / 3.2))
      const styleIndex =
        STYLE_INDEX[plain && style !== 'glass' && style !== 'shed' ? 'plain' : style]
      const v = wallPos.length / 3
      wallPos.push(p.x, p.y, 0, q.x, q.y, 0, q.x, q.y, top, p.x, p.y, top)
      const topRow = (floors * top) / height
      const shift = i * 16
      // z carries the floor count and, after the point, the building's seed
      const z = floors + seed
      wallRooms.push(shift, 0, z, shift + bays, 0, z, shift + bays, topRow, z, shift, topRow, z)
      for (let k = 0; k < 4; k++) {
        wallNormal.push(nx * 127, ny * 127, 0)
        wallFacade.push(r * 255, g * 255, blue * 255, styleIndex)
      }
      wallIndex.push(v, v + 1, v + 2, v, v + 2, v + 3)
    }
  }

  const trees: number[] = []
  for (let t = 0; t < tile.treeHeights.length; t++) {
    const x = tile.trees[t * 2]!
    const y = tile.trees[t * 2 + 1]!
    if (!inBlock(x, y)) continue
    trees.push(
      (x - originX) * metersPerUnit,
      (originY - y) * metersPerUnit,
      tile.treeHeights[t]! / 5,
      seeded(x * 0.61 + y * 0.17),
    )
  }

  let walls: THREE.BufferGeometry | null = null
  let roofs: THREE.BufferGeometry | null = null
  if (wallIndex.length > 0) {
    walls = new THREE.BufferGeometry()
    walls.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3))
    walls.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(wallNormal), 3, true))
    walls.setAttribute('rooms', new THREE.Float32BufferAttribute(wallRooms, 3))
    walls.setAttribute('facade', new THREE.BufferAttribute(new Uint8Array(wallFacade), 4))
    walls.setIndex(wallIndex)
    walls.computeBoundingSphere()
    roofs = new THREE.BufferGeometry()
    roofs.setAttribute('position', new THREE.Float32BufferAttribute(roofPos, 3))
    roofs.setAttribute('tint', new THREE.Float32BufferAttribute(roofTint, 1))
    roofs.setIndex(roofIndex)
    roofs.computeBoundingSphere()
  }
  return { walls, roofs, trees: new Float32Array(trees) }
}

/** Painted plaster, brick, glazing and shopfronts with relief, reflections and lit windows. */
function createWallMaterial(facades: THREE.DataArrayTexture, relief: THREE.DataArrayTexture) {
  // A texture, because Direct3D rebuilds a constant array of this size for every single pixel
  const modules = new THREE.DataTexture(
    new Uint8Array(STYLES.flatMap((s) => [...s.upper, ...s.ground])),
    16,
    STYLES.length,
    THREE.RedFormat,
  )
  modules.unpackAlignment = 1
  modules.needsUpdate = true
  const uniforms = {
    facadeModules: { value: modules },
    facadeColor: { value: facades },
    facadeRelief: { value: relief },
    nightWindows: { value: 0 },
    skyZenith: { value: new THREE.Color() },
    skyHorizon: { value: new THREE.Color() },
    skyGround: { value: new THREE.Color() },
  }
  const material = new THREE.MeshLambertMaterial({ shadowSide: THREE.DoubleSide })
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = `
      attribute vec3 rooms;
      attribute vec4 facade;
      varying vec3 vRooms;
      varying vec3 vPaint;
      varying vec3 vAlong;
      varying vec3 vUp;
      varying float vStyle;
      varying float vHeight;
      ${shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vRooms = rooms;
        vPaint = facade.rgb / 255.0;
        vStyle = facade.w;
        vHeight = position.z;
        vAlong = normalMatrix * vec3(-normal.y, normal.x, 0.0);
        vUp = normalMatrix * vec3(0.0, 0.0, 1.0);`,
      )}`
    shader.fragmentShader = `
      precision highp sampler2DArray;
      uniform sampler2DArray facadeColor;
      uniform sampler2DArray facadeRelief;
      uniform sampler2D facadeModules;
      uniform float nightWindows;
      uniform vec3 skyZenith;
      uniform vec3 skyHorizon;
      uniform vec3 skyGround;
      varying vec3 vRooms;
      varying vec3 vPaint;
      varying vec3 vAlong;
      varying vec3 vUp;
      varying float vStyle;
      varying float vHeight;
      float cityHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      ${shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
          float floors = floor(vRooms.z);
          float seed = fract(vRooms.z);
          vec2 dx = dFdx(vRooms.xy) * vec2(1.0, -1.0);
          vec2 dy = dFdy(vRooms.xy) * vec2(1.0, -1.0);
          vec2 cell = floor(vRooms.xy);
          // Windows line up from floor to floor, with the odd exception
          float pick = cityHash(vec2(cell.x + 3.0, seed * 91.0));
          if (cityHash(cell + seed * 37.0) > 0.86) pick = fract(pick + 0.37);
          int style = int(vStyle + 0.5);
          ivec2 choice = ivec2((cell.y < 0.5 ? 8 : 0) + int(pick * 7.999), style);
          int layer = int(texelFetch(facadeModules, choice, 0).r * 255.0 + 0.5);
          if (cell.y >= floors) layer = style == ${STYLE_INDEX.glass} ? 9 : 0;
          vec3 at = vec3(fract(vRooms.x), 1.0 - fract(vRooms.y), float(layer));
          vec4 baked = textureGrad(facadeColor, at, dx, dy);
          float painted = 1.0 - smoothstep(0.12, 0.38, baked.a);
          float glass = smoothstep(0.68, 0.92, baked.a);
          bool office = layer == 8 || layer == 9;
          // Office glazing comes in blue, green, grey and bronze
          float coat = fract(seed * 17.0);
          if (office) baked.rgb *= mix(vec3(1.0), coat < 0.4 ? vec3(0.75, 1.05, 1.3) : coat < 0.65 ? vec3(0.75, 1.15, 1.05) : coat < 0.88 ? vec3(1.0) : vec3(1.3, 1.0, 0.7), glass);
          // Blinds and lights differ from floor to floor
          if (office) baked.rgb *= 0.8 + 0.55 * cityHash(vec2(cell.y, seed * 29.0));
          diffuseColor.rgb = baked.rgb * mix(vec3(1.0), vPaint * (0.92 + 0.12 * cityHash(vec2(seed * 13.0, 4.0))), painted);
          // Splashed mud and grime near the street
          diffuseColor.rgb *= mix(0.78, 1.0, smoothstep(0.0, 1.6, vHeight));
          `,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
          // Every pane hangs a little differently, which breaks up mirror-flat towers
          vec2 relief = glass * (vec2(cityHash(cell + 7.0), cityHash(cell + 19.0)) - 0.5) * 0.02;
          if (vViewPosition.z < 170.0) relief += textureGrad(facadeRelief, at, dx, dy).xy * 2.0 - 1.0;
          normal = normalize(normal + vAlong * relief.x + vUp * relief.y);
          `,
        )
        .replace(
          '#include <aomap_fragment>',
          `
          // Less sky reaches the foot of a wall in a dense street
          reflectedLight.indirectDiffuse *= mix(0.75, 1.25, smoothstep(0.0, 9.0, vHeight));
          `,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `
          float home = cityHash(cell + seed * 53.0);
          vec3 lamp = mix(vec3(1.0, 0.62, 0.28), vec3(0.86, 0.93, 1.0), step(0.62, fract(home * 7.0)));
          totalEmissiveRadiance += lamp * glass * step(office ? 0.76 : 0.6, home) * (0.35 + 0.65 * fract(home * 13.0)) * nightWindows;
          `,
        )
        .replace(
          '#include <opaque_fragment>',
          `
          if (glass > 0.01) {
            vec3 toEye = normalize(vViewPosition);
            vec3 bounce = reflect(-toEye, normal);
            float rise = dot(bounce, vUp);
            vec3 sky = mix(skyHorizon, skyZenith, sqrt(max(rise, 0.0)));
            // Seen from above, glass mirrors the sunlit street and the houses opposite
            sky = mix(sky, mix(skyGround, skyHorizon, 0.35), smoothstep(0.03, -0.15, rise));
            #if NUM_DIR_LIGHTS > 0
              sky += directionalLights[0].color * pow(max(dot(bounce, directionalLights[0].direction), 0.0), 220.0);
            #endif
            // Coated office glazing mirrors far more than a window does
            float mirror = office ? 0.5 : 0.1;
            mirror += 0.6 * pow(1.0 - max(dot(normal, toEye), 0.0), 5.0);
            outgoingLight = mix(outgoingLight, sky, mirror * glass);
          }
          #include <opaque_fragment>
          `,
        )}`
  }
  material.customProgramCacheKey = () => 'city-wall'
  return {
    material,
    modules,
    setLighting(mode: RideLightingMode) {
      const { zenith, horizon, ground } = RIDE_SKIES[mode]
      uniforms.skyZenith.value.setHex(zenith)
      uniforms.skyHorizon.value.setHex(horizon)
      uniforms.skyGround.value.setHex(ground)
      uniforms.nightWindows.value = mode === 'night' ? 1.25 : mode === 'sunset' ? 0.5 : 0
    },
  }
}

/** Share of a block's width that its roof photo adds on each side, for roofs crossing the edge. */
const PHOTO_MARGIN = 1 / 8

const PHOTO_UV = (spot: string) => `(${spot} + ${PHOTO_MARGIN}) / ${1 + 2 * PHOTO_MARGIN}`

/** The satellite photo of one block, shared by its roofs and trees. */
type BlockPhoto = { texture: { value: THREE.Texture | null }; loaded: { value: number } }

/** Zoom levels of a roof photo above the block's own: 1.2 m, 0.6 m or 0.3 m to the pixel. */
type PhotoDetail = 0 | 1 | 2

/**
 * Roofs show the satellite photo of the same spot; until it arrives, a plain weathered concrete.
 * The photo already holds the sunlight, so it is only toned and shaded like the ground around it.
 */
function createRoofMaterial(photo: BlockPhoto, blockMeters: number, light: GroundLight) {
  const material = new THREE.MeshLambertMaterial({ shadowSide: THREE.DoubleSide })
  material.onBeforeCompile = (shader) => {
    shader.uniforms.blockPhoto = photo.texture
    shader.uniforms.hasPhoto = photo.loaded
    shader.uniforms.photoTone = light.tone
    shader.uniforms.photoShade = light.shade
    shader.uniforms.blockMeters = { value: blockMeters }
    shader.vertexShader = `attribute float tint; varying vec2 vSpot; varying float vTint;\n${shader.vertexShader
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 0.0, 1.0);')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvSpot = position.xy; vTint = tint;',
      )}`
    shader.fragmentShader = `uniform sampler2D blockPhoto; uniform float hasPhoto; uniform float blockMeters;
      uniform vec3 photoTone; uniform float photoShade;
      varying vec2 vSpot; varying float vTint;\n${shader.fragmentShader
        .replace(
          '#include <shadowmap_pars_fragment>',
          '#include <shadowmap_pars_fragment>\n#include <shadowmask_pars_fragment>',
        )
        .replace(
          '#include <map_fragment>',
          `vec3 bare = mix(vec3(0.33, 0.31, 0.28), vec3(0.52, 0.5, 0.46), abs(vTint));
          vec2 spot = vec2(vSpot.x, -vSpot.y) / blockMeters;
          // The photo shows the shaded street along a roof's edge, so parapets take little of it
          float share = vTint < 0.0 ? 0.35 : 1.0;
          diffuseColor.rgb = mix(bare, texture2D(blockPhoto, ${PHOTO_UV('spot')}).rgb, hasPhoto * share);`,
        )
        .replace(
          '#include <opaque_fragment>',
          `outgoingLight = diffuseColor.rgb * photoTone * mix(photoShade, 1.0, getShadowMask());
          // Parapets carry a negative tint and stand upright, so they catch less light
          if (vTint < 0.0) outgoingLight *= 0.72;
          #include <opaque_fragment>`,
        )}`
  }
  material.customProgramCacheKey = () => 'city-roof'
  return material
}

/** Crowns take the colour that the satellite photo shows at the same spot, where it is green. */
function createTreeMaterial(leaves: THREE.Texture, photo: BlockPhoto, blockMeters: number) {
  const material = new THREE.MeshLambertMaterial({
    map: leaves,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
  })
  material.onBeforeCompile = (shader) => {
    shader.uniforms.blockPhoto = photo.texture
    shader.uniforms.hasPhoto = photo.loaded
    shader.uniforms.blockMeters = { value: blockMeters }
    shader.vertexShader = `attribute float part; varying float vPart; varying float vRise; varying vec2 vLeafAt;
      uniform sampler2D blockPhoto; uniform float hasPhoto; uniform float blockMeters;
      ${shader.vertexShader
        .replace(
          '#include <color_vertex>',
          `#include <color_vertex>
          vec2 spot = vec2(instanceMatrix[3].x, -instanceMatrix[3].y) / blockMeters;
          vec3 seen = textureLod(blockPhoto, ${PHOTO_UV('spot')}, 3.0).rgb;
          float green = hasPhoto * smoothstep(0.02, 0.16, 1.0 - 0.95 * max(seen.r, seen.b) / max(seen.g, 0.01));
          vColor.rgb = mix(vColor.rgb, min(seen * 1.5, vec3(0.16)), 0.7 * green);`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vPart = part;
          vRise = position.z / ${TREE_MODEL_HEIGHT.toFixed(1)};
          // Trunk, core and leaves share no triangles, so each can read its own spot of the texture
          vec2 around = position.xy * 0.21 + position.z * 0.13;
          vLeafAt = part > 1.5 ? uv : part > 0.5 ? around : vec2(around.x * 3.1, vRise * 0.9);`,
        )}`
    shader.fragmentShader = `varying float vPart; varying float vRise; varying vec2 vLeafAt;
      ${shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `vec4 leaf = texture2D(map, vLeafAt);
          diffuseColor.a = vPart > 1.5 ? leaf.a : 1.0;`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          // Leaves let light through at the top; the inside of the crown stays dark
          float open = smoothstep(0.3, 0.98, vRise);
          diffuseColor.rgb *= (0.3 + 1.7 * leaf.r) * mix(0.42, 1.12, open) * (vPart > 1.5 ? 1.0 : 0.6);
          if (vPart < 0.5) diffuseColor.rgb = vec3(0.17, 0.14, 0.11) * (0.45 + 1.1 * leaf.r);`,
        )
        .replace(
          '#include <normal_fragment_begin>',
          // Cards are lit as part of the crown, whichever side of them is seen
          `#include <normal_fragment_begin>
          normal = normalize(vNormal);`,
        )
        .replace(
          '#include <aomap_fragment>',
          // Sky light comes from the environment map, which this material does not read
          'reflectedLight.indirectDiffuse *= 1.35;',
        )}`
  }
  material.customProgramCacheKey = () => 'city-tree'
  return material
}

/** Decoded satellite tiles, shared because the photos of neighbouring blocks overlap. */
function createPhotoTiles(imagery: string) {
  const tiles = new Map<string, Promise<ImageBitmap>>()
  return {
    get(z: number, x: number, y: number): Promise<ImageBitmap> {
      const key = `${z}/${x}/${y}`
      const known = tiles.get(key)
      // Move to the end, so that the first entry is always the least recently used
      if (known) tiles.delete(key)
      const tile =
        known ??
        fetch(imagery.replace('{z}', `${z}`).replace('{x}', `${x}`).replace('{y}', `${y}`)).then(
          async (response) => {
            if (!response.ok) throw new Error(`Imagery tile failed: ${response.status}`)
            return createImageBitmap(await response.blob())
          },
        )
      tiles.set(key, tile)
      if (!known) tile.catch(() => tiles.delete(key))
      // Not closed, since a photo may still be drawing it
      if (tiles.size > 140) tiles.delete(tiles.keys().next().value!)
      return tile
    },
    clear: () => tiles.clear(),
  }
}

/** Stitches the satellite tiles covering one block into a single texture. */
async function loadRoofPhoto(
  tiles: ReturnType<typeof createPhotoTiles>,
  blockX: number,
  blockY: number,
  detail: PhotoDetail,
): Promise<THREE.Texture> {
  const across = 2 ** detail
  const margin = across * 256 * PHOTO_MARGIN
  const wide = across + 2
  const bitmaps = await Promise.all(
    Array.from({ length: wide * wide }, (_, i) =>
      tiles.get(
        BLOCK_ZOOM + detail,
        blockX * across + (i % wide) - 1,
        blockY * across + Math.floor(i / wide) - 1,
      ),
    ),
  )
  const canvas = new OffscreenCanvas(across * 256 + 2 * margin, across * 256 + 2 * margin)
  // Drawn by the processor: the browser would keep every tile in graphics memory as well
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  bitmaps.forEach((bitmap, i) => {
    const column = (i % wide) - 1
    const row = Math.floor(i / wide) - 1
    context.drawImage(bitmap, margin + column * 256, margin + row * 256)
  })
  const texture = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.flipY = false
  texture.anisotropy = 4
  // Uploaded now, so the canvas would only hold a second copy in memory
  texture.onUpdate = () => {
    canvas.width = canvas.height = 0
  }
  return texture
}

async function loadFacades(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Facades failed: ${response.status}`)
  const bitmap = await createImageBitmap(await response.blob())
  const size = bitmap.height / 4
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  const [color, relief] = [0, size * 4].map((offset) => {
    const layers = new Uint8Array(size * size * 4 * 16)
    for (let m = 0; m < 16; m++) {
      const { data } = context.getImageData(
        offset + (m % 4) * size,
        Math.floor(m / 4) * size,
        size,
        size,
      )
      layers.set(data, m * size * size * 4)
    }
    return layers
  }) as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>]
  // The kind of surface travels with the colour, so that distant walls need a single lookup
  for (let i = 0; i < color.length; i += 4) color[i + 3] = relief[i + 2]!
  return [color, relief].map((layers, i) => {
    const texture = new THREE.DataArrayTexture(layers, size, size, 16)
    if (i === 0) texture.colorSpace = THREE.SRGBColorSpace
    texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping
    texture.generateMipmaps = true
    texture.anisotropy = 4
    texture.needsUpdate = true
    return texture
  }) as [THREE.DataArrayTexture, THREE.DataArrayTexture]
}

/** Every tree of a block; its crowns carry this as `userData.trees`, for decorations. */
export type BlockTrees = {
  count: number
  matrices: Float32Array
  colors: Float32Array
  /** Where the ride was when the trees were last shared out among the levels of detail. */
  sortedAt?: { x: number; y: number }
}

type Block = {
  x: number
  y: number
  group: THREE.Group
  anchor: MercatorCoordinate
  metres: number
  meters: number
  walls?: THREE.Mesh
  roofs?: THREE.Mesh
  trees?: BlockTrees
  /** The block's trees, one mesh per level of detail. */
  crowns: THREE.InstancedMesh[]
  /** Freed with the block. */
  owned: { dispose: () => void }[]
  photo: BlockPhoto
  /** -1 until the first photo is requested. */
  photoDetail: PhotoDetail | -1
  gone: boolean
}

export type CityBlocks = {
  /** One child per block, each holding its meshes. */
  group: THREE.Group
  update: (frameOrigin: MercatorCoordinate, frameMetres: number, lighting: RideLightingMode) => void
  /** Draws a smaller, simpler city from now on, for devices that cannot keep up. */
  reduce: () => void
  dispose: () => void
}

const TREE_GREENS = [0x4c5a34, 0x56633a, 0x435332, 0x5f6a40, 0x4a5b38, 0x687045]

/**
 * The real city around a bus or train: mapped footprints with satellite-measured heights, roofs textured
 * from the satellite photo, and trees where the canopy survey found them. Blocks stream in nearest
 * first and are dropped once the vehicle has left them behind.
 */
export function createCityBlocks(params: {
  tiles: CityTileSource
  tracker: ThreeResourceTracker
  compact: boolean
  /** XYZ template of the satellite imagery; without it roofs stay plain. */
  imagery?: string
  sightline: SightlineClip
  light: GroundLight
  onChange?: () => void
}): CityBlocks {
  const { tiles, tracker, compact, imagery, sightline, light, onChange } = params
  const group = new THREE.Group()
  let visibleMeters = compact ? 560 : 950
  const sharpPhotoMeters = compact ? 0 : 110
  const clearPhotoMeters = compact ? 200 : 420
  /** Distances at which trees drop to their second and third level of detail. */
  let treeDetailMeters = compact ? [0, 160] : [60, 190]
  const shadowMeters = 170

  const blocks = new Map<string, Block>()
  let wall: ReturnType<typeof createWallMaterial> | undefined
  let photosLoading = 0
  let disposed = false
  let lastLighting: RideLightingMode | undefined

  const leaves = tracker.trackTex(createLeafTexture())
  const crownGeometries = [
    createTreeGeometry(46, 1),
    createTreeGeometry(22, 1),
    createTreeGeometry(8, 0),
  ].map(tracker.trackGeo)
  const crownDepth = tracker.trackMat(
    new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }),
  )

  if (typeof window !== 'undefined') {
    loadFacades('/textures/facades.webp').then(
      (textures) => {
        textures.forEach(tracker.trackTex)
        if (disposed) return textures.forEach((t) => t.dispose())
        wall = createWallMaterial(...textures)
        tracker.trackMat(wall.material)
        tracker.trackTex(wall.modules)
        sightline.apply(wall.material)
        lastLighting = undefined
        onChange?.()
      },
      (error: unknown) => console.warn('The 3D buildings could not be loaded:', error),
    )
  }

  /** Fills in depth before the city is shaded, so that hidden walls cost nothing. */
  const depthOnly = tracker.trackMat(new THREE.MeshBasicMaterial({ colorWrite: false }))
  sightline.apply(depthOnly)

  const matrix = new THREE.Matrix4()
  const turn = new THREE.Quaternion()
  const up = new THREE.Vector3(0, 0, 1)
  const place = new THREE.Vector3()
  const size = new THREE.Vector3()
  const green = new THREE.Color()

  const buildBlock = (x: number, y: number, tile: CityTile): Block => {
    const anchor = new MercatorCoordinate(x / BLOCKS_PER_WORLD, y / BLOCKS_PER_WORLD, 0)
    const metres = anchor.meterInMercatorCoordinateUnits()
    const meters = 1 / BLOCKS_PER_WORLD / metres
    const built = buildCityBlock(tile, (x & 1) + 2 * (y & 1), meters / BLOCK_UNITS)
    const block: Block = {
      x,
      y,
      group: new THREE.Group(),
      anchor,
      metres,
      meters,
      crowns: [],
      owned: [],
      photo: { texture: { value: null }, loaded: { value: 0 } },
      photoDetail: -1,
      gone: false,
    }
    if (built.walls && built.roofs && wall) {
      block.walls = new THREE.Mesh(built.walls, wall.material)
      const roof = createRoofMaterial(block.photo, meters, light)
      sightline.apply(roof)
      block.roofs = new THREE.Mesh(built.roofs, roof)
      block.owned.push(built.walls, built.roofs, roof)
      block.group.add(block.walls, block.roofs)
      for (const geometry of [built.walls, built.roofs]) {
        const depth = new THREE.Mesh(geometry, depthOnly)
        depth.name = DEPTH_PASS
        depth.renderOrder = -10
        block.group.add(depth)
      }
    }
    const count = built.trees.length / 4
    if (count > 0) {
      const foliage = createTreeMaterial(leaves, block.photo, meters)
      sightline.apply(foliage)
      const matrices = new Float32Array(count * 16)
      const colors = new Float32Array(count * 3)
      block.trees = { count, matrices, colors }
      block.crowns = crownGeometries.map((geometry) => {
        const crown = new THREE.InstancedMesh(geometry, foliage, 0)
        crown.visible = false
        crown.userData.trees = block.trees
        crown.customDepthMaterial = crownDepth
        // The trunk and core cast the shadow, without the cost of cut-out leaves
        crown.onBeforeShadow = () => geometry.setDrawRange(0, geometry.userData.solidIndices)
        crown.onAfterShadow = () => geometry.setDrawRange(0, Infinity)
        return crown
      })
      block.owned.push(foliage, ...block.crowns)
      for (let i = 0; i < count; i++) {
        const [tx, ty, height, seed] = built.trees.subarray(i * 4, i * 4 + 4) as unknown as number[]
        const spread = 1.5 + height! * (0.3 + seed! * 0.1)
        matrix.compose(
          place.set(tx!, ty!, 0),
          turn.setFromAxisAngle(up, seed! * 40),
          size.set(
            spread / TREE_MODEL_RADIUS,
            spread / TREE_MODEL_RADIUS,
            height! / TREE_MODEL_HEIGHT,
          ),
        )
        green.setHex(TREE_GREENS[Math.floor(seed! * TREE_GREENS.length)]!)
        green.multiplyScalar(0.75 + 0.5 * seeded(seed! * 17))
        matrix.toArray(matrices, i * 16)
        green.toArray(colors, i * 3)
      }
      const whole = new THREE.InstancedMesh(crownGeometries[0]!, foliage, 0)
      whole.instanceMatrix = new THREE.InstancedBufferAttribute(matrices, 16)
      whole.count = count
      whole.computeBoundingSphere()
      for (const crown of block.crowns) crown.boundingSphere = whole.boundingSphere
      block.group.add(...block.crowns)
    }
    for (const object of block.group.children) object.receiveShadow = object.name !== DEPTH_PASS
    return block
  }

  /** Gives each tree the detail that its own distance from the ride calls for. */
  const sortTrees = (block: Block, x: number, y: number) => {
    const { trees, crowns } = block
    if (!trees) return
    const { count, matrices, colors } = trees
    const filled = [0, 0, 0]
    // Trees come tallest first; from afar the small ones are hidden between them anyway
    const tall = count * 0.7
    for (let i = 0; i < count; i++) {
      const distance = Math.hypot(matrices[i * 16 + 12]! - x, matrices[i * 16 + 13]! - y)
      if (i > tall && distance > THIN_TREES_M) continue
      const level = distance < treeDetailMeters[0]! ? 0 : distance < treeDetailMeters[1]! ? 1 : 2
      const crown = crowns[level]!
      if (!crown.instanceColor) {
        crown.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(count * 16), 16)
        crown.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3)
      }
      const at = filled[level]!++
      const toMatrix = crown.instanceMatrix.array
      const toColor = crown.instanceColor.array
      for (let k = 0; k < 16; k++) toMatrix[at * 16 + k] = matrices[i * 16 + k]!
      for (let k = 0; k < 3; k++) toColor[at * 3 + k] = colors[i * 3 + k]!
    }
    crowns.forEach((crown, level) => {
      crown.count = filled[level]!
      crown.visible = crown.count > 0
      if (!crown.visible) return
      for (const attribute of [crown.instanceMatrix, crown.instanceColor!]) {
        attribute.clearUpdateRanges()
        attribute.addUpdateRange(0, crown.count * attribute.itemSize)
        attribute.needsUpdate = true
      }
    })
    trees.sortedAt = { x, y }
  }

  const photoDetailAt = (distance: number): PhotoDetail =>
    distance < sharpPhotoMeters ? 2 : distance < clearPhotoMeters ? 1 : 0
  const photoTiles = imagery ? createPhotoTiles(imagery) : undefined
  const requestPhoto = (block: Block, detail: PhotoDetail) => {
    if (!photoTiles || photosLoading >= 2) return
    block.photoDetail = detail
    photosLoading++
    loadRoofPhoto(photoTiles, block.x, block.y, detail)
      .then(
        (texture) => {
          // A sharper or smaller photo may have been asked for since
          if (block.gone || block.photoDetail !== detail) return texture.dispose()
          block.photo.texture.value?.dispose()
          block.photo.texture.value = texture
          block.photo.loaded.value = 1
        },
        (error: unknown) => {
          // A failed photo is not retried: the roof keeps what it already shows
          console.warn('Roof imagery unavailable:', error)
        },
      )
      .finally(() => {
        photosLoading--
        onChange?.()
      })
  }

  const removeBlock = (key: string, block: Block) => {
    block.gone = true
    group.remove(block.group)
    for (const item of block.owned) item.dispose()
    block.photo.texture.value?.dispose()
    blocks.delete(key)
  }

  return {
    group,
    update(frameOrigin, frameMetres, lighting) {
      if (!wall) return
      if (lighting !== lastLighting) {
        lastLighting = lighting
        wall.setLighting(lighting)
      }

      const blockMeters = 1 / BLOCKS_PER_WORLD / frameMetres
      const centerX = frameOrigin.x * BLOCKS_PER_WORLD
      const centerY = frameOrigin.y * BLOCKS_PER_WORLD
      /** Metres from the vehicle to the nearest edge of a block. */
      const distanceTo = (x: number, y: number) =>
        Math.hypot(
          Math.max(x - centerX, 0, centerX - x - 1),
          Math.max(y - centerY, 0, centerY - y - 1),
        ) * blockMeters

      const reach = Math.ceil(visibleMeters / blockMeters)
      const wanted: { x: number; y: number; distance: number }[] = []
      for (let x = Math.floor(centerX) - reach; x <= centerX + reach; x++) {
        for (let y = Math.floor(centerY) - reach; y <= centerY + reach; y++) {
          const distance = distanceTo(x, y)
          if (distance > visibleMeters || blocks.has(`${x}-${y}`)) continue
          wanted.push({ x, y, distance })
        }
      }
      wanted.sort((a, b) => a.distance - b.distance)
      for (const { x, y } of wanted) {
        const tile = tiles.get(x >> 1, y >> 1)
        if (!tile) continue
        // One block per frame keeps the ride smooth while the city fills in
        const block = buildBlock(x, y, tile)
        blocks.set(`${x}-${y}`, block)
        group.add(block.group)
        break
      }

      let sorts = 2
      for (const [key, block] of blocks) {
        const distance = distanceTo(block.x, block.y)
        if (distance > visibleMeters + EVICT_MARGIN_M) {
          removeBlock(key, block)
          continue
        }
        block.group.visible = distance <= visibleMeters
        if (!block.group.visible) continue
        block.group.position.set(
          (block.anchor.x - frameOrigin.x) / frameMetres,
          (frameOrigin.y - block.anchor.y) / frameMetres,
          0,
        )
        block.group.scale.setScalar(block.metres / frameMetres)
        const castShadow = distance < shadowMeters
        if (block.walls) block.walls.castShadow = castShadow
        const { position, scale } = block.group
        const x = -position.x / scale.x
        const y = -position.y / scale.y
        const sortedAt = block.trees?.sortedAt
        const moved = sortedAt ? Math.hypot(sortedAt.x - x, sortedAt.y - y) : Infinity
        // Beyond the thinning distance all trees of a block look alike, however far it is
        const near = distance < THIN_TREES_M + TREE_STEP_M
        if (moved === Infinity || (sorts > 0 && moved > (near ? TREE_STEP_M : THIN_TREES_M))) {
          sortTrees(block, x, y)
          sorts--
        }
        block.crowns.forEach((crown, level) => {
          crown.castShadow = castShadow && level < 2
        })
        // Sharp photos are swapped for small ones once the vehicle is well past: each takes about 9 MB
        const wanted = photoDetailAt(distance)
        const enough = photoDetailAt(distance - 120)
        if (wanted > block.photoDetail) requestPhoto(block, wanted)
        else if (enough < block.photoDetail) requestPhoto(block, enough)
      }
    },
    reduce() {
      visibleMeters = 560
      treeDetailMeters = [0, 160]
      for (const { trees } of blocks.values()) if (trees) trees.sortedAt = undefined
    },
    dispose() {
      disposed = true
      for (const [key, block] of blocks) removeBlock(key, block)
      photoTiles?.clear()
      group.clear()
    },
  }
}
