import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import {
  buildMetroFleetGeoJson,
  ensureMetroLayers,
  METRO_LAYER_IDS,
  METRO_SOURCE_IDS,
  removeMetroLayersAndSources,
  updateMetroLayerData,
  type MetroMapHost,
} from '../../src/features/metro/metro-map-layers.ts'
import { createMetroScheduleProvider } from '../../src/features/metro/metro-schedule-provider.ts'
import type {
  MetroNetworkSnapshot,
  MetroScheduleSnapshot,
  MetroShapesMap,
} from '../../src/features/metro/metro.types.ts'

const realNetwork = JSON.parse(
  readFileSync(resolve('public/data/metro/network.json'), 'utf8'),
) as MetroNetworkSnapshot
const realSchedules = JSON.parse(
  readFileSync(resolve('public/data/metro/schedules.json'), 'utf8'),
) as MetroScheduleSnapshot
const realShapes = JSON.parse(
  readFileSync(resolve('public/data/metro/shapes.json'), 'utf8'),
) as MetroShapesMap

function istMs(year: number, month: number, day: number, hour: number, minute = 0): number {
  return Date.UTC(year, month - 1, day, hour - 5, minute - 30, 0)
}

function createFakeMap(): MetroMapHost & {
  sources: Map<string, { data: unknown; setData: (d: unknown) => void }>
  layers: Set<string>
} {
  const sources = new Map<string, { data: unknown; setData: (d: unknown) => void }>()
  const layers = new Set<string>()
  return {
    sources,
    layers,
    getSource: (id) => sources.get(id),
    addSource: (id, source) => {
      const entry = {
        data: source.data as unknown,
        setData: (d: unknown) => {
          entry.data = d
        },
      }
      sources.set(id, entry)
    },
    removeSource: (id) => {
      sources.delete(id)
    },
    getLayer: (id) => (layers.has(id) ? { id } : undefined),
    addLayer: (layer) => {
      const def = layer as unknown as { id: string }
      layers.add(def.id)
    },
    removeLayer: (id) => {
      layers.delete(id)
    },
  }
}

describe('buildMetroFleetGeoJson & fleet map layers (Phase 3)', () => {
  const provider = createMetroScheduleProvider({
    network: realNetwork,
    schedules: realSchedules,
    shapes: realShapes,
  })
  const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))
  const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))

  it('builds GeoJSON features for all 4 lines with Scheduled / Estimated labels and selection flag', () => {
    const res = provider.getTrainsAt(istMs(2026, 12, 22, 9, 0))
    assert.ok(res.trains.length >= 20)
    const selectedId = res.trains[0]!.id

    const geo = buildMetroFleetGeoJson(res.trains, linesById, selectedId, false, stationsById)
    assert.equal(geo.features.length, res.trains.length)

    const linesPresent = new Set(geo.features.map((f) => String(f.properties?.lineId)))
    assert.deepEqual([...linesPresent].sort(), ['green', 'pink', 'purple', 'yellow'])

    const selected = geo.features.find((f) => f.properties?.trainId === selectedId)
    assert.ok(selected)
    assert.equal(selected!.properties?.isSelected, true)

    for (const feature of geo.features) {
      assert.equal(feature.properties?.sourceLabel, 'Scheduled / Estimated')
      assert.equal(feature.properties?.isLiveSource, false)
      assert.equal(feature.properties?.quality, 'estimated')
      assert.ok(Number.isFinite(feature.properties?.bearing))
    }

    // Hidden during 3D ride
    const hidden = buildMetroFleetGeoJson(res.trains, linesById, selectedId, true, stationsById)
    assert.equal(hidden.features.length, 0)
  })

  it('creates, updates, and removes metro-fleet-trains source and layers cleanly', () => {
    const map = createFakeMap()
    ensureMetroLayers(map, false)

    assert.ok(METRO_SOURCE_IDS.includes('metro-fleet-trains'))
    assert.ok(map.sources.has('metro-fleet-trains'))
    assert.ok(METRO_LAYER_IDS.includes('metro-fleet-trains-core'))
    assert.ok(map.layers.has('metro-fleet-selected-halo'))
    assert.ok(map.layers.has('metro-fleet-trains-core'))
    assert.ok(map.layers.has('metro-fleet-trains-label'))

    const res = provider.getTrainsAt(istMs(2026, 12, 22, 9, 0))
    const geo = buildMetroFleetGeoJson(res.trains, linesById, '', false, stationsById)
    updateMetroLayerData(map, { fleetTrains: geo })
    const stored = map.sources.get('metro-fleet-trains')?.data as { features: unknown[] }
    assert.equal(stored.features.length, res.trains.length)

    removeMetroLayersAndSources(map)
    assert.equal(map.sources.has('metro-fleet-trains'), false)
    assert.equal(map.layers.has('metro-fleet-trains-core'), false)
  })
})
