import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import {
  DEFAULT_METRO_FILTERS,
  buildMetroDisplayLines,
  clearMetroNetworkCache,
  getLineRenderStyle,
  loadMetroPlannedNetwork,
  matchesMetroNetworkFilter,
  searchMetroLines,
  searchMetroStations,
  validateMetroPlannedSnapshot,
  validateSavedMetroJourneySelection,
} from '../../src/features/metro/metro-network.ts'
import {
  METRO_LAYER_IDS,
  METRO_SOURCE_IDS,
  buildMetroFutureStationsGeoJson,
  buildMetroLinesGeoJson,
  buildMetroSelectedLineGeoJson,
  buildMetroStationsGeoJson,
  ensureMetroLayers,
  getMetroLinesBounds,
  removeMetroLayersAndSources,
  updateMetroLayerData,
  type MetroMapHost,
} from '../../src/features/metro/metro-map-layers.ts'
import type {
  MetroNetworkSnapshot,
  MetroPlannedNetworkSnapshot,
  MetroShapesMap,
} from '../../src/features/metro/metro.types.ts'

const realNetwork = JSON.parse(
  readFileSync(resolve('public/data/metro/network.json'), 'utf8'),
) as MetroNetworkSnapshot
const realShapes = JSON.parse(
  readFileSync(resolve('public/data/metro/shapes.json'), 'utf8'),
) as MetroShapesMap
const realPlanned = JSON.parse(
  readFileSync(resolve('public/data/metro/planned-network.json'), 'utf8'),
) as MetroPlannedNetworkSnapshot

function createMockMapHost(): MetroMapHost & {
  sources: Map<string, unknown>
  layers: Map<string, Record<string, unknown>>
  addSourceCalls: number
  addLayerCalls: number
} {
  const sources = new Map<string, unknown>()
  const layers = new Map<string, Record<string, unknown>>()
  let addSourceCalls = 0
  let addLayerCalls = 0

  return {
    sources,
    layers,
    get addSourceCalls() {
      return addSourceCalls
    },
    get addLayerCalls() {
      return addLayerCalls
    },
    getSource(id) {
      return sources.get(id)
    },
    addSource(id, source) {
      assert.equal(sources.has(id), false, `Duplicate source add: ${id}`)
      addSourceCalls += 1
      let currentData = source.data
      sources.set(id, {
        get data() {
          return currentData
        },
        setData(next: typeof source.data) {
          currentData = next
        },
      })
    },
    removeSource(id) {
      sources.delete(id)
    },
    getLayer(id) {
      return layers.get(id)
    },
    addLayer(layer) {
      const record = layer as unknown as Record<string, unknown>
      const id = String(record.id)
      assert.equal(layers.has(id), false, `Duplicate layer add: ${id}`)
      addLayerCalls += 1
      layers.set(id, record)
    },
    removeLayer(id) {
      layers.delete(id)
    },
    setPaintProperty() {
      // No-op for mock verification
    },
  }
}

describe('Metro planned network separation and filtering', () => {
  beforeEach(() => {
    clearMetroNetworkCache()
  })

  it('validates planned-network.json separately from GTFS and forces non-operational lines journey-disabled', async () => {
    const validated = validateMetroPlannedSnapshot(realPlanned)
    assert.ok(validated.lines.length >= 3)
    for (const line of validated.lines) {
      assert.equal(line.isJourneyEnabled, false)
      assert.ok(line.source.length > 0)
      assert.ok(line.lastVerifiedAt.length > 0)
    }

    const tampered = validateMetroPlannedSnapshot({
      ...realPlanned,
      lines: [{ ...realPlanned.lines[0]!, isJourneyEnabled: true }],
    })
    assert.equal(tampered.lines[0]?.isJourneyEnabled, false)

    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('Missing', { status: 404 })) as typeof fetch
    try {
      const fallback = await loadMetroPlannedNetwork()
      assert.deepEqual(fallback.lines, [])
      assert.deepEqual(fallback.segments, [])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('matches all network status filters and distinguishes render styles', () => {
    assert.deepEqual(DEFAULT_METRO_FILTERS, ['OPERATIONAL'])
    assert.equal(getLineRenderStyle('OPERATIONAL'), 'operational')
    assert.equal(getLineRenderStyle('PARTIALLY_OPERATIONAL'), 'operational')
    assert.equal(getLineRenderStyle('UNDER_CONSTRUCTION'), 'under_construction')
    assert.equal(getLineRenderStyle('APPROVED'), 'approved')
    assert.equal(getLineRenderStyle('PLANNED'), 'planned')
    assert.equal(getLineRenderStyle('PROPOSED'), 'proposed')
    assert.equal(getLineRenderStyle('TEMPORARILY_SUSPENDED'), 'suspended')

    assert.equal(matchesMetroNetworkFilter('OPERATIONAL', ['OPERATIONAL']), true)
    assert.equal(matchesMetroNetworkFilter('PARTIALLY_OPERATIONAL', ['OPERATIONAL']), true)
    assert.equal(matchesMetroNetworkFilter('PARTIALLY_OPERATIONAL', ['UNDER_CONSTRUCTION']), true)
    assert.equal(matchesMetroNetworkFilter('UNDER_CONSTRUCTION', ['OPERATIONAL']), false)
    assert.equal(matchesMetroNetworkFilter('APPROVED', ['APPROVED']), true)
    assert.equal(matchesMetroNetworkFilter('APPROVED', ['PLANNED', 'UNDER_CONSTRUCTION']), false)
    assert.equal(matchesMetroNetworkFilter('PLANNED', ['PLANNED']), true)
    assert.equal(matchesMetroNetworkFilter('PLANNED', ['APPROVED', 'PROPOSED']), false)
    assert.equal(matchesMetroNetworkFilter('PROPOSED', ['PROPOSED']), true)
    assert.equal(matchesMetroNetworkFilter('OPERATIONAL', []), false)
  })
})

describe('Metro station search and journey availability enforcement', () => {
  it('excludes non-operational stations from journey-only search and revalidates saved selections', () => {
    const augmented: MetroNetworkSnapshot = {
      ...realNetwork,
      lines: [
        ...realNetwork.lines,
        {
          id: 'blue',
          name: 'Blue Line',
          shortName: 'B',
          color: '#0072CE',
          textColor: '#ffffff',
          status: 'UNDER_CONSTRUCTION',
          gtfsRouteIds: [],
          shapeIds: [],
          stationIds: ['airport_uc'],
          directions: [],
          isVisible: true,
          isJourneyEnabled: true,
          source: 'BMRCL Official',
          sourceUrl: 'https://english.bmrc.co.in/',
          lastVerifiedAt: '2026-12-22',
        },
        {
          id: 'suspended_branch',
          name: 'Suspended Test Line',
          shortName: 'S',
          color: '#C14343',
          textColor: '#ffffff',
          status: 'TEMPORARILY_SUSPENDED',
          gtfsRouteIds: [],
          shapeIds: [],
          stationIds: ['susp_st'],
          directions: [],
          isVisible: true,
          isJourneyEnabled: true,
          source: 'BMRCL Official',
          sourceUrl: 'https://english.bmrc.co.in/',
          lastVerifiedAt: '2026-12-22',
        },
      ],
      segments: [
        ...realNetwork.segments,
        {
          id: 'pink-underground',
          lineId: 'pink',
          startStationId: 'dairy_circle_uc',
          endStationId: 'nagawara_uc',
          stationIds: ['dairy_circle_uc'],
          shapeIds: [],
          status: 'UNDER_CONSTRUCTION',
          isVisible: true,
          isJourneyEnabled: false,
          source: 'BMRCL Official',
          sourceUrl: 'https://english.bmrc.co.in/',
          lastVerifiedAt: '2026-12-22',
        },
      ],
      stations: [
        ...realNetwork.stations,
        {
          id: 'airport_uc',
          name: 'KIA Terminal Planned',
          lat: 13.198,
          lon: 77.706,
          zoneId: 'airport_uc',
          platformStopIds: ['airport_uc'],
          lineIds: ['blue'],
          isInterchange: false,
          status: 'UNDER_CONSTRUCTION',
          isVisible: true,
          isJourneyEnabled: true,
          translations: {},
          source: 'BMRCL Official',
          lastVerifiedAt: '2026-12-22',
        },
        {
          id: 'susp_st',
          name: 'Suspended Station',
          lat: 12.95,
          lon: 77.59,
          zoneId: 'susp_st',
          platformStopIds: ['susp_st'],
          lineIds: ['suspended_branch'],
          isInterchange: false,
          status: 'TEMPORARILY_SUSPENDED',
          isVisible: true,
          isJourneyEnabled: true,
          translations: {},
          source: 'BMRCL Official',
          lastVerifiedAt: '2026-12-22',
        },
        {
          id: 'dairy_circle_uc',
          name: 'Dairy Circle Underground',
          lat: 12.94,
          lon: 77.6,
          zoneId: 'dairy_circle_uc',
          platformStopIds: ['dairy_circle_uc'],
          lineIds: ['pink'],
          isInterchange: false,
          status: 'PARTIALLY_OPERATIONAL',
          isVisible: true,
          isJourneyEnabled: true,
          translations: {},
          source: 'BMRCL Official',
          lastVerifiedAt: '2026-12-22',
        },
      ],
    }

    // Explore search can inspect visible stations; journeyOnly search rejects non-operational ones.
    assert.equal(searchMetroStations(augmented, 'KIA Terminal', { journeyOnly: false }).length, 1)
    assert.equal(searchMetroStations(augmented, 'KIA Terminal', { journeyOnly: true }).length, 0)
    assert.equal(searchMetroStations(augmented, 'Suspended Station', { journeyOnly: true }).length, 0)
    assert.equal(searchMetroStations(augmented, 'Dairy Circle Underground', { journeyOnly: true }).length, 0)

    // Operational Pink Line elevated station remains journey-enabled.
    assert.equal(searchMetroStations(augmented, 'Kalena Agrahara', { journeyOnly: true }).length, 1)

    // Deduplicated interchange search returns Majestic once.
    const majesticHits = searchMetroStations(augmented, 'Majestic', { journeyOnly: true })
    assert.equal(majesticHits.length, 1)
    assert.equal(majesticHits[0]?.isInterchange, true)

    // Saved selection revalidation strips stale non-operational station IDs.
    const validated = validateSavedMetroJourneySelection(augmented, {
      originStationId: 'majestic',
      destinationStationId: 'airport_uc',
    })
    assert.equal(validated.originStationId, 'majestic')
    assert.equal(validated.destinationStationId, '')
    assert.match(validated.invalidatedReason ?? '', /unavailable/i)

    // Display line search works across operational + planned lines without hardcoding.
    const displayLines = buildMetroDisplayLines(realNetwork, realPlanned)
    assert.ok(searchMetroLines(displayLines, 'blue').some((line) => line.id === 'blue'))
    assert.ok(searchMetroLines(displayLines, 'orange').some((line) => line.id === 'orange'))
    assert.ok(searchMetroLines(displayLines, 'red').some((line) => line.id === 'red'))
  })
})

describe('Metro MapLibre GeoJSON generation and layer lifecycle', () => {
  it('generates operational and future line features with status render styles and interchange markers', () => {
    const displayLines = buildMetroDisplayLines(realNetwork, realPlanned)
    const linesById = new Map(displayLines.map((line) => [line.id, line]))

    const linesGeoJson = buildMetroLinesGeoJson(
      displayLines,
      realShapes,
      ['OPERATIONAL', 'UNDER_CONSTRUCTION', 'APPROVED', 'PLANNED', 'PROPOSED'],
      'purple',
    )

    const styles = new Set(linesGeoJson.features.map((f) => f.properties?.renderStyle))
    assert.equal(styles.has('operational'), true)
    assert.equal(styles.has('under_construction'), true)
    assert.equal(styles.has('approved'), true)
    assert.equal(styles.has('planned'), true)
    // Proposals have no published alignment, so they are listed but never drawn.
    assert.equal(styles.has('proposed'), false)

    const purpleFeature = linesGeoJson.features.find((f) => f.properties?.lineId === 'purple')
    assert.equal(purpleFeature?.properties?.isSelected, true)
    assert.equal(purpleFeature?.properties?.dimmed, false)

    const greenFeature = linesGeoJson.features.find((f) => f.properties?.lineId === 'green')
    assert.equal(greenFeature?.properties?.dimmed, true)

    const selectedGeoJson = buildMetroSelectedLineGeoJson(displayLines, realShapes, 'purple')
    assert.equal(selectedGeoJson.features.length, 2)
    assert.deepEqual(
      selectedGeoJson.features.map((f) => f.properties?.trackRole).sort(),
      ['go', 'return'],
    )

    const stationsGeoJson = buildMetroStationsGeoJson(
      realNetwork.stations,
      linesById,
      ['OPERATIONAL'],
      'majestic',
      'purple',
      realNetwork.segments,
    )
    assert.equal(stationsGeoJson.features.length, 88)
    const majestic = stationsGeoJson.features.find((f) => f.properties?.stationId === 'majestic')
    assert.equal(majestic?.properties?.isInterchange, true)
    assert.equal(majestic?.properties?.isSelected, true)
    assert.match(String(majestic?.properties?.labelText), /⇄/)

    const bounds = getMetroLinesBounds(displayLines, realShapes, 'purple')
    assert.ok(bounds !== null && bounds[0] < bounds[2] && bounds[1] < bounds[3])
  })

  it('keeps stations that are not open apart from real ones', () => {
    const displayLines = buildMetroDisplayLines(realNetwork, realPlanned)
    const openIds = new Set(realNetwork.stations.map((station) => station.id))
    const planned = [...realPlanned.lines, ...realPlanned.segments]

    for (const { id, coordinates, stations } of planned) {
      const path = coordinates?.[0]
      assert.equal(Boolean(path), stations.length > 0, `${id}: stations need a route and back`)
      for (const station of stations) {
        assert.equal(openIds.has(station.id), false)
        const meters = Math.min(
          ...path!.slice(1).map((to, i) => {
            const from = path![i]!
            const scale = Math.cos((from[1] * Math.PI) / 180)
            const [dx, dy] = [(to[0] - from[0]) * scale, to[1] - from[1]]
            const [px, py] = [(station.lon - from[0]) * scale, station.lat - from[1]]
            const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)))
            return Math.hypot(px - dx * t, py - dy * t) * 111_320
          }),
        )
        assert.ok(meters < 120, `${id}: ${station.name} is ${Math.round(meters)} m off its line`)
      }
    }
    for (const line of displayLines.filter((l) => l.dataOrigin === 'planned')) {
      assert.deepEqual(line.stationIds, [], `${line.id} must not offer stations to travel from`)
    }
    assert.deepEqual(searchMetroStations(realNetwork, 'Marathahalli'), [])

    // Only the status that is switched on shows its stations; Pink's open part is unaffected.
    const linesShown = (filters: Parameters<typeof buildMetroFutureStationsGeoJson>[1]) =>
      [
        ...new Set(
          buildMetroFutureStationsGeoJson(displayLines, filters).features.map(
            (f) => f.properties?.lineId,
          ),
        ),
      ].sort()
    assert.deepEqual(linesShown(['OPERATIONAL']), [])
    assert.deepEqual(linesShown(['UNDER_CONSTRUCTION']), ['blue', 'pink'])
    assert.deepEqual(linesShown(['APPROVED']), ['orange', 'silver'])
    assert.deepEqual(linesShown(['PLANNED']), ['red'])

    // Selecting Pink includes its unopened part only while that status is shown.
    const pinkParts = (filters: Parameters<typeof buildMetroFutureStationsGeoJson>[1]) =>
      buildMetroSelectedLineGeoJson(displayLines, realShapes, 'pink', filters).features.map(
        (f) => f.properties?.renderStyle,
      )
    assert.deepEqual(pinkParts(['OPERATIONAL']), ['operational', 'operational'])
    assert.deepEqual(pinkParts(['OPERATIONAL', 'UNDER_CONSTRUCTION']), [
      'operational',
      'operational',
      'under_construction',
    ])
    const openOnly = getMetroLinesBounds(displayLines, realShapes, 'pink')!
    const withFuture = getMetroLinesBounds(displayLines, realShapes, 'pink', ['UNDER_CONSTRUCTION'])!
    assert.ok(withFuture[3] > openOnly[3] + 0.05, 'bounds reach Nagawara')
  })

  it('prevents duplicate Metro layers/sources and cleans them up completely on switch to BMTC', () => {
    const map = createMockMapHost()
    const displayLines = buildMetroDisplayLines(realNetwork, realPlanned)
    const linesById = new Map(displayLines.map((line) => [line.id, line]))

    ensureMetroLayers(map, false)
    assert.equal(map.sources.size, METRO_SOURCE_IDS.length)
    assert.equal(map.layers.size, METRO_LAYER_IDS.length)

    // Calling ensureMetroLayers repeatedly (e.g., on theme switch or data refresh) adds zero duplicates.
    ensureMetroLayers(map, true)
    assert.equal(map.addSourceCalls, METRO_SOURCE_IDS.length)
    assert.equal(map.addLayerCalls, METRO_LAYER_IDS.length)

    updateMetroLayerData(map, {
      lines: buildMetroLinesGeoJson(displayLines, realShapes, ['OPERATIONAL']),
      selectedLine: buildMetroSelectedLineGeoJson(displayLines, realShapes, 'green'),
      stations: buildMetroStationsGeoJson(realNetwork.stations, linesById, ['OPERATIONAL']),
    })

    const lineSource = map.getSource('metro-lines') as { data: { features: unknown[] } }
    // 4 operational lines × 2 independent directional tracks (GO and RETURN) = 8 features
    assert.equal(lineSource.data.features.length, 8)

    // Switching back to BMTC cleans up all Metro layers and sources.
    removeMetroLayersAndSources(map)
    assert.equal(map.layers.size, 0)
    assert.equal(map.sources.size, 0)
  })
})
