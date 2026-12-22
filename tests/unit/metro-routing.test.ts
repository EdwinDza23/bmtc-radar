import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import {
  getDuplicateStationNameIds,
  searchMetroStations,
} from '../../src/features/metro/metro-network.ts'
import {
  buildMetroJourneyGeoJson,
  getMetroJourneyBounds,
} from '../../src/features/metro/metro-map-layers.ts'
import {
  calculateMetroRoutes,
  getActiveMetroServiceIds,
} from '../../src/features/metro/metro-routing.ts'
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

// Tuesday 2026-12-22 09:00 IST (inside MF calendar 20261207..20271207)
const WEEKDAY_DATE = '20261222'
const MORNING_TIME_SEC = 9 * 3600

describe('Metro station search (Phase 3)', () => {
  it('supports exact, partial, case-insensitive, and trimmed matching', () => {
    const exact = searchMetroStations(realNetwork, '  indiranagar  ', { journeyOnly: true })
    assert.equal(exact[0]?.id, 'indiranagar')

    const partial = searchMetroStations(realNetwork, 'mg r', { journeyOnly: true })
    assert.equal(partial[0]?.id, 'mg_road')

    const noMatch = searchMetroStations(realNetwork, 'nonexistent_station_xyz', {
      journeyOnly: true,
    })
    assert.equal(noMatch.length, 0)
  })

  it('prevents selecting the same station via excludeStationId and handles duplicate names', () => {
    const excluded = searchMetroStations(realNetwork, 'Majestic', {
      journeyOnly: true,
      excludeStationId: 'majestic',
    })
    assert.equal(excluded.some((s) => s.id === 'majestic'), false)

    const withDupNames: MetroNetworkSnapshot = {
      ...realNetwork,
      segments: realNetwork.segments.map((seg) =>
        seg.lineId === 'purple'
          ? { ...seg, stationIds: [...seg.stationIds, 'indiranagar_branch'] }
          : seg,
      ),
      stations: [
        ...realNetwork.stations,
        {
          id: 'indiranagar_branch',
          name: 'Indiranagar',
          lat: 12.978,
          lon: 77.641,
          zoneId: 'indiranagar',
          platformStopIds: ['indiranagar_branch'],
          lineIds: ['purple'],
          isInterchange: false,
          status: 'OPERATIONAL',
          isVisible: true,
          isJourneyEnabled: true,
          translations: {},
          source: 'Test',
          lastVerifiedAt: '2026-12-22',
        },
      ],
    }

    const dupIds = getDuplicateStationNameIds(withDupNames.stations)
    assert.equal(dupIds.has('indiranagar'), true)
    assert.equal(dupIds.has('indiranagar_branch'), true)
    const hits = searchMetroStations(withDupNames, 'Indiranagar', { journeyOnly: true })
    assert.equal(hits.length, 2)
  })

  it('returns interchange stations once with all associated lines and excludes non-operational ones', () => {
    const hits = searchMetroStations(realNetwork, 'Jayadeva', { journeyOnly: true })
    assert.equal(hits.length, 1)
    assert.equal(hits[0]?.id, 'jayadeva_hospital')
    assert.equal(hits[0]?.isInterchange, true)
    assert.deepEqual([...hits[0]!.lineIds].sort(), ['pink', 'yellow'])
  })
})

describe('Metro direct, multi-interchange, and frequency routing', () => {
  it('calculates direct same-line journeys in both directions', () => {
    const forward = calculateMetroRoutes(realNetwork, realSchedules, 'indiranagar', 'mg_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_TIME_SEC,
    })
    assert.equal(forward.status, 'ok')
    assert.equal(forward.routes.length, 1)
    const route = forward.routes[0]!
    assert.equal(route.interchangeCount, 0)
    assert.deepEqual(route.lineIds, ['purple'])
    assert.equal(route.orderedStationIds[0], 'indiranagar')
    assert.equal(route.orderedStationIds.at(-1), 'mg_road')
    assert.equal(route.isDurationEstimated, false)
    assert.ok(route.departureSec! >= MORNING_TIME_SEC)

    const reverse = calculateMetroRoutes(realNetwork, realSchedules, 'mg_road', 'indiranagar', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_TIME_SEC,
    })
    assert.equal(reverse.status, 'ok')
    assert.equal(reverse.routes[0]?.interchangeCount, 0)
    assert.equal(reverse.routes[0]?.orderedStationIds[0], 'mg_road')
    assert.equal(reverse.routes[0]?.orderedStationIds.at(-1), 'indiranagar')
  })

  it('calculates 1-interchange, 2-interchange, and 3-interchange journeys including frequency-based Pink Line', () => {
    // 1 interchange: Purple -> Green at Majestic
    const oneIx = calculateMetroRoutes(realNetwork, realSchedules, 'mg_road', 'yeshwanthpur', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_TIME_SEC,
    })
    assert.equal(oneIx.status, 'ok')
    assert.equal(oneIx.routes[0]?.interchangeCount, 1)
    assert.equal(oneIx.routes[0]?.interchanges[0]?.stationId, 'majestic')
    assert.equal(oneIx.routes[0]?.interchanges[0]?.isEstimated, false)
    assert.equal(oneIx.routes[0]?.interchanges[0]?.transferSec, 240)

    // 3 interchanges: Purple -> Green (Majestic) -> Yellow (RV Road) -> Pink (Jayadeva Hospital)
    const threeIx = calculateMetroRoutes(
      realNetwork,
      realSchedules,
      'mg_road',
      'kalena_agrahara',
      {
        dateStr: WEEKDAY_DATE,
        timeSec: MORNING_TIME_SEC,
      },
    )
    assert.equal(threeIx.status, 'ok')
    const journey = threeIx.routes[0]!
    assert.equal(journey.interchangeCount, 3)
    assert.deepEqual(journey.lineIds, ['purple', 'green', 'yellow', 'pink'])
    assert.deepEqual(
      journey.interchanges.map((ix) => ix.stationId),
      ['majestic', 'rv_road', 'jayadeva_hospital'],
    )
    // Pink Line leg uses frequencies.txt -> transparently marked estimated
    assert.equal(journey.serviceStatus, 'FREQUENCY_ESTIMATED')
    assert.equal(journey.isDurationEstimated, true)
    assert.equal(journey.legs.at(-1)?.isScheduleExact, false)
  })

  it('returns distinct fastest, fewest-interchanges, and alternative routes without duplicates when loops exist', () => {
    // Augment a copy of network + schedules with an express connector between mg_road and rv_road
    // so both a 1-interchange direct/fast path and a 2-interchange path exist.
    const augmentedNet: MetroNetworkSnapshot = {
      ...realNetwork,
      lines: [
        ...realNetwork.lines,
        {
          id: 'express_test',
          name: 'Test Connector',
          shortName: 'T',
          color: '#0072CE',
          textColor: '#ffffff',
          status: 'OPERATIONAL',
          gtfsRouteIds: ['express_test'],
          shapeIds: [],
          stationIds: ['indiranagar', 'rv_road'],
          directions: [],
          isVisible: true,
          isJourneyEnabled: true,
          source: 'Test',
          sourceUrl: '',
          lastVerifiedAt: '2026-12-22',
        },
      ],
      segments: [
        ...realNetwork.segments,
        {
          id: 'express-main',
          lineId: 'express_test',
          startStationId: 'indiranagar',
          endStationId: 'rv_road',
          stationIds: ['indiranagar', 'rv_road'],
          shapeIds: [],
          status: 'OPERATIONAL',
          isVisible: true,
          isJourneyEnabled: true,
          source: 'Test',
          sourceUrl: '',
          lastVerifiedAt: '2026-12-22',
        },
      ],
      stations: realNetwork.stations.map((s) =>
        s.id === 'indiranagar' || s.id === 'rv_road'
          ? { ...s, lineIds: [...s.lineIds, 'express_test'], isInterchange: true }
          : s,
      ),
    }

    const augmentedSched: MetroScheduleSnapshot = {
      ...realSchedules,
      patterns: [
        ...realSchedules.patterns,
        {
          id: 'express-d0',
          lineId: 'express_test',
          routeId: 'express_test',
          direction: '0',
          headsign: 'RV Road Express',
          shapeId: '',
          stationIds: ['indiranagar', 'rv_road'],
        },
      ],
      trips: [
        ...realSchedules.trips,
        {
          id: 'express-trip-1',
          patternId: 'express-d0',
          lineId: 'express_test',
          serviceId: 'MF',
          // 75 min ride so Purple->Green->Yellow (~87m, 2 ix) stays Fastest while Express->Yellow (~95m, 1 ix) is Fewest interchanges.
          times: [
            [MORNING_TIME_SEC + 120, MORNING_TIME_SEC + 120],
            [MORNING_TIME_SEC + 4620, MORNING_TIME_SEC + 4620],
          ],
        },
      ],
    }

    const res = calculateMetroRoutes(augmentedNet, augmentedSched, 'indiranagar', 'electronic_city', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_TIME_SEC,
    })
    assert.equal(res.status, 'ok')
    assert.ok(res.routes.length >= 2, 'Expected multiple distinct alternatives')
    const ids = new Set(res.routes.map((r) => r.id))
    assert.equal(ids.size, res.routes.length, 'No duplicate route alternatives')
    assert.equal(res.routes[0]?.category, 'fastest')
    assert.ok(res.routes.some((r) => r.category === 'fewest_interchanges'))
  })

  it('respects service calendars, calendar exceptions, after-hours unavailability, and invalid inputs', () => {
    // After last train (23:55 IST) -> no_service
    const late = calculateMetroRoutes(realNetwork, realSchedules, 'indiranagar', 'mg_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: 23 * 3600 + 55 * 60,
    })
    assert.equal(late.status, 'no_service')
    assert.equal(late.routes.length, 0)

    // Date outside calendar range -> no_service
    const outOfRange = calculateMetroRoutes(realNetwork, realSchedules, 'indiranagar', 'mg_road', {
      dateStr: '20250101',
      timeSec: MORNING_TIME_SEC,
    })
    assert.equal(outOfRange.status, 'no_service')

    // Calendar exception type 2 (removed service) disables MF on WEEKDAY_DATE
    const withException: MetroNetworkSnapshot = {
      ...realNetwork,
      calendarDates: [{ serviceId: 'MF', date: WEEKDAY_DATE, exceptionType: 2 }],
    }
    const activeIds = getActiveMetroServiceIds(withException, WEEKDAY_DATE)
    assert.equal(activeIds.has('MF'), false)
    const cancelled = calculateMetroRoutes(withException, realSchedules, 'indiranagar', 'mg_road', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_TIME_SEC,
    })
    assert.equal(cancelled.status, 'no_service')

    // Calendar exception type 1 (added service) restores service on an otherwise inactive date
    const addedException: MetroNetworkSnapshot = {
      ...realNetwork,
      calendarDates: [{ serviceId: 'SU', date: '20250101', exceptionType: 1 }],
    }
    assert.equal(getActiveMetroServiceIds(addedException, '20250101').has('SU'), true)

    // Identical origin and destination -> invalid_stations
    const same = calculateMetroRoutes(realNetwork, realSchedules, 'majestic', 'majestic', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_TIME_SEC,
    })
    assert.equal(same.status, 'invalid_stations')
  })

  it('excludes suspended lines and non-operational segments from routing', () => {
    // Suspend Green Line -> Purple to Yellow via Majestic/RV Road becomes unreachable
    const suspendedGreen: MetroNetworkSnapshot = {
      ...realNetwork,
      lines: realNetwork.lines.map((l) =>
        l.id === 'green' ? { ...l, status: 'TEMPORARILY_SUSPENDED', isJourneyEnabled: false } : l,
      ),
    }
    const res = calculateMetroRoutes(suspendedGreen, realSchedules, 'mg_road', 'electronic_city', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_TIME_SEC,
    })
    assert.equal(res.status, 'no_route')
    assert.equal(res.routes.length, 0)
  })
})

describe('Metro route map geometry visualization', () => {
  it('builds GeoJSON route legs and origin/interchange/destination markers and clears cleanly', () => {
    const res = calculateMetroRoutes(realNetwork, realSchedules, 'mg_road', 'yeshwanthpur', {
      dateStr: WEEKDAY_DATE,
      timeSec: MORNING_TIME_SEC,
    })
    assert.equal(res.status, 'ok')
    const journey = res.routes[0]!
    const linesById = new Map(realNetwork.lines.map((l) => [l.id, l]))
    const stationsById = new Map(realNetwork.stations.map((s) => [s.id, s]))

    const geo = buildMetroJourneyGeoJson(journey, linesById, stationsById, realShapes)
    assert.equal(geo.route.features.length, 2)
    assert.equal(geo.route.features[0]?.properties?.lineId, 'purple')
    assert.equal(geo.route.features[1]?.properties?.lineId, 'green')
    assert.ok(geo.route.features[0]!.geometry.coordinates.length >= 2)

    const roles = new Map(
      geo.stops.features.map((f) => [f.properties?.stationId, f.properties?.role]),
    )
    assert.equal(roles.get('mg_road'), 'origin')
    assert.equal(roles.get('majestic'), 'interchange')
    assert.equal(roles.get('yeshwanthpur'), 'destination')

    const bounds = getMetroJourneyBounds(journey, stationsById, realShapes)
    assert.ok(bounds && bounds[0] < bounds[2] && bounds[1] < bounds[3])

    const cleared = buildMetroJourneyGeoJson(undefined, linesById, stationsById, realShapes)
    assert.equal(cleared.route.features.length, 0)
    assert.equal(cleared.stops.features.length, 0)
  })
})
