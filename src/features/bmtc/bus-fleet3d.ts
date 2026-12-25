import * as THREE from 'three'
import { MercatorCoordinate } from 'maplibre-gl'
import type { ThreeResourceTracker } from '../../core/ride3d-utils.ts'
import type { RideLightingMode } from '../../core/tracking.ts'
import type { ServiceType } from '../../vehicleMarkers.ts'
import type { CityLiveVehicle } from '../city/city-environment3d.ts'
import type { VehicleFleet } from '../city/city-fleet3d.ts'
import {
  BUS_LENGTH_METERS,
  BUS_WIDTH_METERS,
  createBusFactory,
  type BusModel,
} from './bus-model3d.ts'

/** A real bus where its GPS puts it. */
export type LiveBus = {
  id: string
  lat: number
  lon: number
  bearing?: number
  speedMps?: number
  service?: ServiceType
  routeNumber?: string
  destination?: string
}

export type LiveBusFrame = {
  origin: MercatorCoordinate
  metres: number
  dtSec: number
  reducedMotion: boolean
  festive: boolean
  lighting: RideLightingMode
  /** Where the camera is, in the scene. */
  eye: THREE.Vector3
  /** The buses are drawn from recorded positions, not from the ones of this moment. */
  recorded?: boolean
}

const TAG_WITHIN_M = 170

export const toLiveVehicle = (bus: LiveBus): CityLiveVehicle => ({
  lat: bus.lat,
  lon: bus.lon,
  bearing: bus.bearing ?? 0,
  speedMps: bus.speedMps ?? 0,
  length: BUS_LENGTH_METERS,
  width: BUS_WIDTH_METERS,
})

/** A sign above a bus that tells it apart from the simulated traffic. */
function drawTag(
  text: string,
  isLive: boolean,
): { map: THREE.Texture; aspect: number } | undefined {
  if (typeof document === 'undefined') return undefined
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) return undefined
  const font = '700 30px "Segoe UI", system-ui, sans-serif'
  context.font = font
  const width = Math.ceil(context.measureText(text).width) + 84
  canvas.width = width
  canvas.height = 72
  context.fillStyle = 'rgba(12, 20, 30, 0.86)'
  context.beginPath()
  context.roundRect(2, 2, width - 4, 68, 34)
  context.fill()
  context.fillStyle = isLive ? '#37d67a' : '#9cb0c2'
  context.beginPath()
  context.arc(36, 36, 9, 0, Math.PI * 2)
  context.fill()
  context.fillStyle = '#ffffff'
  context.textBaseline = 'middle'
  context.font = font
  context.fillText(text, 58, 38)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return { map: texture, aspect: width / 72 }
}

export type LiveBusScene = {
  /** Draws exactly these buses. Those in `tagged` get a sign that says they are live. */
  update: (
    buses: readonly LiveBus[],
    frame: LiveBusFrame,
    isTagged: (bus: LiveBus) => boolean,
  ) => void
  addShadows: (fleet: VehicleFleet) => void
  dispose: () => void
}

/** Real buses, drawn the same way in the BMTC and in the Metro ride. */
export function createLiveBusScene(
  parent: THREE.Object3D,
  tracker: ThreeResourceTracker,
): LiveBusScene {
  const factory = createBusFactory(tracker, 'day')
  type Entry = {
    model: BusModel
    service?: ServiceType
    board?: string
    tag?: THREE.Sprite
    tagText?: string
    tagAspect: number
    seen: boolean
  }
  const entries = new Map<string, Entry>()
  let lighting: RideLightingMode | undefined

  const dropTag = (entry: Entry) => {
    if (!entry.tag) return
    entry.tag.removeFromParent()
    entry.tag.material.map?.dispose()
    entry.tag.material.dispose()
    entry.tag = undefined
  }

  const showTag = (entry: Entry, bus: LiveBus, isShown: boolean, isLive: boolean) => {
    const text = `${isLive ? 'Live' : 'GPS'} ${bus.routeNumber ?? ''}`.trim()
    if (!isShown || entry.tagText !== text) dropTag(entry)
    if (!isShown || entry.tag) return
    entry.tagText = text
    const drawn = drawTag(text, isLive)
    if (!drawn) return
    entry.tagAspect = drawn.aspect
    entry.tag = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: drawn.map,
        transparent: true,
        depthWrite: false,
        fog: false,
      }),
    )
    entry.tag.renderOrder = 20
    entry.model.root.add(entry.tag)
  }

  return {
    update(buses, frame, isTagged) {
      const { origin, metres, dtSec, reducedMotion, festive, eye } = frame
      if (frame.lighting !== lighting) factory.setLighting((lighting = frame.lighting))
      for (const entry of entries.values()) entry.seen = false
      for (const bus of buses) {
        let entry = entries.get(bus.id)
        if (!entry) {
          entry = { model: factory.spawn(), tagAspect: 1, seen: true }
          entries.set(bus.id, entry)
          parent.add(entry.model.root)
        }
        entry.seen = true
        const { model } = entry
        const service = bus.service ?? 'ordinary'
        if (entry.service !== service) model.setService((entry.service = service))
        const board = `${bus.routeNumber ?? ''}|${bus.destination ?? ''}`
        if (entry.board !== board) {
          entry.board = board
          model.setBoard(bus.routeNumber ?? 'BMTC', bus.destination ?? 'Bengaluru')
        }
        const at = MercatorCoordinate.fromLngLat([bus.lon, bus.lat])
        const x = (at.x - origin.x) / metres
        const y = (origin.y - at.y) / metres
        model.root.position.set(x, y, 0)
        model.root.scale.setScalar(at.meterInMercatorCoordinateUnits() / metres)
        model.root.rotation.z = -((bus.bearing ?? 0) * Math.PI) / 180
        model.setFestive(festive)
        model.animate({
          speedMps: bus.speedMps ?? 0,
          bearing: bus.bearing ?? 0,
          dtSec,
          reducedMotion,
        })
        const isShown = isTagged(bus) && Math.hypot(x, y) < TAG_WITHIN_M
        showTag(entry, bus, isShown, !frame.recorded)
        if (!entry.tag) continue
        // Grows with the distance, to stay readable from above
        const height = Math.max(0.9, Math.hypot(eye.x - x, eye.y - y, eye.z) * 0.026)
        entry.tag.scale.set(height * entry.tagAspect, height, 1)
        entry.tag.position.z = 3.9 + height * 0.7
      }
      for (const [id, entry] of entries) {
        if (entry.seen) continue
        dropTag(entry)
        entry.model.dispose()
        entries.delete(id)
      }
    },
    addShadows(fleet) {
      for (const { model } of entries.values()) {
        const { x, y } = model.root.position
        const angle = model.root.rotation.z
        fleet.addShadow(
          { x, y, z: 0.02, dx: -Math.sin(angle), dy: Math.cos(angle) },
          { length: BUS_LENGTH_METERS, width: BUS_WIDTH_METERS },
        )
      }
    },
    dispose() {
      for (const entry of entries.values()) {
        dropTag(entry)
        entry.model.dispose()
      }
      entries.clear()
    },
  }
}
