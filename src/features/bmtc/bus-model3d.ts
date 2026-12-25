import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import type { ServiceType } from '../../vehicleMarkers.ts'

/** Model space: x to the right, y forward, z up, in metres, with the wheels on z = 0. */
export const BUS_LENGTH_METERS = 12
export const BUS_WIDTH_METERS = 2.55
const HALF_LENGTH = BUS_LENGTH_METERS / 2
const HALF_WIDTH = BUS_WIDTH_METERS / 2
const WHEEL_RADIUS = 0.5
const FRONT_AXLE_Y = 3.55
const REAR_AXLE_Y = -2.95

type Livery = { body: number; band: number; roof: number }

const LIVERIES: Record<ServiceType, Livery> = {
  ordinary: { body: 0x1c5fae, band: 0xf3f6f8, roof: 0xeef2f5 },
  vajra: { body: 0xb8242f, band: 0xe9c46a, roof: 0xe9ecef },
  airport: { body: 0x5a3f9e, band: 0xf2c94c, roof: 0xeceaf4 },
  electric: { body: 0x12875a, band: 0xd9f2e4, roof: 0xf0f5f2 },
  ksrtc: { body: 0xc23a2b, band: 0xf1f1ee, roof: 0xe6e7e8 },
}

type Slot =
  | 'body'
  | 'band'
  | 'roof'
  | 'glass'
  | 'dark'
  | 'metal'
  | 'headlight'
  | 'taillight'
  | 'indicator'
  | 'plate'

const LIGHTS: Record<
  RideLightingMode,
  {
    windows: number
    head: number
    tail: number
    board: number
    halo: number
    beam: number
    shadow: number
  }
> = {
  day: { windows: 0, head: 0.6, tail: 0.5, board: 0.9, halo: 0, beam: 0, shadow: 0.42 },
  sunset: {
    windows: 0.38,
    head: 1.8,
    tail: 1.1,
    board: 1.15,
    halo: 0.45,
    beam: 0.16,
    shadow: 0.42,
  },
  night: { windows: 0.85, head: 2.7, tail: 1.5, board: 1.4, halo: 0.9, beam: 0.42, shadow: 0.5 },
}

function createCanvasTexture(
  width: number,
  height: number,
  paint: (context: CanvasRenderingContext2D) => void,
): THREE.Texture {
  if (typeof document === 'undefined') {
    const texture = new THREE.DataTexture(new Uint8Array([255, 176, 58, 255]), 1, 1)
    texture.needsUpdate = true
    return texture
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (context) paint(context)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  return texture
}

function createGlowTexture(): THREE.Texture {
  return createCanvasTexture(96, 96, (context) => {
    const glow = context.createRadialGradient(48, 48, 0, 48, 48, 48)
    glow.addColorStop(0, '#fffbe8')
    glow.addColorStop(0.18, '#fff0bccc')
    glow.addColorStop(0.45, '#ffc9704d')
    glow.addColorStop(1, '#ffb04000')
    context.fillStyle = glow
    context.fillRect(0, 0, 96, 96)
  })
}

/** Soft shadow under the bus, and the pool of light in front of it. */
function createPoolTexture(color: string): THREE.Texture {
  return createCanvasTexture(64, 128, (context) => {
    context.scale(1, 2)
    const pool = context.createRadialGradient(32, 32, 6, 32, 32, 32)
    pool.addColorStop(0, `rgba(${color}, 0.95)`)
    pool.addColorStop(0.55, `rgba(${color}, 0.55)`)
    pool.addColorStop(1, `rgba(${color}, 0)`)
    context.fillStyle = pool
    context.fillRect(0, 0, 64, 64)
  })
}

function createBoardTexture(routeNumber: string, destination: string): THREE.Texture {
  return createCanvasTexture(512, 80, (context) => {
    context.fillStyle = '#0d0b08'
    context.fillRect(0, 0, 512, 80)
    context.fillStyle = '#ffb02e'
    context.textBaseline = 'middle'
    context.font = '800 56px "Manrope Variable", Arial, sans-serif'
    const numberWidth = Math.min(190, context.measureText(routeNumber).width)
    context.fillText(routeNumber, 14, 43, 190)
    context.font = '700 38px "Manrope Variable", Arial, sans-serif'
    context.fillText(destination.toUpperCase(), numberWidth + 34, 43, 512 - numberWidth - 46)
  })
}

function createLetteringTexture(): THREE.Texture {
  return createCanvasTexture(512, 96, (context) => {
    context.clearRect(0, 0, 512, 96)
    context.fillStyle = '#ffffff'
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.font = '700 58px "Noto Sans Kannada", Tunga, "Manrope Variable", Arial, sans-serif'
    context.fillText('ಬಿ.ಎಂ.ಟಿ.ಸಿ  BMTC', 256, 50, 496)
  })
}

/** Everything that does not move by itself, merged into one geometry per material. */
function buildBodyGeometries(): Map<Slot, THREE.BufferGeometry> {
  const parts = new Map<Slot, THREE.BufferGeometry[]>()
  const add = (slot: Slot, geometry: THREE.BufferGeometry, x: number, y: number, z: number) => {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry
    if (flat !== geometry) geometry.dispose()
    flat.translate(x, y, z)
    const list = parts.get(slot)
    if (list) list.push(flat)
    else parts.set(slot, [flat])
  }
  const box = (slot: Slot, w: number, l: number, h: number, x: number, y: number, z: number) =>
    add(slot, new THREE.BoxGeometry(w, l, h), x, y, z)
  const rounded = (
    slot: Slot,
    [w, l, h]: [number, number, number],
    radius: number,
    [x, y, z]: [number, number, number],
  ) => add(slot, new RoundedBoxGeometry(w, l, h, 3, radius), x, y, z)

  // Hull: painted lower body, a continuous glazed belt, and a pale roof
  rounded('body', [BUS_WIDTH_METERS, BUS_LENGTH_METERS, 1.34], 0.16, [0, 0, 0.99])
  rounded('glass', [BUS_WIDTH_METERS - 0.07, BUS_LENGTH_METERS - 0.07, 1.4], 0.14, [0, 0, 2.08])
  rounded('roof', [BUS_WIDTH_METERS, BUS_LENGTH_METERS, 0.56], 0.2, [0, 0, 2.93])
  box('dark', BUS_WIDTH_METERS - 0.3, BUS_LENGTH_METERS - 0.6, 0.3, 0, 0, 0.36)

  for (const side of [-1, 1]) {
    const x = side * HALF_WIDTH
    box('band', 0.03, BUS_LENGTH_METERS - 0.5, 0.13, x, 0, 1.3)
    box('band', 0.03, BUS_LENGTH_METERS - 0.5, 0.05, x, 0, 0.62)
    // Window pillars and the slim rail that splits each sliding window
    for (let y = -5.1; y <= 3.4; y += 1.42) box('roof', 0.03, 0.1, 1.1, x - side * 0.02, y, 2.14)
    box('dark', 0.02, 8.6, 0.035, x - side * 0.025, -0.85, 2.32)
    for (const axleY of [FRONT_AXLE_Y, REAR_AXLE_Y]) {
      const arch = new THREE.CylinderGeometry(0.64, 0.64, 0.06, 20, 1, false, 0, Math.PI)
      arch.rotateZ(Math.PI / 2)
      arch.rotateX(Math.PI / 2)
      add('dark', arch, x + side * 0.005, axleY, WHEEL_RADIUS)
    }
    // Mirrors on forward arms
    box('dark', 0.06, 0.46, 0.06, x + side * 0.06, HALF_LENGTH + 0.14, 2.72)
    rounded('dark', [0.2, 0.12, 0.46], 0.05, [x + side * 0.12, HALF_LENGTH + 0.34, 2.44])
    // Lamps
    rounded('headlight', [0.42, 0.08, 0.2], 0.035, [side * 0.86, HALF_LENGTH, 0.86])
    rounded('indicator', [0.14, 0.08, 0.2], 0.03, [side * 1.13, HALF_LENGTH - 0.03, 0.86])
    rounded('taillight', [0.18, 0.08, 0.5], 0.035, [side * 1.06, -HALF_LENGTH, 1.12])
    rounded('indicator', [0.18, 0.08, 0.16], 0.03, [side * 1.06, -HALF_LENGTH, 1.5])
    box('taillight', 0.05, 0.16, 0.07, side * 1.02, -HALF_LENGTH + 0.02, 3.02)
  }

  // Doors are on the left, the kerb side in India
  for (const y of [4.72, 0.1]) {
    box('dark', 0.03, 1.24, 2.2, -HALF_WIDTH - 0.006, y, 1.5)
    for (const leaf of [-0.3, 0.3]) {
      box('glass', 0.03, 0.5, 1.86, -HALF_WIDTH - 0.018, y + leaf, 1.52)
      box('metal', 0.04, 0.03, 0.9, -HALF_WIDTH - 0.04, y + leaf * 0.25, 1.4)
    }
  }

  // Front: deep windscreen, wipers, bumper, grille, plate
  rounded('glass', [2.3, 0.1, 1.36], 0.05, [0, HALF_LENGTH - 0.01, 1.94])
  box('dark', 0.03, 0.03, 1.36, 0, HALF_LENGTH + 0.045, 1.94)
  for (const side of [-1, 1]) {
    const wiper = new THREE.BoxGeometry(0.03, 0.03, 0.82)
    wiper.rotateY(side * 0.7)
    add('dark', wiper, side * 0.5, HALF_LENGTH + 0.06, 1.6)
  }
  rounded('dark', [2.42, 0.16, 0.3], 0.06, [0, HALF_LENGTH, 0.5])
  box('dark', 1.1, 0.05, 0.16, 0, HALF_LENGTH + 0.005, 0.88)
  box('plate', 0.52, 0.03, 0.13, 0, HALF_LENGTH + 0.09, 0.52)
  // Rear: engine cover, bumper, plate
  rounded('glass', [1.9, 0.08, 0.74], 0.04, [0, -HALF_LENGTH + 0.01, 2.22])
  for (let row = 0; row < 5; row++) {
    box('dark', 1.5, 0.03, 0.05, 0, -HALF_LENGTH - 0.005, 0.84 + row * 0.11)
  }
  rounded('dark', [2.42, 0.16, 0.28], 0.06, [0, -HALF_LENGTH, 0.5])
  box('plate', 0.52, 0.03, 0.13, 0, -HALF_LENGTH - 0.09, 0.52)
  // Roof: air-conditioning pod, hatches, and rain rails
  rounded('roof', [1.7, 3.1, 0.26], 0.1, [0, -0.6, 3.28])
  for (const y of [3.4, -4.2]) rounded('metal', [0.72, 0.72, 0.08], 0.03, [0, y, 3.23])
  for (const x of [-0.55, 0.55]) box('dark', 0.5, 0.9, 0.02, x, -0.6, 3.415)

  const merged = new Map<Slot, THREE.BufferGeometry>()
  for (const [slot, list] of parts) {
    const geometry = mergeGeometries(list)
    for (const part of list) part.dispose()
    geometry.computeBoundingSphere()
    merged.set(slot, geometry)
  }
  return merged
}

export type BusMotionInput = {
  speedMps: number
  bearing: number
  dtSec: number
  reducedMotion: boolean
}

export type BusModel = {
  root: THREE.Group
  setService: (service: ServiceType) => void
  setBoard: (routeNumber: string, destination: string) => void
  /** Turns the wheels, steers, leans the body, and lights the brakes from how the bus moves. */
  animate: (motion: BusMotionInput) => void
  setFestive: (on: boolean) => void
  dispose: () => void
}

export type BusFactory = {
  spawn: () => BusModel
  setLighting: (lighting: RideLightingMode) => void
}

/** Builds buses that share all geometry and most materials. */
export function createBusFactory(
  tracker: ThreeResourceTracker,
  initialLighting: RideLightingMode,
): BusFactory {
  const { trackGeo, trackMat, trackTex } = tracker
  let lights = LIGHTS[initialLighting]

  const bodyGeometries = buildBodyGeometries()
  for (const geometry of bodyGeometries.values()) trackGeo(geometry)

  const paint = (color: number, roughness: number, metalness: number) =>
    trackMat(new THREE.MeshStandardMaterial({ color, roughness, metalness }))
  const lamp = (color: number, emissive: number, emissiveIntensity: number) =>
    trackMat(
      new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity, roughness: 0.35 }),
    )

  const liveryMaterials = new Map<
    ServiceType,
    Record<'body' | 'band' | 'roof', THREE.MeshStandardMaterial>
  >()
  const liveryFor = (service: ServiceType) => {
    let materials = liveryMaterials.get(service)
    if (!materials) {
      const { body, band, roof } = LIVERIES[service]
      materials = {
        body: paint(body, 0.36, 0.18),
        band: paint(band, 0.42, 0.1),
        roof: paint(roof, 0.5, 0.1),
      }
      liveryMaterials.set(service, materials)
    }
    return materials
  }

  const glass = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x18262f,
      roughness: 0.12,
      metalness: 0.45,
      emissive: 0xffdca0,
      emissiveIntensity: lights.windows,
    }),
  )
  const dark = paint(0x171c21, 0.78, 0.1)
  const metal = paint(0x9aa5ae, 0.4, 0.6)
  const headlight = lamp(0xfffaea, 0xffefc4, lights.head)
  const indicator = lamp(0xff9d2e, 0xff8a12, 0.35)
  const plate = paint(0xf5c518, 0.6, 0)
  const tyre = paint(0x15171a, 0.92, 0)
  const rim = paint(0xb4bcc3, 0.45, 0.55)

  const tyreGeo = trackGeo(new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.3, 26))
  tyreGeo.rotateZ(Math.PI / 2)
  const rimParts: THREE.BufferGeometry[] = [new THREE.CylinderGeometry(0.29, 0.29, 0.32, 18)]
  for (let nut = 0; nut < 8; nut++) {
    const stud = new THREE.CylinderGeometry(0.035, 0.035, 0.37, 6)
    stud.translate(Math.cos((nut * Math.PI) / 4) * 0.19, 0, Math.sin((nut * Math.PI) / 4) * 0.19)
    rimParts.push(stud)
  }
  const rimGeo = trackGeo(mergeGeometries(rimParts))
  for (const part of rimParts) part.dispose()
  rimGeo.rotateZ(Math.PI / 2)

  const glowTexture = trackTex(createGlowTexture())
  const haloMat = trackMat(
    new THREE.SpriteMaterial({
      map: glowTexture,
      transparent: true,
      opacity: lights.halo,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  )
  const flatDecal = (color: string, opacity: number, blending: THREE.Blending) =>
    trackMat(
      new THREE.MeshBasicMaterial({
        map: trackTex(createPoolTexture(color)),
        transparent: true,
        opacity,
        blending,
        depthWrite: false,
      }),
    )
  const shadowMat = flatDecal('5, 11, 17', lights.shadow, THREE.NormalBlending)
  const beamMat = flatDecal('255, 236, 184', lights.beam, THREE.AdditiveBlending)
  const shadowGeo = trackGeo(new THREE.PlaneGeometry(4.3, 14.2))
  const beamGeo = trackGeo(new THREE.PlaneGeometry(8.5, 19))
  const boardGeo = trackGeo(new THREE.PlaneGeometry(2, 0.34))
  const letteringGeo = trackGeo(new THREE.PlaneGeometry(2.5, 0.46))
  const letteringMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: trackTex(createLetteringTexture()),
      transparent: true,
      depthWrite: false,
    }),
  )

  const bulbGeo = trackGeo(new THREE.SphereGeometry(0.06, 8, 6))
  const bulbColors = [0xff3b30, 0x35c759, 0xffc83d, 0x3f8cff]
  const bulbMats = bulbColors.map((color) => lamp(color, color, 1.7))
  const snowCap = paint(0xf7fbff, 0.95, 0)
  const snowGeo = trackGeo(new RoundedBoxGeometry(2.3, 11.6, 0.2, 3, 0.09))

  return {
    setLighting(lighting) {
      lights = LIGHTS[lighting]
      glass.emissiveIntensity = lights.windows
      headlight.emissiveIntensity = lights.head
      haloMat.opacity = lights.halo
      shadowMat.opacity = lights.shadow
      beamMat.opacity = lights.beam
    },
    spawn() {
      const root = new THREE.Group()
      const hull = new THREE.Group()
      root.add(hull)

      // Brake lights and the route board differ from bus to bus
      const taillight = new THREE.MeshStandardMaterial({
        color: 0xff4040,
        emissive: 0xe01818,
        emissiveIntensity: lights.tail,
        roughness: 0.35,
      })
      const boardMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0xffffff,
        emissiveIntensity: lights.board,
        roughness: 0.4,
      })
      const painted: Partial<Record<Slot, THREE.Mesh>> = {}
      const fixed: Partial<Record<Slot, THREE.Material>> = {
        glass,
        dark,
        metal,
        headlight,
        taillight,
        indicator,
        plate,
      }
      for (const [slot, geometry] of bodyGeometries) {
        const mesh = new THREE.Mesh(geometry, fixed[slot] ?? dark)
        if (!fixed[slot]) painted[slot] = mesh
        hull.add(mesh)
      }

      const addPlane = (
        geometry: THREE.BufferGeometry,
        material: THREE.Material,
        position: [number, number, number],
        facing: number,
      ) => {
        const mesh = new THREE.Mesh(geometry, material)
        mesh.rotation.order = 'ZXY'
        mesh.rotation.set(Math.PI / 2, 0, facing)
        mesh.position.set(...position)
        hull.add(mesh)
        return mesh
      }
      addPlane(boardGeo, boardMat, [0, HALF_LENGTH + 0.015, 2.9], Math.PI)
      addPlane(boardGeo, boardMat, [0, -HALF_LENGTH - 0.015, 2.9], 0)
      addPlane(boardGeo, boardMat, [-HALF_WIDTH - 0.015, 2.8, 2.9], -Math.PI / 2)
      addPlane(letteringGeo, letteringMat, [-HALF_WIDTH - 0.02, -4.4, 0.97], -Math.PI / 2)
      addPlane(letteringGeo, letteringMat, [HALF_WIDTH + 0.02, 0.3, 0.97], Math.PI / 2)

      const wheels: THREE.Group[] = []
      const steered: THREE.Group[] = []
      for (const axleY of [FRONT_AXLE_Y, REAR_AXLE_Y]) {
        for (const side of [-1, 1]) {
          const pivot = new THREE.Group()
          pivot.position.set(side * (HALF_WIDTH - 0.17), axleY, WHEEL_RADIUS)
          const wheel = new THREE.Group()
          wheel.add(new THREE.Mesh(tyreGeo, tyre), new THREE.Mesh(rimGeo, rim))
          pivot.add(wheel)
          root.add(pivot)
          wheels.push(wheel)
          if (axleY === FRONT_AXLE_Y) steered.push(pivot)
        }
      }

      const shadow = new THREE.Mesh(shadowGeo, shadowMat)
      shadow.position.z = 0.07
      shadow.renderOrder = -8
      const beam = new THREE.Mesh(beamGeo, beamMat)
      beam.position.set(0, HALF_LENGTH + 9, 0.08)
      beam.renderOrder = -7
      root.add(shadow, beam)
      for (const side of [-1, 1]) {
        const halo = new THREE.Sprite(haloMat)
        halo.position.set(side * 0.86, HALF_LENGTH + 0.16, 0.86)
        halo.scale.setScalar(1.5)
        hull.add(halo)
      }

      let festive: THREE.Group | undefined
      let speed: number | undefined
      let bearing = 0
      let spin = 0
      let steer = 0
      let pitch = 0
      let roll = 0
      let travelled = 0
      let braking = 0

      return {
        root,
        setService(service) {
          const livery = liveryFor(service)
          for (const slot of ['body', 'band', 'roof'] as const) {
            if (painted[slot]) painted[slot].material = livery[slot]
          }
        },
        setBoard(routeNumber, destination) {
          const texture = createBoardTexture(routeNumber, destination)
          boardMat.map?.dispose()
          boardMat.map = texture
          boardMat.emissiveMap = texture
          boardMat.needsUpdate = true
        },
        animate(motion) {
          const dt = Math.max(0.001, motion.dtSec)
          const previousSpeed = speed ?? motion.speedMps
          const accel = Math.max(-4, Math.min(4, (motion.speedMps - previousSpeed) / dt))
          const turn =
            speed === undefined ? 0 : ((((motion.bearing - bearing) % 360) + 540) % 360) - 180
          const turnRate = Math.max(-60, Math.min(60, turn / dt))
          speed = motion.speedMps
          bearing = motion.bearing
          travelled += speed * dt

          spin = (spin - (speed * dt) / WHEEL_RADIUS) % (Math.PI * 2)
          for (const wheel of wheels) wheel.rotation.x = spin

          const ease = 1 - Math.exp(-5 * dt)
          // Bicycle model: the angle that turns a 6.5 m wheelbase at this rate and speed
          const wantedSteer =
            speed > 0.4 ? Math.atan((((turnRate * Math.PI) / 180) * 6.5) / Math.max(2, speed)) : 0
          steer += (Math.max(-0.6, Math.min(0.6, wantedSteer)) - steer) * ease
          for (const pivot of steered) pivot.rotation.z = -steer

          const lean = motion.reducedMotion ? 0 : 1
          pitch += (accel * 0.009 * lean - pitch) * ease
          const lateral = ((turnRate * Math.PI) / 180) * speed
          roll += (Math.max(-0.045, Math.min(0.045, lateral * -0.012)) * lean - roll) * ease
          hull.rotation.set(pitch, roll, 0)
          hull.position.z =
            speed > 0.5
              ? lean * (0.012 * Math.sin(travelled * 0.9) + 0.006 * Math.sin(travelled * 2.3))
              : 0

          const wantsBrake = accel < -0.35 || speed < 0.25 ? 1 : 0
          braking += (wantsBrake - braking) * (1 - Math.exp(-10 * dt))
          taillight.emissiveIntensity = lights.tail + braking * 1.9
          boardMat.emissiveIntensity = lights.board
          beam.visible = lights.beam > 0
        },
        setFestive(on) {
          if (on && !festive) {
            festive = new THREE.Group()
            const snow = new THREE.Mesh(snowGeo, snowCap)
            snow.position.z = 3.24
            festive.add(snow)
            const perColor = bulbColors.map((): [number, number, number][] => [])
            let count = 0
            for (let y = -5.8; y <= 5.8; y += 0.58) {
              const z = 2.82 - 0.1 * Math.abs(Math.sin(y * 1.8))
              for (const side of [-1, 1]) {
                perColor[count++ % perColor.length]!.push([side * (HALF_WIDTH + 0.04), y, z])
              }
            }
            const matrix = new THREE.Matrix4()
            perColor.forEach((places, color) => {
              const bulbs = new THREE.InstancedMesh(bulbGeo, bulbMats[color]!, places.length)
              places.forEach((place, i) => bulbs.setMatrixAt(i, matrix.makeTranslation(...place)))
              festive!.add(bulbs)
            })
            hull.add(festive)
          }
          if (festive) festive.visible = on
        },
        dispose() {
          root.removeFromParent()
          festive?.traverse((object) => {
            if (object instanceof THREE.InstancedMesh) object.dispose()
          })
          boardMat.map?.dispose()
          boardMat.dispose()
          taillight.dispose()
        },
      }
    },
  }
}
