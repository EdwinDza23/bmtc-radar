import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import type { ServiceType } from '../../vehicleMarkers.ts'
import { createVehicleMaterial, type VehicleMaterial } from '../city/vehicles/vehicle-material.ts'
import { buildBusGeometry, BUS_SHAPE, paintBus } from './bus-body3d.ts'

/** Model space: x to the right, y forward, z up, in metres, with the wheels on z = 0. */
export const BUS_LENGTH_METERS = BUS_SHAPE.length
export const BUS_WIDTH_METERS = BUS_SHAPE.width
const HALF_LENGTH = BUS_LENGTH_METERS / 2
const HALF_WIDTH = BUS_WIDTH_METERS / 2
const WHEELBASE = BUS_SHAPE.axles[0] - BUS_SHAPE.axles[1]

const LIGHTS: Record<RideLightingMode, { board: number; halo: number; beam: number }> = {
  day: { board: 0.9, halo: 0, beam: 0 },
  sunset: { board: 1.15, halo: 0.45, beam: 0.16 },
  night: { board: 1.4, halo: 0.9, beam: 0.42 },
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

/** The pool of light in front of the bus. */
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
  let lighting = initialLighting
  let lights = LIGHTS[lighting]

  const bodyGeometry = trackGeo(buildBusGeometry())
  // Painted when a bus of that service first appears
  const liveries = new Map<ServiceType, VehicleMaterial>()
  const liveryFor = (service: ServiceType) => {
    let livery = liveries.get(service)
    if (!livery) {
      const atlas = paintBus(service)
      trackTex(atlas.color)
      trackTex(atlas.surface)
      livery = createVehicleMaterial(atlas)
      trackMat(livery.material)
      livery.setLighting(lighting)
      liveries.set(service, livery)
    }
    return livery.material
  }
  const lamp = (color: number, emissive: number, emissiveIntensity: number) =>
    trackMat(
      new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity, roughness: 0.35 }),
    )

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
  const beamMat = flatDecal('255, 236, 184', lights.beam, THREE.AdditiveBlending)
  const beamGeo = trackGeo(new THREE.PlaneGeometry(8.5, 19))
  const boardGeo = trackGeo(new THREE.PlaneGeometry(2, 0.34))

  const bulbGeo = trackGeo(new THREE.SphereGeometry(0.06, 8, 6))
  const bulbColors = [0xff3b30, 0x35c759, 0xffc83d, 0x3f8cff]
  const bulbMats = bulbColors.map((color) => lamp(color, color, 1.7))
  const snowCap = trackMat(new THREE.MeshStandardMaterial({ color: 0xf7fbff, roughness: 0.95 }))
  const snowGeo = trackGeo(new RoundedBoxGeometry(2.3, 11.6, 0.2, 3, 0.09))

  return {
    setLighting(next) {
      lighting = next
      lights = LIGHTS[next]
      for (const livery of liveries.values()) livery.setLighting(next)
      haloMat.opacity = lights.halo
      beamMat.opacity = lights.beam
    },
    spawn() {
      const root = new THREE.Group()
      const hull = new THREE.Group()
      root.add(hull)

      // The body's shape is shared; how its wheels turn and its brake lights glow is its own
      const geometry = new THREE.BufferGeometry()
      for (const [name, attribute] of Object.entries(bodyGeometry.attributes)) {
        geometry.setAttribute(name, attribute)
      }
      geometry.setIndex(bodyGeometry.index)
      geometry.boundingSphere = bodyGeometry.boundingSphere
      const motionAttribute = new THREE.InstancedBufferAttribute(new Float32Array(4), 4)
      motionAttribute.setUsage(THREE.DynamicDrawUsage)
      geometry.setAttribute('motion', motionAttribute)
      const body = new THREE.InstancedMesh(geometry, liveryFor('ordinary'), 1)
      body.setMatrixAt(0, new THREE.Matrix4())
      body.boundingSphere = bodyGeometry.boundingSphere
      body.castShadow = body.receiveShadow = true
      hull.add(body)
      const boardMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0xffffff,
        emissiveIntensity: lights.board,
        roughness: 0.4,
      })

      const addPlane = (
        geometry: THREE.BufferGeometry,
        material: THREE.Material,
        position: readonly [number, number, number],
        facing: number,
      ) => {
        const mesh = new THREE.Mesh(geometry, material)
        mesh.rotation.order = 'ZXY'
        mesh.rotation.set(Math.PI / 2, 0, facing)
        mesh.position.set(...position)
        hull.add(mesh)
        return mesh
      }
      for (const { at, facing } of BUS_SHAPE.boards) addPlane(boardGeo, boardMat, at, facing)

      const beam = new THREE.Mesh(beamGeo, beamMat)
      beam.position.set(0, HALF_LENGTH + 9, 0.08)
      beam.renderOrder = -7
      root.add(beam)
      for (const side of [-1, 1]) {
        const halo = new THREE.Sprite(haloMat)
        halo.position.set(side * BUS_SHAPE.lamps.x, HALF_LENGTH + 0.16, BUS_SHAPE.lamps.z)
        halo.scale.setScalar(1.5)
        hull.add(halo)
      }

      let festive: THREE.Group | undefined
      let speed: number | undefined
      let bearing = 0
      let steer = 0
      let pitch = 0
      let roll = 0
      let travelled = 0
      let braking = 0

      return {
        root,
        setService(service) {
          body.material = liveryFor(service)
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

          const ease = 1 - Math.exp(-5 * dt)
          // Bicycle model: the angle that turns this wheelbase at this rate and speed
          const wantedSteer =
            speed > 0.4
              ? Math.atan((((turnRate * Math.PI) / 180) * WHEELBASE) / Math.max(2, speed))
              : 0
          steer += (Math.max(-0.6, Math.min(0.6, wantedSteer)) - steer) * ease

          const lean = motion.reducedMotion ? 0 : 1
          pitch += (accel * 0.004 * lean - pitch) * ease
          const lateral = ((turnRate * Math.PI) / 180) * speed
          roll += (Math.max(-0.02, Math.min(0.02, lateral * -0.006)) * lean - roll) * ease
          hull.rotation.set(pitch, roll, 0)
          hull.position.z =
            speed > 0.5
              ? lean * (0.012 * Math.sin(travelled * 0.9) + 0.006 * Math.sin(travelled * 2.3))
              : 0

          const wantsBrake = accel < -0.35 || speed < 0.25 ? 1 : 0
          braking += (wantsBrake - braking) * (1 - Math.exp(-10 * dt))
          motionAttribute.setXYZW(
            0,
            travelled % (BUS_SHAPE.wheel * Math.PI * 2),
            -steer,
            braking,
            0,
          )
          motionAttribute.needsUpdate = true
          boardMat.emissiveIntensity = lights.board
          beam.visible = lights.beam > 0
        },
        setFestive(on) {
          if (on && !festive) {
            festive = new THREE.Group()
            const snow = new THREE.Mesh(snowGeo, snowCap)
            snow.position.z = BUS_SHAPE.height + 0.02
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
          body.dispose()
          // Shared attributes stay with the factory's own geometry
          geometry.deleteAttribute('motion')
        },
      }
    },
  }
}
