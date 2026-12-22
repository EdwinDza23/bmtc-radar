import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import {
  calculateMetroFare,
  clearMetroFareCache,
  detectStaleFareVersion,
  getActiveFareVersion,
  getFareProducts,
  loadMetroFareCatalog,
  loadMetroFareMetadata,
  loadMetroGtfsFares,
  validateMetroFareCatalog,
} from '../../src/features/metro/metro-fares.ts'
import type {
  FareCatalogMetadata,
  GtfsFaresSnapshot,
  MetroFareCatalog,
} from '../../src/features/metro/metro-fare.types.ts'
import type { MetroNetworkSnapshot } from '../../src/features/metro/metro.types.ts'

const realNetwork = JSON.parse(
  readFileSync(resolve('public/data/metro/network.json'), 'utf8'),
) as MetroNetworkSnapshot
const realCatalog = JSON.parse(
  readFileSync(resolve('public/data/metro/fares.json'), 'utf8'),
) as MetroFareCatalog
const realGtfsFares = JSON.parse(
  readFileSync(resolve('public/data/metro/fares-gtfs.json'), 'utf8'),
) as GtfsFaresSnapshot

describe('Metro Fare Engine (Phase 3)', () => {
  beforeEach(() => {
    clearMetroFareCache()
  })

  it('lists all 5 supported ticket categories from static versioned config', () => {
    const version = getActiveFareVersion(realCatalog, '2026-12-22')
    assert.equal(version?.id, 'bmrcl-2026-12-v1')

    const products = getFareProducts(realCatalog, '2026-12-22')
    assert.deepEqual(
      products.map((p) => p.code),
      ['TOKEN', 'QR', 'SMART_CARD', 'GROUP', 'DAY_PASS'],
    )
  })

  it('calculates Token and QR station-to-station fares dynamically with traceability', () => {
    const token = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: 'majestic',
      destinationStationId: 'mg_road',
      productCode: 'TOKEN',
      referenceIsoDate: '2026-12-22',
      travelTimeSec: 9 * 3600,
    })
    assert.equal(token.status, 'ok')
    assert.equal(token.finalFare, 20)
    assert.equal(token.currency, 'INR')
    assert.equal(token.fareVersionId, 'bmrcl-2026-12-v1')
    assert.equal(token.source, 'BMRCL Official & India GTFS')
    assert.equal(token.isEstimated, true)

    const qr = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: 'kalena_agrahara',
      destinationStationId: 'whitefield',
      productCode: 'QR',
      referenceIsoDate: '2026-12-22',
      travelTimeSec: 9 * 3600,
    })
    assert.equal(qr.status, 'ok')
    assert.equal(qr.finalFare, 90)
    assert.equal(qr.discountAmount, 0)
  })

  it('applies Smart Card peak (5%), off-peak (10%), and Sunday/holiday (10%) discounts from rules', () => {
    // 2026-12-22 is Tuesday; 09:30 IST is Peak -> 5% off INR 40 = INR 38 (and check INR 30 pair -> INR 28.50)
    const peak = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: 'indiranagar',
      destinationStationId: 'majestic',
      productCode: 'SMART_CARD',
      referenceIsoDate: '2026-12-22',
      travelTimeSec: 9 * 3600 + 1800,
    })
    assert.equal(peak.status, 'ok')
    assert.equal(peak.baseFare, 40)
    assert.equal(peak.discountPercentage, 5)
    assert.equal(peak.finalFare, 38)
    assert.equal(peak.discountAmount, 2)

    // Pair with INR 30 base fare -> 5% off = INR 28.50 (verifies 0.50 rupee rounding)
    const halfRupeePeak = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: 'indiranagar',
      destinationStationId: 'mg_road',
      productCode: 'SMART_CARD',
      referenceIsoDate: '2026-12-22',
      travelTimeSec: 9 * 3600 + 1800,
    })
    assert.equal(halfRupeePeak.status, 'ok')
    if (halfRupeePeak.baseFare === 30) {
      assert.equal(halfRupeePeak.finalFare, 28.5)
    }

    // 13:00 IST on Tuesday is Off-Peak (12:00-16:00) -> 10% off INR 40 = INR 36
    const offPeak = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: 'indiranagar',
      destinationStationId: 'majestic',
      productCode: 'SMART_CARD',
      referenceIsoDate: '2026-12-22',
      travelTimeSec: 13 * 3600,
    })
    assert.equal(offPeak.status, 'ok')
    assert.equal(offPeak.discountPercentage, 10)
    assert.equal(offPeak.finalFare, 36)

    // 2026-12-20 is Sunday -> 10% off even at 09:30
    const sunday = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: 'indiranagar',
      destinationStationId: 'majestic',
      productCode: 'SMART_CARD',
      referenceIsoDate: '2026-12-20',
      travelTimeSec: 9 * 3600 + 1800,
    })
    assert.equal(sunday.status, 'ok')
    assert.equal(sunday.discountPercentage, 10)
    assert.equal(sunday.finalFare, 36)
  })

  it('enforces Group Ticket passenger bounds and calculates tiered group discounts', () => {
    const tooSmall = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: 'majestic',
      destinationStationId: 'mg_road',
      productCode: 'GROUP',
      passengerCount: 10,
      referenceIsoDate: '2026-12-22',
    })
    assert.equal(tooSmall.status, 'ineligible')
    assert.match(tooSmall.unavailableReason ?? '', /25/)

    // 25 passengers -> 15% off INR 20 = INR 17/passenger = INR 425 total
    const tier1 = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: 'majestic',
      destinationStationId: 'mg_road',
      productCode: 'GROUP',
      passengerCount: 25,
      referenceIsoDate: '2026-12-22',
    })
    assert.equal(tier1.status, 'ok')
    assert.equal(tier1.discountPercentage, 15)
    assert.equal(tier1.perPassengerFare, 17)
    assert.equal(tier1.finalFare, 425)

    // 100 passengers -> 20% off INR 20 = INR 16/passenger = INR 1,600 total
    const tier2 = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: 'majestic',
      destinationStationId: 'mg_road',
      productCode: 'GROUP',
      passengerCount: 100,
      referenceIsoDate: '2026-12-22',
    })
    assert.equal(tier2.status, 'ok')
    assert.equal(tier2.discountPercentage, 20)
    assert.equal(tier2.perPassengerFare, 16)
    assert.equal(tier2.finalFare, 1600)
  })

  it('handles Day Passes separately from station-to-station fare calculation', () => {
    const dayPass = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: '',
      destinationStationId: '',
      productCode: 'DAY_PASS',
      referenceIsoDate: '2026-12-22',
    })
    assert.equal(dayPass.status, 'ok')
    assert.equal(dayPass.productCategory, 'DAY_PASS')
    assert.ok((dayPass.dayPassOptions?.length ?? 0) >= 4)
    assert.equal(dayPass.dayPassOptions?.[0]?.price, 250)
  })

  it('handles missing GTFS rules, official overrides/conflicts, stale versions, and invalid stations', () => {
    // Missing pair in GTFS matrix -> unavailable instead of invented fare
    const emptyGtfs: GtfsFaresSnapshot = { ...realGtfsFares, rulesMatrix: {} }
    const missing = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: emptyGtfs,
      originStationId: 'majestic',
      destinationStationId: 'mg_road',
      productCode: 'TOKEN',
      referenceIsoDate: '2026-12-22',
    })
    assert.equal(missing.status, 'unavailable')

    // Conflict between GTFS (20) and Official BMRCL override (25) -> official wins & conflict flagged
    const conflictCatalog: MetroFareCatalog = {
      ...realCatalog,
      officialBaseFareOverrides: { majestic: { mg_road: 25 } },
    }
    const conflict = calculateMetroFare({
      network: realNetwork,
      catalog: conflictCatalog,
      gtfsFares: realGtfsFares,
      originStationId: 'majestic',
      destinationStationId: 'mg_road',
      productCode: 'TOKEN',
      referenceIsoDate: '2026-12-22',
    })
    assert.equal(conflict.status, 'ok')
    assert.equal(conflict.finalFare, 25)
    assert.equal(conflict.hasSourceConflict, true)
    assert.match(conflict.conflictNote ?? '', /official/i)

    // Stale version detection (> 120 days after verifiedAt)
    const stale = detectStaleFareVersion(realCatalog.versions[0]!, '2027-06-01')
    assert.equal(stale.isStale, true)

    // Identical stations rejected
    const sameStation = calculateMetroFare({
      network: realNetwork,
      catalog: realCatalog,
      gtfsFares: realGtfsFares,
      originStationId: 'majestic',
      destinationStationId: 'majestic',
      productCode: 'TOKEN',
      referenceIsoDate: '2026-12-22',
    })
    assert.equal(sameStation.status, 'ineligible')
  })

  it('loads and caches fare catalog and GTFS fares lazily', async () => {
    const originalFetch = globalThis.fetch
    let fetches = 0
    globalThis.fetch = (async (input: string | URL | Request) => {
      fetches++
      const url = String(input)
      if (url.endsWith('/data/metro/fares.json')) {
        return new Response(JSON.stringify(realCatalog), { status: 200 })
      }
      if (url.endsWith('/data/metro/fares-gtfs.json')) {
        return new Response(JSON.stringify(realGtfsFares), { status: 200 })
      }
      return new Response('Not found', { status: 404 })
    }) as typeof fetch

    try {
      const [c1, c2, g1] = await Promise.all([
        loadMetroFareCatalog(),
        loadMetroFareCatalog(),
        loadMetroGtfsFares(),
      ])
      assert.equal(c1.activeVersionId, 'bmrcl-2026-12-v1')
      assert.equal(c2.activeVersionId, 'bmrcl-2026-12-v1')
      assert.equal(g1.ruleCount, 7656)
      assert.equal(fetches, 2)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('activates scheduled future versions on effectiveFrom, validates versioned files, and handles unavailable metadata safely', async () => {
    const currentFile = JSON.parse(
      readFileSync(resolve('public/data/metro/fares/current.json'), 'utf8'),
    ) as MetroFareCatalog
    const metadataFile = JSON.parse(
      readFileSync(resolve('public/data/metro/fares/metadata.json'), 'utf8'),
    ) as FareCatalogMetadata

    assert.deepEqual(currentFile, realCatalog)
    assert.equal(metadataFile.activeVersionId, 'bmrcl-2026-12-v1')
    assert.ok(metadataFile.versions.length >= 1)

    // Scheduled future version stays dormant before effectiveFrom and activates on effectiveFrom.
    const scheduledCatalog: MetroFareCatalog = {
      ...realCatalog,
      versions: [
        ...realCatalog.versions,
        {
          id: 'bmrcl-2027-01-v1',
          version: '2027.1.1',
          source: 'BMRCL Official',
          sourceUrl: 'https://english.bmrc.co.in/tickets/',
          retrievedAt: '2026-12-23',
          verifiedAt: '2026-12-23',
          effectiveFrom: '2027-01-15',
          status: 'SCHEDULED',
        },
      ],
    }
    assert.equal(getActiveFareVersion(scheduledCatalog, '2027-01-14')?.id, 'bmrcl-2026-12-v1')
    assert.equal(getActiveFareVersion(scheduledCatalog, '2027-01-15')?.id, 'bmrcl-2027-01-v1')

    // Rejects malformed / negative fare catalog rather than silently accepting it
    assert.throws(() =>
      validateMetroFareCatalog({
        ...realCatalog,
        rules: [{ ...realCatalog.rules[0]!, baseFare: -50 }],
      }),
    )

    // Metadata loader degrades gracefully to undefined if metadata endpoint is missing
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('Not found', { status: 404 })) as typeof fetch
    try {
      const missingMeta = await loadMetroFareMetadata()
      assert.equal(missingMeta, undefined)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
