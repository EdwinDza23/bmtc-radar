import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import {
  clearMetroNetworkCache,
  getInterchangeMetroStations,
  getJourneyEnabledMetroStations,
  getLineStatusMessage,
  getVisibleMetroLines,
  isLineJourneyEnabled,
  isLineVisible,
  isStationJourneyEnabled,
  loadMetroNetwork,
  loadMetroSchedules,
  loadMetroShapes,
  validateMetroNetworkSnapshot,
  validateMetroScheduleSnapshot,
  validateMetroStationPair,
} from '../../src/features/metro/metro-network.ts'
import type { MetroLineStatus, MetroNetworkSnapshot } from '../../src/features/metro/metro.types.ts'

const networkFile = resolve('public/data/metro/network.json')
const shapesFile = resolve('public/data/metro/shapes.json')
const schedulesFile = resolve('public/data/metro/schedules.json')

const realNetworkRaw = JSON.parse(readFileSync(networkFile, 'utf8'))
const realShapesRaw = JSON.parse(readFileSync(shapesFile, 'utf8'))
const realSchedulesRaw = JSON.parse(readFileSync(schedulesFile, 'utf8'))

describe('Metro imported GTFS snapshot validation', () => {
  it('validates generated public/data/metro snapshots', () => {
    const network = validateMetroNetworkSnapshot(realNetworkRaw)
    const schedules = validateMetroScheduleSnapshot(realSchedulesRaw)

    assert.equal(network.lines.length, 4)
    assert.deepEqual(
      network.lines.map((line) => line.id).sort(),
      ['green', 'pink', 'purple', 'yellow'],
    )
    assert.equal(network.counts.stations, 88)
    assert.equal(network.stations.length, 88)
    assert.equal(network.counts.interchangeStations, 3)

    const interchanges = getInterchangeMetroStations(network)
    assert.deepEqual(
      interchanges.map((station) => station.id).sort(),
      ['jayadeva_hospital', 'majestic', 'rv_road'],
    )
    assert.equal(schedules.patterns.length, 8)
    assert.equal(schedules.trips.length, 1966)
    assert.equal(Object.keys(realShapesRaw).length, 8)
  })

  it('rejects malformed network snapshots and invalid station coordinates', () => {
    assert.throws(() => validateMetroNetworkSnapshot(null))
    assert.throws(() => validateMetroNetworkSnapshot({ schema: 2, mode: 'metro' }))
    assert.throws(() =>
      validateMetroNetworkSnapshot({
        ...realNetworkRaw,
        stations: [{ id: 'bad', name: 'Bad', lat: 199, lon: 77 }],
      }),
    )
  })
})

describe('Metro network availability and status guardrails', () => {
  it('never enables journey planning for non-operational statuses even if flagged true', () => {
    const blockedStatuses: MetroLineStatus[] = [
      'UNDER_CONSTRUCTION',
      'APPROVED',
      'PLANNED',
      'PROPOSED',
      'TEMPORARILY_SUSPENDED',
      'INACTIVE',
      'DATA_UNAVAILABLE',
    ]
    for (const status of blockedStatuses) {
      assert.equal(isLineJourneyEnabled({ status, isJourneyEnabled: true }), false)
      assert.equal(
        isStationJourneyEnabled({ status, isJourneyEnabled: true, lineIds: ['x'] }),
        false,
      )
      assert.ok(getLineStatusMessage(status).length > 10)
    }
    assert.equal(isLineVisible({ status: 'UNDER_CONSTRUCTION', isVisible: true }), true)
    assert.equal(isLineVisible({ status: 'DATA_UNAVAILABLE', isVisible: true }), false)
  })

  it('blocks journey pair validation if either station is on a non-operational line', () => {
    const base = structuredClone(realNetworkRaw) as MetroNetworkSnapshot
    const customNetwork: MetroNetworkSnapshot = {
      ...base,
      lines: [
        ...base.lines,
        {
          id: 'blue',
          name: 'Blue Line',
          shortName: 'B',
          color: '#0066cc',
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
      ],
      stations: [
        ...base.stations,
        {
          id: 'airport_uc',
          name: 'Airport Planned Station',
          lat: 13.19,
          lon: 77.7,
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
      ],
    }

    assert.equal(getVisibleMetroLines(customNetwork).some((l) => l.id === 'blue'), true)
    assert.equal(
      getJourneyEnabledMetroStations(customNetwork).some((s) => s.id === 'airport_uc'),
      false,
    )
    const blocked = validateMetroStationPair(customNetwork, 'majestic', 'airport_uc')
    assert.equal(blocked.valid, false)

    const allowed = validateMetroStationPair(customNetwork, 'majestic', 'mg_road')
    assert.equal(allowed.valid, true)
  })
})

describe('Metro lazy network loaders', () => {
  beforeEach(() => {
    clearMetroNetworkCache()
  })

  it('loads and caches network, shapes, and schedules lazily', async () => {
    const originalFetch = globalThis.fetch
    let fetchCount = 0
    globalThis.fetch = (async (input: string | URL | Request) => {
      fetchCount++
      const url = String(input)
      if (url.endsWith('/data/metro/network.json')) {
        return new Response(JSON.stringify(realNetworkRaw), { status: 200 })
      }
      if (url.endsWith('/data/metro/shapes.json')) {
        return new Response(JSON.stringify(realShapesRaw), { status: 200 })
      }
      if (url.endsWith('/data/metro/schedules.json')) {
        return new Response(JSON.stringify(realSchedulesRaw), { status: 200 })
      }
      return new Response('Not found', { status: 404 })
    }) as typeof fetch

    try {
      const [n1, n2] = await Promise.all([loadMetroNetwork(), loadMetroNetwork()])
      assert.equal(n1.stations.length, 88)
      assert.equal(n2.stations.length, 88)
      assert.equal(fetchCount, 1)

      const shapes = await loadMetroShapes()
      assert.equal(Object.keys(shapes).length, 8)
      const schedules = await loadMetroSchedules()
      assert.equal(schedules.trips.length, 1966)
      assert.equal(fetchCount, 3)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('throws clear error when Metro data endpoint fails', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('Unavailable', { status: 503 })) as typeof fetch
    try {
      await assert.rejects(() => loadMetroNetwork(), /503/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
